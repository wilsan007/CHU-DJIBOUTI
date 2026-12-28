import { createHash, randomUUID } from "node:crypto";
import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { toCsv } from "../../common/csv.ts";
import { nextNumber } from "../../common/numbering.ts";
import { localDate, localDays } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { listDepartments, requireDepartment } from "../catalog/service.ts";
import { patientSummaries, requirePatientFile } from "../identity/interface.ts";
import { availability, memberIdOfUser } from "../staff/service.ts";
import type {
  ActionInput,
  CloseInput,
  IncidentFilter,
  IncidentInput,
  QualifyInput,
} from "./schemas.ts";

/**
 * Événements indésirables (P5-02). Toute personne connectée déclare, sous son nom ou sans ; la cellule qualité analyse, décide des
 * mesures et répond. Le texte d'une déclaration n'est lu que par la cellule qualité.
 */

interface IncidentRow {
  id: string;
  number: string;
  kind: string;
  severity: string;
  department_code: string;
  place: string | null;
  happened_on: string;
  happened_at: string | null;
  description: string;
  immediate_action: string | null;
  patient_id: string | null;
  status: "reported" | "analysing" | "closed";
  outcome: string | null;
  conclusion: string | null;
  answer: string | null;
  anonymous: boolean;
  reported_by: string | null;
  reported_by_name: string | null;
  reported_at: Date;
  closed_at: Date | null;
}
const COLS = `id, number, kind, severity, department_code, place, happened_on::text as happened_on, happened_at::text as happened_at,
  description, immediate_action, patient_id, status, outcome, conclusion, answer, anonymous, reported_by, reported_by_name, reported_at,
  closed_at`;
const OPEN_ACTION = "done_on is null and cancelled_reason is null";

const audit = (
  tx: Tx | Db,
  ctx: RequestContext,
  action: string,
  i: Pick<IncidentRow, "id" | "number" | "patient_id">,
  detail: Record<string, unknown> = {},
) =>
  writeAudit(tx, ctx, {
    action: `quality.${action}`,
    entityType: "incident",
    entityId: i.id,
    ...(i.patient_id ? { patientId: i.patient_id } : {}),
    detail: { number: i.number, ...detail },
  });

const hash = (text: string): string => createHash("sha256").update(text).digest("hex");
/** Sans I, L, O, U, 0 ni 1 : le code se recopie à la main sans erreur. 30 caractères : 12 positions valent près de 59 bits. */
const ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
/** Code de suivi tiré du jeton d'envoi : le même envoi, répété après une coupure, rend le même code. */
function codeOf(token: string): string {
  const bytes = createHash("sha256").update(`suivi ${token}`).digest();
  const text = Array.from(bytes.subarray(0, 12), (b) => ALPHABET[b % ALPHABET.length]).join("");
  return `${text.slice(0, 4)}-${text.slice(4, 8)}-${text.slice(8)}`;
}
const normalCode = (code: string): string => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

const lockIncident = async (tx: Tx, id: string): Promise<IncidentRow> => {
  const res = await tx.query<IncidentRow>(
    `select ${COLS} from quality.incidents where id = $1 for update`,
    [id],
  );
  if (!res.rows[0]) throw notFound("Déclaration");
  return res.rows[0];
};
/** Une déclaration close ne reçoit plus rien : il faut d'abord la rouvrir, avec un motif. */
async function lockOpen(tx: Tx, id: string): Promise<IncidentRow> {
  const row = await lockIncident(tx, id);
  if (row.status === "closed")
    throw new DomainError(
      "incident_closed",
      "Cette déclaration est close. Rouvrez-la d'abord.",
      409,
    );
  return row;
}
const event = (tx: Tx, ctx: RequestContext, id: string, kind: string, note: string | null) =>
  tx.query(
    `insert into quality.incident_events (incident_id, kind, note, recorded_by, recorded_by_name) values ($1, $2, $3, $4, $5)`,
    [id, kind, note, ctx.user.id, ctx.user.name],
  );

/* ------------------------------------------------------------------ déclarer */

export const openDepartments = async (db: Db) =>
  (await listDepartments(db))
    .filter((d) => d.active)
    .map(({ code, nameFr, nameAr }) => ({ code, nameFr, nameAr }));

