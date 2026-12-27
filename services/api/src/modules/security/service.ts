import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { countReads, readingProfile } from "../../audit/reading.ts";
import { can } from "../../auth/permissions.ts";
import { withTransaction, type Db } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { patientSummaries, relatedPatientIds } from "../identity/interface.ts";
import { getEmergencyAccess, listEmergencyAccesses, type EmergencyAccess } from "../lab/access.ts";
import { readSettings } from "./alerts.ts";
import type { AlertKind, Settings } from "./schemas.ts";

const LIMIT = 200;

/* ------------------------------------------------------------------ alertes */

interface AlertRow {
  id: string;
  kind: AlertKind;
  user_id: string;
  user_name: string;
  user_roles: string[];
  observed: number;
  threshold: number;
  first_seen_at: Date;
  last_seen_at: Date;
  outcome: string | null;
  note: string | null;
  reviewed_by: string | null;
  reviewed_by_name: string | null;
  reviewed_at: Date | null;
}
const toAlert = (r: AlertRow, ctx: RequestContext) => ({
  id: r.id,
  kind: r.kind,
  userName: r.user_name,
  userRoles: r.user_roles,
  observed: r.observed,
  threshold: r.threshold,
  firstSeenAt: r.first_seen_at.toISOString(),
  lastSeenAt: r.last_seen_at.toISOString(),
  outcome: r.outcome,
  note: r.note,
  reviewedBy: r.reviewed_by_name ?? r.reviewed_by,
  reviewedAt: r.reviewed_at?.toISOString() ?? null,
  /** L'alerte parle de la personne connectée : une autre doit la classer. */
  mine: r.user_id === ctx.user.id,
});

export async function listAlerts(db: Db, ctx: RequestContext, state: "open" | "reviewed") {
  const where = state === "open" ? "reviewed_at is null" : "reviewed_at is not null";
  const res = await db.query<AlertRow>(
    `select * from security.alerts where ${where}
      order by ${state === "open" ? "last_seen_at" : "reviewed_at"} desc, id limit ${LIMIT}`,
  );
  const total = await db.query<{ n: number }>(
    `select count(*)::int as n from security.alerts where ${where}`,
  );
  return { total: total.rows[0]?.n ?? 0, alerts: res.rows.map((r) => toAlert(r, ctx)) };
}

export async function getAlert(db: Db, ctx: RequestContext, id: string) {
  const row = (await db.query<AlertRow>("select * from security.alerts where id = $1", [id]))
    .rows[0];
  if (!row) throw notFound("Alerte");
  const profile = await readingProfile(db, row.user_id, row.last_seen_at);
  await writeAudit(db, ctx, {
    action: "security.alert.read",
    entityType: "security_alert",
    entityId: id,
    detail: { userId: row.user_id },
  });
  return { ...toAlert(row, ctx), ...profile };
}

export async function reviewAlert(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: { outcome: string; note: string },
): Promise<{ id: string }> {
  return withTransaction(db, async (tx) => {
    const row = (
      await tx.query<AlertRow>("select * from security.alerts where id = $1 for update", [id])
    ).rows[0];
    if (!row) throw notFound("Alerte");
    if (row.reviewed_at)
      throw new DomainError("alert_reviewed", "Cette alerte est déjà classée.", 409);
    if (row.user_id === ctx.user.id)
      throw new DomainError(
        "own_alert",
        "Cette alerte vous concerne : une autre personne doit la classer.",
        409,
      );
    await tx.query(
      `update security.alerts set outcome = $2, note = $3, reviewed_by = $4, reviewed_by_name = $5, reviewed_at = now()
        where id = $1`,
      [id, input.outcome, input.note, ctx.user.id, ctx.user.name],
    );
    await writeAudit(tx, ctx, {
      action: "security.alert.review",
      entityType: "security_alert",
      entityId: id,
      detail: { userId: row.user_id, outcome: input.outcome },
    });
    return { id };
  });
}

/* ------------------------------------------------------------------ accès d'urgence aux analyses */

interface ReviewRow {
  access_id: string;
  outcome: "justified" | "question" | "misuse";
  note: string | null;
  reviewed_by: string;
  reviewed_by_name: string | null;
  reviewed_at: Date;
}
const toReview = (r: ReviewRow) => ({
  outcome: r.outcome,
  note: r.note,
  by: r.reviewed_by_name ?? r.reviewed_by,
  at: r.reviewed_at.toISOString(),
});

