import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { toCsv } from "../../common/csv.ts";
import { formatLocal, localDays } from "../../common/time.ts";
import type { Db } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { listUsers, usernames } from "../admin/service.ts";
import { patientSummaries, relatedPatientIds } from "../identity/interface.ts";
import { namesOfUsers } from "../staff/service.ts";

/**
 * Lecture du journal d'audit (P7-02). Le journal est écrit par tous les modules ; ici on ne fait que le lire, et chaque
 * lecture laisse elle-même une trace.
 */

export const PAGE = 100;
export const EXPORT_LIMIT = 20_000;

export const KINDS = ["read", "write", "export", "exceptional"] as const;
export type Kind = (typeof KINDS)[number];
/** Nature d'une action d'après son nom. La même expression sert en SQL (filtre) et ici (affichage) ; le reste est une écriture. */
const PATTERNS: Record<Exclude<Kind, "write">, string> = {
  read: "^dashboard\\.|[.-](read|list|recent|history|lot-trace)$",
  export: "[.-](print|export|batch-export|voucher|statement)$|^lab\\.report$",
  exceptional:
    "^(lab\\.emergency-access|order\\.(emergency|release-emergency)|prescription\\.override|blood\\.(request\\.vital|unit\\.issue-vital))$",
};
export const kindOf = (action: string): Kind =>
  (Object.keys(PATTERNS) as (keyof typeof PATTERNS)[]).find((k) =>
    new RegExp(PATTERNS[k]).test(action),
  ) ?? "write";

/** Auteurs qui ne sont pas des comptes d'agents : espace patient, traitements automatiques, déclaration sans nom. */
export const SPECIAL_ACTORS = ["portal", "system", "anonyme"] as const;