async function insert(
  tx: Tx,
  input: IncidentInput,
  who: { id: string; name: string } | null,
  secret: { token: string; code: string } | null,
): Promise<IncidentRow> {
  await requireDepartment(tx, input.departmentCode);
  if (input.patientId) await requirePatientFile(tx, input.patientId);
  const number = await nextNumber(tx, "quality", "incident", "EI");
  const res = await tx.query<IncidentRow>(
    `insert into quality.incidents (number, kind, severity, department_code, place, happened_on, happened_at, description,
       immediate_action, patient_id, anonymous, reported_by, reported_by_name, token_hash, code_hash)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) returning ${COLS}`,
    [
      number,
      input.kind,
      input.severity,
      input.departmentCode,
      input.place ?? null,
      input.happenedOn,
      input.happenedAt ?? null,
      input.description,
      input.immediateAction ?? null,
      input.patientId ?? null,
      who === null,
      who?.id ?? null,
      who?.name ?? null,
      secret && hash(secret.token),
      secret && hash(normalCode(secret.code)),
    ],
  );
  return res.rows[0] as IncidentRow;
}

export async function report(db: Db, ctx: RequestContext, input: IncidentInput) {
  return withTransaction(db, (tx) => reportIn(tx, ctx, input));
}

/** Interface : un autre module déclare un événement dans sa propre transaction (réaction transfusionnelle). */
export async function reportIn(tx: Tx, ctx: RequestContext, input: IncidentInput) {
  const row = await insert(tx, input, ctx.user, null);
  await audit(tx, ctx, "incident.report", row, { kind: row.kind, severity: row.severity });
  return { number: row.number };
}

/**
 * Déclaration anonyme : la fonction ne reçoit pas l'identité, elle ne peut donc pas l'écrire. L'audit porte l'auteur technique
 * « anonyme » et un numéro de demande neuf, sans lien avec les journaux du serveur.
 */
export async function reportAnonymously(db: Db, input: IncidentInput & { token: string }) {
  const code = codeOf(input.token);
  return withTransaction(db, async (tx) => {
    // Le compteur, verrouillé d'abord, fait attendre un envoi répété au même instant.
    await tx.query("select 1 from quality.counters where name = 'incident' for update");
    const known = await tx.query<{ number: string }>(
      "select number from quality.incidents where token_hash = $1",
      [hash(input.token)],
    );
    if (known.rows[0]) return { number: known.rows[0].number, code };
    const row = await insert(tx, input, null, { token: input.token, code });
    await audit(
      tx,
      { user: { id: "anonyme", name: "anonyme", roles: [] }, requestId: randomUUID() },
      "incident.report",
      row,
      { kind: row.kind, severity: row.severity },
    );
    return { number: row.number, code };
  });
}

/** Ce que voit la personne qui a déclaré : l'avancement et la réponse, jamais l'analyse. */
const toMine = (r: IncidentRow) => ({
  number: r.number,
  kind: r.kind,
  departmentCode: r.department_code,
  happenedOn: r.happened_on,
  reportedAt: r.reported_at.toISOString(),
  status: r.status,
  outcome: r.outcome,
  answer: r.status === "closed" ? r.answer : null,
});

export async function follow(db: Db, code: string) {
  const res = await db.query<IncidentRow>(
    `select ${COLS} from quality.incidents where code_hash = $1`,
    [hash(normalCode(code))],
  );
  if (!res.rows[0])
    throw new DomainError("unknown_code", "Aucune déclaration ne porte ce code de suivi.", 404);
  return toMine(res.rows[0]);
}

export async function myIncidents(db: Db, ctx: RequestContext) {
  const res = await db.query<IncidentRow>(
    `select ${COLS} from quality.incidents where reported_by = $1 order by reported_at desc limit 20`,
    [ctx.user.id],
  );
  return res.rows.map(toMine);
}

/* ------------------------------------------------------------------ mesures */

interface ActionRow {
  id: string;
  incident_id: string;
  number: string;
  department_code: string;
  label: string;
  owner_member_id: string | null;
  owner_name: string;
  due_on: string;
  done_on: string | null;
  result: string | null;
  cancelled_reason: string | null;
  closed_by: string | null;
  closed_by_name: string | null;
}
const ACTIONS = `select a.id, a.incident_id, i.number, i.department_code, a.label, a.owner_member_id, a.owner_name, a.due_on::text as due_on,
    a.done_on::text as done_on, a.result, a.cancelled_reason, a.closed_by, a.closed_by_name
  from quality.actions a join quality.incidents i on i.id = a.incident_id`;