/** Le nom du patient n'est montré qu'à un rôle qui a déjà le droit de lire le registre ; sinon, le numéro de dossier suffit. */
async function describe(db: Db, ctx: RequestContext, accesses: EmergencyAccess[]) {
  const people = await patientSummaries(
    db,
    accesses.map((a) => a.patientId),
  );
  const named = can(ctx.user.roles, "patient:read");
  return accesses.map((a) => {
    const p = people.get(a.patientId);
    return {
      id: a.id,
      userName: a.userName ?? a.userId,
      grantedAt: a.grantedAt,
      expiresAt: a.expiresAt,
      patient: p?.identifier ?? null,
      patientName: named ? (p?.name ?? null) : null,
      mine: a.userId === ctx.user.id,
    };
  });
}

/** `open` : sans avis, ou en attente d'une explication. */
export async function listAccesses(db: Db, ctx: RequestContext, state: "open" | "reviewed") {
  const last = await db.query<ReviewRow>(
    "select distinct on (access_id) * from security.access_reviews order by access_id, id desc",
  );
  const reviews = new Map(last.rows.map((r) => [String(r.access_id), r]));
  const closed = last.rows.filter((r) => r.outcome !== "question").map((r) => String(r.access_id));
  const { total, accesses } = await listEmergencyAccesses(
    db,
    state === "open" ? { except: closed } : { only: closed },
    LIMIT,
  );
  const rows = await describe(db, ctx, accesses);
  return {
    total,
    accesses: rows.map((a) => ({ ...a, outcome: reviews.get(a.id)?.outcome ?? null })),
  };
}

/** Le motif écrit par le soignant n'est montré qu'ici : une ouverture, une trace. */
export async function getAccess(db: Db, ctx: RequestContext, id: string) {
  const access = await getEmergencyAccess(db, id);
  if (!access) throw notFound("Accès d'urgence");
  const [row] = await describe(db, ctx, [access]);
  const reads = await countReads(db, {
    userId: access.userId,
    patientIds: await relatedPatientIds(db, access.patientId),
    action: "lab.read",
    from: access.grantedAt,
    to: access.expiresAt,
  });
  const reviews = await db.query<ReviewRow>(
    "select * from security.access_reviews where access_id = $1 order by id desc",
    [id],
  );
  await writeAudit(db, ctx, {
    action: "security.access.read",
    entityType: "lab_emergency_access",
    entityId: id,
    patientId: access.patientId,
  });
  return {
    ...row,
    reason: access.reason,
    reads,
    outcome: reviews.rows[0]?.outcome ?? null,
    reviews: reviews.rows.map(toReview),
  };
}

export async function reviewAccess(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: { outcome: string; note?: string | undefined },
): Promise<{ id: string }> {
  const access = await getEmergencyAccess(db, id);
  if (!access) throw notFound("Accès d'urgence");
  if (access.userId === ctx.user.id)
    throw new DomainError(
      "own_access",
      "Vous avez ouvert cet accès : une autre personne doit le relire.",
      409,
    );
  return withTransaction(db, async (tx) => {
    await tx.query(
      `insert into security.access_reviews (access_id, outcome, note, reviewed_by, reviewed_by_name)
       values ($1, $2, $3, $4, $5)`,
      [id, input.outcome, input.note || null, ctx.user.id, ctx.user.name],
    );
    await writeAudit(tx, ctx, {
      action: "security.access.review",
      entityType: "lab_emergency_access",
      entityId: id,
      patientId: access.patientId,
      detail: { outcome: input.outcome },
    });
    return { id };
  });
}

/* ------------------------------------------------------------------ réglages */

export async function getSettings(db: Db) {
  const res = await db.query<{ updated_by_name: string | null; updated_at: Date | null }>(
    "select updated_by_name, updated_at from security.settings",
  );
  return {
    ...(await readSettings(db)),
    updatedBy: res.rows[0]?.updated_by_name ?? null,
    updatedAt: res.rows[0]?.updated_at?.toISOString() ?? null,
  };
}

export async function saveSettings(db: Db, ctx: RequestContext, input: Settings) {
  await withTransaction(db, async (tx) => {
    const before = await readSettings(tx);
    await tx.query(
      `update security.settings set searches_per_minute = $1, patients_per_hour = $2, patients_per_day = $3,
              updated_by = $4, updated_by_name = $5, updated_at = now()`,
      [
        input.searchesPerMinute,
        input.patientsPerHour,
        input.patientsPerDay,
        ctx.user.id,
        ctx.user.name,
      ],
    );
    await writeAudit(tx, ctx, {
      action: "security.settings",
      entityType: "security_settings",
      detail: { before, after: input },
    });
  });
  return getSettings(db);
}