export interface AuditFilter {
  patientId?: string | undefined;
  actorId?: string | undefined;
  action?: string | undefined;
  family?: string | undefined;
  kind?: Kind | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

interface Row {
  id: string;
  at: Date;
  actor_id: string;
  actor_roles: string[];
  action: string;
  entity_type: string;
  patient_id: string | null;
  detail: Record<string, unknown>;
}

/**
 * Détails montrés : numéros, montants, comptes. Liste fermée, car d'anciennes lignes portent des codes de diagnostic, des
 * résultats ou des justifications médicales, que l'administration n'a pas à lire. Le reste est seulement signalé.
 */
const SHOWN = new Set([
  "number",
  "orderNumber",
  "receiptNumber",
  "creditNoteNumber",
  "identifier",
  "mergedIdentifier",
  "otherIdentifier",
  "ticket",
  "ticketCode",
  "departmentCode",
  "department",
  "bed",
  "depot",
  "matricule",
  "username",
  "role",
  "version",
  "copy",
  "count",
  "total",
  "amount",
  "patientAmount",
  "expected",
  "counted",
  "difference",
  "created",
  "updated",
  "imported",
  "rejected",
  "hidden",
  "date",
  "from",
  "to",
  "until",
  "format",
]);
/** À côté d'un nom de patient, ces détails diraient dans quel service il est suivi (psychiatrie par exemple) : masqués. */
const PLACE = new Set(["departmentCode", "department", "ticket", "ticketCode", "bed"]);
/** Repères techniques (identifiants internes, voie d'accès, filtres d'une lecture du journal) : inutile de les signaler. */
const TECHNICAL = new Set(["via", "basis", "actorId", "action", "family", "kind"]);
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const WITH_REASON =
  /^(admin\.user\.(disable|enable|reset-second-factor)|patient\.merge|asset\.remove|invoice\.(discount|credit)|stock\..+)$/;
const DATED = new Set(["date", "from", "to", "until"]);

export function visibleDetail(action: string, detail: Record<string, unknown>, ofPatient = false) {
  const shown: { key: string; value: string | number }[] = [];
  let more = false;
  const routine = kindOf(action) === "read";
  for (const [key, value] of Object.entries(detail)) {
    if (value === null || value === undefined) continue;
    const plain = typeof value === "number" || (typeof value === "string" && value.length <= 300);
    const allowed =
      key === "reason"
        ? WITH_REASON.test(action)
        : SHOWN.has(key) &&
          !(ofPatient && PLACE.has(key)) &&
          (!DATED.has(key) || /^\d{4}-\d{2}-\d{2}/.test(String(value)));
    if (plain && allowed) shown.push({ key, value });
    else if (!(TECHNICAL.has(key) && routine) && !UUID.test(String(value))) more = true;
  }
  return { shown, more };
}

const actorType = (id: string) =>
  id.startsWith("patient:")
    ? ("portal" as const)
    : id.startsWith("system:")
      ? ("system" as const)
      : id === "anonyme"
        ? ("anonyme" as const)
        : ("account" as const);

/** Conditions SQL du filtre. Les dossiers fusionnés avec celui du patient sont compris. */
async function where(db: Db, f: AuditFilter): Promise<{ sql: string; params: unknown[] }> {
  const params: unknown[] = [];
  const parts: string[] = [];
  const add = (value: unknown): string => `$${params.push(value)}`;
  if (f.patientId) {
    if (!(await patientSummaries(db, [f.patientId])).size) throw notFound("Patient");
    parts.push(`patient_id = any(${add(await relatedPatientIds(db, f.patientId))}::uuid[])`);
  }
  if (f.from && f.to) parts.push(localDays("at", add(f.from), add(f.to)));
  if (f.actorId === "portal") parts.push("actor_id like 'patient:%'");
  else if (f.actorId === "system") parts.push("actor_id like 'system:%'");
  else if (f.actorId) parts.push(`actor_id = ${add(f.actorId)}`);
  if (f.action) parts.push(`action = ${add(f.action)}`);
  if (f.family) parts.push(`split_part(action, '.', 1) = ${add(f.family)}`);
  if (f.kind === "write") parts.push(`action !~ ${add(Object.values(PATTERNS).join("|"))}`);
  else if (f.kind) parts.push(`action ~ ${add(PATTERNS[f.kind])}`);
  return { sql: parts.join(" and "), params };
}

async function rows(db: Db, f: AuditFilter, limit: number, before?: string): Promise<Row[]> {
  const w = await where(db, f);
  if (before) w.params.push(before);
  const cursor = before
    ? ` and (at, log.id) < (select at, id from audit.log where id = $${w.params.length}::bigint)`
    : "";
  const res = await db.query<Row>(
    `select log.id::text as id, at, actor_id, actor_roles, action, entity_type, patient_id, detail
       from audit.log where ${w.sql}${cursor} order by at desc, log.id desc limit ${limit}`,
    w.params,
  );
  return res.rows;
}

/** Nom de chaque auteur : la fiche du personnel, sinon l'identifiant de connexion. */
async function actors(db: Db, ids: readonly string[]) {
  const accounts = [...new Set(ids.filter((id) => actorType(id) === "account"))];
  const [logins, names] = await Promise.all([usernames(db, accounts), namesOfUsers(db, accounts)]);
  return (id: string) => ({
    id: actorType(id) === "portal" ? "portal" : id,
    type: actorType(id),
    name: names.get(id) ?? null,
    username: logins.get(id) ?? null,
  });
}

async function present(db: Db, list: readonly Row[]) {
  const [who, patients] = await Promise.all([
    actors(
      db,
      list.map((r) => r.actor_id),
    ),
    patientSummaries(db, [...new Set(list.flatMap((r) => (r.patient_id ? [r.patient_id] : [])))]),
  ]);
  return list.map((r) => {
    const patient = r.patient_id ? patients.get(r.patient_id) : undefined;
    return {
      id: r.id,
      at: r.at.toISOString(),
      actor: who(r.actor_id),
      roles: r.actor_roles,
      action: r.action,
      kind: kindOf(r.action),
      patient: patient
        ? { id: patient.id, identifier: patient.identifier, name: patient.name }
        : null,
      detail: visibleDetail(r.action, r.detail, r.patient_id !== null),
    };
  });
}

const trace = (db: Db, ctx: RequestContext, f: AuditFilter, detail: object) =>
  writeAudit(db, ctx, {
    action: "audit.read",
    entityType: "audit",
    patientId: f.patientId ?? null,
    detail: { ...f, ...detail },
  });

export async function readAudit(db: Db, ctx: RequestContext, f: AuditFilter, before?: string) {
  const found = await rows(db, f, PAGE + 1, before);
  const page = found.slice(0, PAGE);
  await trace(db, ctx, f, { count: page.length });
  return {
    entries: await present(db, page),
    next: found.length > PAGE ? (page.at(-1)?.id ?? null) : null,
  };
}

/** Qui a ouvert ou modifié ce dossier : une ligne par personne. Les consultations du journal lui-même n'y sont pas. */
export async function patientVisitors(db: Db, ctx: RequestContext, f: AuditFilter) {
  const w = await where(db, f);
  const res = await db.query<{
    actor: string;
    roles: string[];
    reads: number;
    others: number;
    exceptional: number;
    first: Date;
    last: Date;
  }>(
    `select case when actor_id like 'patient:%' then 'patient:' else actor_id end as actor,
            (array_agg(array_to_json(actor_roles) order by id desc))[1] as roles,
            count(*) filter (where action ~ $${w.params.length + 1})::int as reads,
            count(*) filter (where action !~ $${w.params.length + 1})::int as others,
            count(*) filter (where action ~ $${w.params.length + 2})::int as exceptional,
            min(at) as first, max(at) as last
       from audit.log where ${w.sql} and action <> 'audit.read'
      group by 1 order by max(at) desc limit 500`,
    [...w.params, PATTERNS.read, PATTERNS.exceptional],
  );
  await trace(db, ctx, f, { count: res.rows.length });
  const who = await actors(
    db,
    res.rows.map((r) => r.actor),
  );
  return {
    people: res.rows.map((r) => ({
      actor: who(r.actor),
      roles: r.roles,
      reads: r.reads,
      others: r.others,
      exceptional: r.exceptional,
      first: r.first.toISOString(),
      last: r.last.toISOString(),
    })),
  };
}

/** Comptes proposés dans le filtre. */
export async function auditPeople(db: Db) {
  const users = await listUsers(db);
  const names = await namesOfUsers(
    db,
    users.map((u) => u.id),
  );
  return users.map((u) => ({ id: u.id, username: u.username, name: names.get(u.id) ?? null }));
}

const KIND_FR: Record<Kind, string> = {
  read: "consultation",
  write: "modification",
  export: "impression ou fichier",
  exceptional: "accès exceptionnel",
};
const ACTOR_FR = { portal: "espace patient", system: "automatique", anonyme: "sans nom" };
/** Un texte saisi qui commence par = + - @ serait exécuté comme une formule par un tableur. */
const safe = (s: string): string => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);