const toAction = (r: ActionRow) => ({
  id: r.id,
  incidentId: r.incident_id,
  number: r.number,
  departmentCode: r.department_code,
  label: r.label,
  ownerMemberId: r.owner_member_id,
  ownerName: r.owner_name,
  dueOn: r.due_on,
  doneOn: r.done_on,
  result: r.result,
  cancelledReason: r.cancelled_reason,
  closedBy: r.closed_by && (r.closed_by_name ?? r.closed_by),
  late: !r.done_on && !r.cancelled_reason && r.due_on < localDate(new Date()),
});

export const people = async (db: Db) =>
  (await availability(db)).map(({ id, name, jobTitle }) => ({ id, name, jobTitle }));

/** Agent du registre : son nom est celui de sa fiche ; sinon, le nom écrit. */
async function ownerOf(tx: Tx, input: ActionInput): Promise<{ id: string | null; name: string }> {
  if (!input.ownerMemberId) return { id: null, name: input.ownerName ?? "" };
  const found = (await availability(tx, [input.ownerMemberId]))[0];
  if (!found)
    throw new DomainError("owner_absent", "Cet agent n'est plus en activité au CHU.", 409);
  return { id: found.id, name: found.name };
}

export async function addAction(db: Db, ctx: RequestContext, incidentId: string, a: ActionInput) {
  return withTransaction(db, async (tx) => {
    const incident = await lockOpen(tx, incidentId);
    const owner = await ownerOf(tx, a);
    if (incident.status === "reported") await begin(tx, ctx, incident);
    const res = await tx.query<{ id: string }>(
      `insert into quality.actions (incident_id, label, owner_member_id, owner_name, due_on, created_by, created_by_name)
       values ($1, $2, $3, $4, $5, $6, $7) returning id`,
      [incidentId, a.label, owner.id, owner.name, a.dueOn, ctx.user.id, ctx.user.name],
    );
    await audit(tx, ctx, "action.create", incident, { actionId: res.rows[0]?.id, dueOn: a.dueOn });
    return detailIn(tx, incidentId);
  });
}

/** Verrouille la déclaration, puis la mesure : toujours dans cet ordre. */
async function lockAction(tx: Tx, id: string) {
  const at = await tx.query<{ incident_id: string }>(
    "select incident_id from quality.actions where id = $1",
    [id],
  );
  if (!at.rows[0]) throw notFound("Mesure");
  const incident = await lockIncident(tx, at.rows[0].incident_id);
  const action = (await tx.query<ActionRow>(`${ACTIONS} where a.id = $1`, [id]))
    .rows[0] as ActionRow;
  if (action.done_on || action.cancelled_reason)
    throw new DomainError("action_closed", "Cette mesure est déjà terminée ou annulée.", 409);
  return { incident, action };
}

export async function updateAction(db: Db, ctx: RequestContext, id: string, a: ActionInput) {
  return withTransaction(db, async (tx) => {
    const { incident, action } = await lockAction(tx, id);
    const owner = await ownerOf(tx, a);
    await tx.query(
      "update quality.actions set label = $2, owner_member_id = $3, owner_name = $4, due_on = $5 where id = $1",
      [id, a.label, owner.id, owner.name, a.dueOn],
    );
    await audit(tx, ctx, "action.update", incident, {
      actionId: id,
      before: { dueOn: action.due_on, ownerMemberId: action.owner_member_id },
      after: { dueOn: a.dueOn, ownerMemberId: owner.id },
    });
    return detailIn(tx, incident.id);
  });
}

/** Terminée par la cellule qualité, ou par l'agent à qui la mesure est confiée. */
export async function finishAction(
  db: Db,
  ctx: RequestContext,
  id: string,
  result: string,
  manager: boolean,
) {
  return withTransaction(db, async (tx) => {
    if (!manager) {
      const mine = await tx.query(
        "select 1 from quality.actions where id = $1 and owner_member_id = $2",
        [id, await memberIdOfUser(tx, ctx.user.id)],
      );
      // Même réponse qu'une mesure inexistante : on n'apprend pas ce qui est confié aux autres.
      if (!mine.rowCount) throw notFound("Mesure");
    }
    const { incident } = await lockAction(tx, id);
    await tx.query(
      "update quality.actions set done_on = $2, result = $3, closed_by = $4, closed_by_name = $5 where id = $1",
      [id, localDate(new Date()), result, ctx.user.id, ctx.user.name],
    );
    await audit(tx, ctx, "action.done", incident, { actionId: id });
    return { id };
  });
}

