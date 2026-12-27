import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { patientsReadBy, readingVolumes } from "../../audit/reading.ts";
import { RateLimiter } from "../../common/rate-limit.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError } from "../../errors.ts";
import { accountsById } from "../admin/service.ts";
import type { AlertKind, Settings } from "./schemas.ts";

/** Détection. Ce fichier n'importe rien du registre des patients, qui l'utilise pour limiter les recherches. */

export async function readSettings(db: Db | Tx): Promise<Settings> {
  const res = await db.query<{ s: number; h: number; d: number }>(
    "select searches_per_minute as s, patients_per_hour as h, patients_per_day as d from security.settings",
  );
  const r = res.rows[0] as { s: number; h: number; d: number };
  return { searchesPerMinute: r.s, patientsPerHour: r.h, patientsPerDay: r.d };
}

interface Finding {
  kind: AlertKind;
  user: { id: string; name: string; roles: readonly string[] };
  observed: number;
  threshold: number;
}

const SYSTEM: RequestContext = {
  user: { id: "system:security", name: "Surveillance", roles: [] },
  requestId: "security",
};

/** Ouvre une alerte, ou met à jour celle qui est déjà ouverte pour cette personne. Vrai si elle est nouvelle. */
async function raise(db: Db, f: Finding): Promise<boolean> {
  return withTransaction(db, async (tx) => {
    const res = await tx.query<{ id: string; created: boolean }>(
      `insert into security.alerts as a (kind, user_id, user_name, user_roles, observed, threshold)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (user_id, kind) where reviewed_at is null do update
         set observed = case when a.kind = 'search_rate' then a.observed + excluded.observed
                             else greatest(a.observed, excluded.observed) end,
             threshold = excluded.threshold, last_seen_at = now()
       returning id, (xmax = 0) as created`,
      [f.kind, f.user.id, f.user.name, f.user.roles, f.observed, f.threshold],
    );
    const row = res.rows[0] as { id: string; created: boolean };
    if (row.created)
      await writeAudit(tx, SYSTEM, {
        action: "security.alert",
        entityType: "security_alert",
        entityId: row.id,
        detail: { kind: f.kind, userId: f.user.id, observed: f.observed, threshold: f.threshold },
      });
    return row.created;
  });
}

/**
 * Passage périodique : qui a ouvert un nombre inhabituel de dossiers ? Rien n'est bloqué (un soignant doit pouvoir travailler) :
 * une personne responsable regarde et classe. Après un classement, le compte repart de zéro.
 */
export async function detectUnusualReading(
  db: Db,
  onAlert: (alert: { kind: AlertKind; userId: string; observed: number }) => void = () => {},
): Promise<number> {
  const limits = await readSettings(db);
  const found = await readingVolumes(db, {
    hour: limits.patientsPerHour,
    day: limits.patientsPerDay,
  });
  if (found.length === 0) return 0;
  const accounts = await accountsById(
    db,
    found.map((f) => f.userId),
  );
  const reviewed = await db.query<{ user_id: string; kind: AlertKind; at: Date }>(
    `select user_id, kind, max(reviewed_at) as at from security.alerts
      where user_id = any($1) and reviewed_at is not null group by user_id, kind`,
    [found.map((f) => f.userId)],
  );
  let created = 0;
  for (const f of found) {
    const user = accounts.get(f.userId);
    if (!user) continue;
    for (const [kind, hours, seen, threshold] of [
      ["hour_volume", 1, f.lastHour, limits.patientsPerHour],
      ["day_volume", 24, f.lastDay, limits.patientsPerDay],
    ] as const) {
      const since = reviewed.rows.find((r) => r.user_id === f.userId && r.kind === kind)?.at;
      const observed =
        since && seen >= threshold ? await patientsReadBy(db, f.userId, hours, since) : seen;
      if (observed < threshold) continue;
      if (await raise(db, { kind, user, observed, threshold })) {
        created += 1;
        onAlert({ kind, userId: f.userId, observed });
      }
    }
  }
  return created;
}

/** Limite de recherche de patients : une par application, commune à toutes les requêtes. */
export function searchGuard(db: Db): (ctx: RequestContext) => Promise<void> {
  const limiter = new RateLimiter(60_000);
  return async (ctx) => {
    const { searchesPerMinute } = await readSettings(db);
    const d = limiter.take(ctx.user.id, searchesPerMinute);
    if (d.allowed) return;
    if (d.firstRefusal)
      await raise(db, {
        kind: "search_rate",
        user: ctx.user,
        observed: 1,
        threshold: searchesPerMinute,
      });
    throw new DomainError(
      "too_many_searches",
      `Trop de recherches de patients en une minute. Réessayez dans ${d.retryAfter} s.`,
      429,
      { retryAfter: d.retryAfter },
    );
  };
}

/** Alertes à lire, pour la supervision. */
export async function openAlertCount(db: Db): Promise<number> {
  const res = await db.query<{ n: number }>(
    "select count(*)::int as n from security.alerts where reviewed_at is null",
  );
  return res.rows[0]?.n ?? 0;
}