/** Fichier pour tableur : le patient par son numéro de dossier, jamais par son nom. */
export async function exportAudit(db: Db, ctx: RequestContext, f: AuditFilter): Promise<string> {
  const found = await rows(db, f, EXPORT_LIMIT + 1);
  if (found.length > EXPORT_LIMIT)
    throw new DomainError(
      "too_many_rows",
      `Plus de ${EXPORT_LIMIT} lignes : choisissez une période plus courte ou une seule personne.`,
      409,
    );
  await trace(db, ctx, f, { count: found.length, format: "csv" });
  const list = await present(db, found);
  return toCsv([
    [
      "ligne",
      "date",
      "heure",
      "personne",
      "compte",
      "roles",
      "nature",
      "action",
      "dossier",
      "detail",
    ],
    ...list.map((e) => {
      const { date, time } = formatLocal(new Date(e.at));
      return [
        e.id,
        date,
        time,
        safe(e.actor.type === "account" ? (e.actor.name ?? "") : ACTOR_FR[e.actor.type]),
        safe(e.actor.type === "account" ? (e.actor.username ?? e.actor.id) : ""),
        e.roles.join(" "),
        KIND_FR[e.kind],
        e.action,
        e.patient?.identifier ?? "",
        safe(e.detail.shown.map((d) => `${d.key}=${d.value}`).join(" ; ")),
      ];
    }),
  ]);
}