export async function cancelAction(db: Db, ctx: RequestContext, id: string, reason: string) {
  return withTransaction(db, async (tx) => {
    const { incident } = await lockAction(tx, id);
    await tx.query(
      "update quality.actions set cancelled_reason = $2, closed_by = $3, closed_by_name = $4 where id = $1",
      [id, reason, ctx.user.id, ctx.user.name],
    );
    await audit(tx, ctx, "action.cancel", incident, { actionId: id });
    return { id };
  });
}

/** Toutes les mesures en cours, les plus en retard d'abord. */
export async function openActions(db: Db) {
  const res = await db.query<ActionRow>(
    `${ACTIONS} where a.done_on is null and a.cancelled_reason is null order by a.due_on, i.number`,
  );
  return res.rows.map(toAction);
}

/** Mesures confiées à la personne connectée : ce qu'il faut faire, sans l'événement qui en est la cause. */
export async function myActions(db: Db, ctx: RequestContext) {
  const member = await memberIdOfUser(db, ctx.user.id);
  if (!member) return [];
  const res = await db.query<ActionRow>(
    `${ACTIONS} where a.owner_member_id = $1 and a.done_on is null and a.cancelled_reason is null order by a.due_on`,
    [member],
  );
  return res.rows.map(toAction).map(({ id, label, departmentCode, dueOn, late }) => ({
    id,
    label,
    departmentCode,
    dueOn,
    late,
  }));
}

/* ------------------------------------------------------------------ analyser */

async function begin(tx: Tx, ctx: RequestContext, row: IncidentRow): Promise<void> {
  await tx.query("update quality.incidents set status = 'analysing' where id = $1", [row.id]);
  await event(tx, ctx, row.id, "started", null);
}

export async function startAnalysis(db: Db, ctx: RequestContext, id: string) {
  return withTransaction(db, async (tx) => {
    const row = await lockOpen(tx, id);
    if (row.status !== "reported")
      throw new DomainError("already_started", "L'analyse est déjà commencée.", 409);
    await begin(tx, ctx, row);
    await audit(tx, ctx, "incident.start", row);
    return detailIn(tx, id);
  });
}

/** Classement par la cellule qualité. Le premier classement reste lisible dans l'histoire. */
export async function qualify(db: Db, ctx: RequestContext, id: string, input: QualifyInput) {
  return withTransaction(db, async (tx) => {
    const row = await lockOpen(tx, id);
    if (
      row.kind === input.kind &&
      row.severity === input.severity &&
      row.department_code === input.departmentCode
    )
      throw new DomainError("nothing_changed", "Le classement est déjà celui-ci.", 409);
    if (row.department_code !== input.departmentCode)
      await requireDepartment(tx, input.departmentCode);
    await tx.query(
      "update quality.incidents set kind = $2, severity = $3, department_code = $4 where id = $1",
      [id, input.kind, input.severity, input.departmentCode],
    );
    await event(tx, ctx, id, "qualified", input.reason);
    await audit(tx, ctx, "incident.qualify", row, {
      before: { kind: row.kind, severity: row.severity, departmentCode: row.department_code },
      after: { kind: input.kind, severity: input.severity, departmentCode: input.departmentCode },
    });
    return detailIn(tx, id);
  });
}

export async function addNote(db: Db, ctx: RequestContext, id: string, note: string) {
  return withTransaction(db, async (tx) => {
    const row = await lockOpen(tx, id);
    await event(tx, ctx, id, "note", note);
    await audit(tx, ctx, "incident.note", row);
    return detailIn(tx, id);
  });
}

export async function close(db: Db, ctx: RequestContext, id: string, input: CloseInput) {
  return withTransaction(db, async (tx) => {
    const row = await lockOpen(tx, id);
    const left = await tx.query<{ n: number }>(
      `select count(*)::int as n from quality.actions where incident_id = $1 and ${OPEN_ACTION}`,
      [id],
    );
    if (left.rows[0]?.n)
      throw new DomainError(
        "actions_open",
        "Des mesures sont encore en cours. Terminez-les ou annulez-les d'abord.",
        409,
        { count: left.rows[0].n },
      );
    await tx.query(
      `update quality.incidents set status = 'closed', outcome = $2, conclusion = $3, answer = $4, closed_at = now() where id = $1`,
      [id, input.outcome, input.conclusion, input.answer ?? null],
    );
    await event(tx, ctx, id, "closed", input.conclusion);
    await audit(tx, ctx, "incident.close", row, { outcome: input.outcome });
    return detailIn(tx, id);
  });
}

export async function reopen(db: Db, ctx: RequestContext, id: string, reason: string) {
  return withTransaction(db, async (tx) => {
    const row = await lockIncident(tx, id);
    if (row.status !== "closed")
      throw new DomainError("not_closed", "Cette déclaration n'est pas close.", 409);
    await tx.query(
      `update quality.incidents set status = 'analysing', outcome = null, conclusion = null, answer = null, closed_at = null
        where id = $1`,
      [id],
    );
    await event(tx, ctx, id, "reopened", reason);
    await audit(tx, ctx, "incident.reopen", row);
    return detailIn(tx, id);
  });
}

/* ------------------------------------------------------------------ lire */

const toIncident = (r: IncidentRow) => ({
  id: r.id,
  number: r.number,
  kind: r.kind,
  severity: r.severity,
  departmentCode: r.department_code,
  place: r.place,
  happenedOn: r.happened_on,
  happenedAt: r.happened_at?.slice(0, 5) ?? null,
  description: r.description,
  immediateAction: r.immediate_action,
  status: r.status,
  outcome: r.outcome,
  conclusion: r.conclusion,
  answer: r.answer,
  anonymous: r.anonymous,
  reportedBy: r.anonymous ? null : (r.reported_by_name ?? r.reported_by),
  reportedAt: r.reported_at.toISOString(),
  closedAt: r.closed_at?.toISOString() ?? null,
});

async function detailIn(tx: Tx | Db, id: string) {
  const row = (
    await tx.query<IncidentRow>(`select ${COLS} from quality.incidents where id = $1`, [id])
  ).rows[0];
  if (!row) throw notFound("Déclaration");
  const events = await tx.query<{
    kind: string;
    note: string | null;
    recorded_by: string;
    recorded_by_name: string | null;
    recorded_at: Date;
  }>(
    `select kind, note, recorded_by, recorded_by_name, recorded_at from quality.incident_events where incident_id = $1 order by id`,
    [id],
  );
  const actions = await tx.query<ActionRow>(
    `${ACTIONS} where a.incident_id = $1 order by a.due_on, a.created_at`,
    [id],
  );
  const patient = row.patient_id
    ? ((await patientSummaries(tx, [row.patient_id])).get(row.patient_id) ?? null)
    : null;
  return {
    ...toIncident(row),
    patient: patient && { name: patient.name, identifier: patient.identifier },
    actions: actions.rows.map(toAction),
    events: events.rows.map((e) => ({
      kind: e.kind,
      note: e.note,
      by: e.recorded_by_name ?? e.recorded_by,
      at: e.recorded_at.toISOString(),
    })),
  };
}

/** Lecture tracée : une déclaration peut nommer un patient ou un collègue. */
export async function getIncident(db: Db, ctx: RequestContext, id: string) {
  const detail = await detailIn(db, id);
  await writeAudit(db, ctx, {
    action: "quality.incident.read",
    entityType: "incident",
    entityId: id,
    detail: { number: detail.number },
  });
  return detail;
}

export async function listIncidents(db: Db, f: IncidentFilter, limit = 300) {
  const res = await db.query<IncidentRow & { open_actions: number; late: number; total: number }>(
    `select ${COLS}, a.open_actions, a.late, count(*) over ()::int as total from quality.incidents i
       cross join lateral (select count(*)::int as open_actions, (count(*) filter (where due_on < $7::date))::int as late
                             from quality.actions x where x.incident_id = i.id and ${OPEN_ACTION}) a
      where (case $1 when 'open' then status <> 'closed' when 'closed' then status = 'closed' else true end)
        and ($2::text is null or department_code = $2) and ($3::text is null or kind = $3) and ($4::text is null or severity = $4)
        and ($5::date is null or happened_on >= $5) and ($6::date is null or happened_on <= $6)
      order by case when status = 'closed' then 1 else 0 end,
               case when status = 'closed' then 0 else array_position(array['critical', 'serious', 'minor', 'none'], severity) end,
               reported_at desc limit $8`,
    [
      f.state,
      f.department ?? null,
      f.kind ?? null,
      f.severity ?? null,
      f.from ?? null,
      f.to ?? null,
      localDate(new Date()),
      limit,
    ],
  );
  return {
    total: res.rows[0]?.total ?? 0,
    incidents: res.rows.map((r) => {
      const { id, number, kind, severity, departmentCode, happenedOn, status, ...rest } =
        toIncident(r);
      return {
        id,
        number,
        kind,
        severity,
        departmentCode,
        happenedOn,
        status,
        outcome: rest.outcome,
        anonymous: rest.anonymous,
        reportedAt: rest.reportedAt,
        closedAt: rest.closedAt,
        openActions: r.open_actions,
        lateActions: r.late,
      };
    }),
  };
}

/** Registre pour tableur : ni nom, ni texte libre, ni déclaration nommée distinguée d'une anonyme. */
export async function exportIncidents(db: Db, ctx: RequestContext, f: IncidentFilter) {
  const { incidents } = await listIncidents(db, f, 100_000);
  await writeAudit(db, ctx, {
    action: "quality.incident.export",
    entityType: "incident",
    detail: { count: incidents.length },
  });
  return toCsv([
    [
      "numero",
      "date",
      "type",
      "consequence",
      "service",
      "etat",
      "suite",
      "mesures_en_cours",
      "mesures_en_retard",
    ],
    ...incidents.map((i) => [
      i.number,
      i.happenedOn,
      KIND_FR[i.kind] ?? i.kind,
      SEVERITY_FR[i.severity] ?? i.severity,
      i.departmentCode,
      STATUS_FR[i.status],
      i.outcome ? (OUTCOME_FR[i.outcome] ?? i.outcome) : "",
      i.openActions,
      i.lateActions,
    ]),
  ]);
}
const KIND_FR: Record<string, string> = {
  fall: "chute",
  medication: "médicament",
  identity: "erreur d'identité",
  care: "soin ou acte",
  transfusion: "transfusion",
  infection: "infection",
  equipment: "matériel",
  blood_exposure: "exposition au sang",
  delay: "retard ou attente",
  violence: "violence",
  premises: "locaux",
  other: "autre",
};
const SEVERITY_FR: Record<string, string> = {
  none: "aucune",
  minor: "légère",
  serious: "grave",
  critical: "décès ou danger vital",
};
const STATUS_FR = { reported: "déclaré", analysing: "en analyse", closed: "clos" };
const OUTCOME_FR: Record<string, string> = {
  analysed: "analysé",
  not_retained: "non retenu",
  duplicate: "déjà déclaré",
};

/* ------------------------------------------------------------------ compter */

/** Des nombres seulement : aucun numéro de déclaration, aucun nom. */
export async function incidentCounts(db: Db, from: string, to: string) {
  const byOf = async (column: "kind" | "severity" | "department_code") =>
    Object.fromEntries(
      (
        await db.query<{ k: string; n: number }>(
          `select ${column} as k, count(*)::int as n from quality.incidents
            where happened_on between $1 and $2 and outcome is distinct from 'duplicate' group by 1 order by 2 desc, 1`,
          [from, to],
        )
      ).rows.map((r) => [r.k, r.n]),
    );
  const [kind, severity, department, now, closed] = await Promise.all([
    byOf("kind"),
    byOf("severity"),
    byOf("department_code"),
    db.query<{ waiting: number; analysing: number; open_actions: number; late: number }>(
      `select (select count(*)::int from quality.incidents where status = 'reported') as waiting,
              (select count(*)::int from quality.incidents where status = 'analysing') as analysing,
              (select count(*)::int from quality.actions where ${OPEN_ACTION}) as open_actions,
              (select count(*)::int from quality.actions where ${OPEN_ACTION} and due_on < $1::date) as late`,
      [localDate(new Date())],
    ),
    db.query<{ n: number; days: number | null }>(
      `select count(*)::int as n,
              round((percentile_cont(0.5) within group (order by extract(epoch from closed_at - reported_at) / 86400))::numeric, 1)::float as days
         from quality.incidents where status = 'closed' and ${localDays("closed_at", "$1", "$2")}`,
      [from, to],
    ),
  ]);
  const c = now.rows[0] as (typeof now.rows)[number];
  return {
    total: Object.values(kind).reduce((n, x) => n + x, 0),
    byKind: kind,
    bySeverity: severity,
    byDepartment: department,
    waiting: c.waiting,
    analysing: c.analysing,
    openActions: c.open_actions,
    lateActions: c.late,
    closed: closed.rows[0]?.n ?? 0,
    medianDaysToClose: closed.rows[0]?.days ?? null,
  };
}
