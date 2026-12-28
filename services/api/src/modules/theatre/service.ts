import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { can } from "../../auth/permissions.ts";
import { groupBy } from "../../common/group.ts";
import { esc } from "../../common/html.ts";
import { nextNumber } from "../../common/numbering.ts";
import { localDate, localDays } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { activeAllergies } from "../clinical/service.ts";
import { isDeceased, patientSummaries, relatedPatientIds } from "../identity/interface.ts";
import { completeTicketIn, getOrder, startTicketIn, ticketContext } from "../orders/service.ts";
import { clashes, engage, finishEngagement, release, requireCarer } from "../staff/engagements.ts";
import {
  assignTrays,
  dropTrays,
  returnTrays,
  traysOf,
  useTrays,
} from "../sterilization/service.ts";
import { consumeForPatient, returnUsage } from "../stock/service.ts";
import { activeItems, PHASES, type Phase } from "./settings.ts";

const DEPARTMENT = "BLOC";
/** Garde-fou de saisie : au-delà, la date de fin est une erreur de frappe. */
const MAX_HOURS = 24;

export const TEAM_ROLES = [
  "surgeon",
  "anaesthetist",
  "assistant",
  "scrub_nurse",
  "circulating_nurse",
] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];
const ROLE_CATEGORIES: Record<TeamRole, readonly string[]> = {
  surgeon: ["physician"],
  anaesthetist: ["physician", "nurse"],
  assistant: ["physician", "nurse", "midwife", "care_assistant"],
  scrub_nurse: ["nurse", "midwife"],
  circulating_nurse: ["nurse", "midwife", "care_assistant"],
};

type Status = "to_schedule" | "scheduled" | "in_progress" | "done" | "cancelled";
interface OpRow {
  id: string;
  number: string;
  patient_id: string;
  ticket_id: string;
  emergency: boolean;
  room_code: string | null;
  starts_at: Date | null;
  ends_at: Date | null;
  status: Status;
  override_reason: string | null;
  no_tray_reason: string | null;
  started_at: Date | null;
  finished_at: Date | null;
  cancel_reason: string | null;
}
interface TeamRow {
  operation_id: string;
  user_id: string;
  name: string;
  role: TeamRole;
  conflict: string | null;
}
const toOp = (r: OpRow) => ({
  id: r.id,
  number: r.number,
  patientId: r.patient_id,
  emergency: r.emergency,
  roomCode: r.room_code,
  startsAt: r.starts_at?.toISOString() ?? null,
  endsAt: r.ends_at?.toISOString() ?? null,
  status: r.status,
  overrideReason: r.override_reason,
  noTrayReason: r.no_tray_reason,
  startedAt: r.started_at?.toISOString() ?? null,
  finishedAt: r.finished_at?.toISOString() ?? null,
  cancelReason: r.cancel_reason,
});
const toMember = (m: TeamRow) => ({
  userId: m.user_id,
  name: m.name,
  role: m.role,
  conflict: m.conflict,
});

async function lockOp(tx: Tx, id: string, ...allowed: Status[]): Promise<OpRow> {
  const res = await tx.query<OpRow>("select * from theatre.operations where id = $1 for update", [
    id,
  ]);
  const row = res.rows[0];
  if (!row) throw notFound("Intervention");
  if (!allowed.includes(row.status))
    throw new DomainError(
      "wrong_status",
      "Cette étape n'est pas possible dans l'état actuel de l'intervention.",
      409,
      { status: row.status },
    );
  return row;
}
const teamOf = async (tx: Tx | Db, ids: string[]) =>
  groupBy(
    (
      await tx.query<TeamRow>(
        "select * from theatre.team where operation_id = any($1::uuid[]) order by role desc, name",
        [ids],
      )
    ).rows,
    (r) => r.operation_id,
  );

/* ------------------------------------------------------------------ création et annulation par la caisse */

/** Ticket du bloc libéré par la caisse (ou urgence vitale) : une intervention attend d'être programmée. */
export async function createFromTicket(tx: Tx, ctx: RequestContext, ticketId: string) {
  const c = await ticketContext(tx, ticketId);
  if (await isDeceased(tx, c.patientId)) return; // facture réglée après le décès : rien à programmer
  const order = await getOrder(tx as unknown as Db, c.orderId);
  const number = await nextNumber(tx, "theatre", "operation", "OP");
  const res = await tx.query<{ id: string }>(
    `insert into theatre.operations (number, patient_id, ticket_id, order_id, emergency)
     values ($1, $2, $3, $4, $5) returning id`,
    [number, c.patientId, ticketId, c.orderId, order.emergency],
  );
  await writeAudit(tx, ctx, {
    action: "theatre.request",
    entityType: "operation",
    entityId: res.rows[0]?.id ?? null,
    patientId: c.patientId,
    detail: { number, orderNumber: c.orderNumber },
  });
}

/** Avoir de la caisse : l'intervention pas encore commencée quitte le programme et libère tout ce qu'elle réservait. */
export const cancelOfOrder = (tx: Tx, ctx: RequestContext, orderId: string): Promise<void> =>
  cancelPending(tx, ctx, "order_id", [orderId], "avoir de la caisse");
/** Patient décédé : ses interventions pas encore commencées quittent le programme. */
export const cancelOfPatient = (
  tx: Tx,
  ctx: RequestContext,
  patientIds: readonly string[],
): Promise<void> => cancelPending(tx, ctx, "patient_id", patientIds, "patient décédé");

async function cancelPending(
  tx: Tx,
  ctx: RequestContext,
  column: "order_id" | "patient_id",
  ids: readonly string[],
  reason: string,
): Promise<void> {
  const res = await tx.query<OpRow>(
    `select * from theatre.operations where ${column} = any($1::uuid[]) and status in ('to_schedule', 'scheduled')
      order by id for update`,
    [ids],
  );
  for (const op of res.rows) {
    await free(tx, op.id);
    await tx.query(
      "update theatre.operations set status = 'cancelled', cancel_reason = $2 where id = $1",
      [op.id, reason],
    );
    await writeAudit(tx, ctx, {
      action: "theatre.cancel",
      entityType: "operation",
      entityId: op.id,
      patientId: op.patient_id,
      detail: { reason },
    });
  }
}
async function free(tx: Tx, id: string): Promise<void> {
  await release(tx, "operation", id);
  await dropTrays(tx, id);
  await tx.query("delete from theatre.team where operation_id = $1", [id]);
}

/* ------------------------------------------------------------------ programme */

export interface ScheduleInput {
  roomCode: string;
  startsAt: string;
  endsAt: string;
  team: { userId: string; role: TeamRole }[];
  trays: string[];
  noTrayReason?: string | undefined;
  /** Urgence vitale seulement : garder une personne déjà prévue ailleurs, avec le motif. */
  overrideReason?: string | undefined;
}

/** Programme (ou reprogramme) : salle, patient, équipe et plateaux réservés ensemble, ou rien. */
export async function schedule(db: Db, ctx: RequestContext, id: string, input: ScheduleInput) {
  try {
    await withTransaction(db, async (tx) => {
      const op = await lockOp(tx, id, "to_schedule", "scheduled");
      const startsAt = new Date(input.startsAt);
      const endsAt = new Date(input.endsAt);
      if (endsAt <= startsAt || endsAt.getTime() - startsAt.getTime() > MAX_HOURS * 3_600_000)
        throw new DomainError("bad_dates", "Vérifiez les heures de début et de fin.", 400);
      if (endsAt <= new Date())
        throw new DomainError("in_the_past", "Cette période est déjà passée.", 400);
      if (input.overrideReason && !op.emergency)
        throw new DomainError(
          "not_an_emergency",
          "Seule une urgence vitale déclarée par un médecin permet de passer outre.",
          409,
        );
      if (input.overrideReason && !can(ctx.user.roles, "order:emergency"))
        throw new DomainError("forbidden", "Seul un médecin peut passer outre.", 403);
      if (new Set(input.team.map((m) => m.userId)).size !== input.team.length)
        throw new DomainError("duplicate_member", "Une personne figure deux fois.", 400);
      if (!input.team.some((m) => m.role === "surgeon"))
        throw new DomainError("surgeon_required", "Indiquez le chirurgien.", 400);
      const room = await tx.query("select 1 from theatre.rooms where code = $1 and active", [
        input.roomCode,
      ]);
      if (!room.rowCount) throw new DomainError("unknown_room", "Salle inconnue ou fermée.", 400);
      await free(tx, id);
      await tx.query(
        `update theatre.operations set room_code = $2, starts_at = $3, ends_at = $4, status = 'scheduled',
                override_reason = $5, no_tray_reason = $6, cancel_reason = null where id = $1`,
        [
          id,
          input.roomCode,
          startsAt,
          endsAt,
          input.overrideReason ?? null,
          input.noTrayReason ?? null,
        ],
      );
      for (const m of [...input.team].sort((a, b) => a.userId.localeCompare(b.userId))) {
        const carer = await requireCarer(tx, m.userId, ROLE_CATEGORIES[m.role]);
        const [clash] = input.overrideReason
          ? await clashes(tx, m.userId, "operation", DEPARTMENT, [{ startsAt, endsAt }])
          : [null];
        if (!clash)
          await engage(tx, {
            userId: m.userId,
            kind: "operation",
            departmentCode: DEPARTMENT,
            startsAt,
            endsAt,
            refType: "operation",
            refId: id,
          });
        await tx.query(
          "insert into theatre.team (operation_id, user_id, name, role, conflict) values ($1, $2, $3, $4, $5)",
          [id, m.userId, carer.name, m.role, clash?.message ?? null],
        );
      }
      const sameTime = await tx.query<{ id: string }>(
        `select id from theatre.operations where id <> $1 and status in ('scheduled', 'in_progress')
            and starts_at < $3 and ends_at > $2`,
        [id, startsAt, endsAt],
      );
      await assignTrays(
        tx,
        id,
        [...new Set(input.trays)],
        sameTime.rows.map((r) => r.id),
      );
      await writeAudit(tx, ctx, {
        action: "theatre.schedule",
        entityType: "operation",
        entityId: id,
        patientId: op.patient_id,
        detail: {
          room: input.roomCode,
          startsAt: input.startsAt,
          team: input.team.map((m) => m.userId),
          override: input.overrideReason !== undefined,
        },
      });
    });
  } catch (error) {
    const constraint = (error as { constraint?: string }).constraint;
    if (constraint === "operations_room_free")
      throw new DomainError("room_busy", "Cette salle est déjà prise à ces heures.", 409);
    if (constraint === "operations_patient_free")
      throw new DomainError(
        "patient_busy",
        "Ce patient a déjà une intervention prévue à ces heures.",
        409,
      );
    throw error;
  }
  return getOperation(db, ctx, id);
}

/** Report : la salle, l'équipe et les plateaux sont libérés ; l'intervention attend une nouvelle date. */
export async function postpone(db: Db, ctx: RequestContext, id: string, reason: string) {
  await withTransaction(db, async (tx) => {
    const op = await lockOp(tx, id, "scheduled");
    await free(tx, id);
    await tx.query(
      `update theatre.operations set status = 'to_schedule', room_code = null, starts_at = null, ends_at = null,
              override_reason = null, no_tray_reason = null, cancel_reason = $2 where id = $1`,
      [id, reason],
    );
    // La liste de contrôle signée pour la date reportée ne vaut pas pour la suivante : gardée au dossier, à refaire.
    await tx.query(
      "update theatre.checklists set voided_at = now() where operation_id = $1 and voided_at is null",
      [id],
    );
    await writeAudit(tx, ctx, {
      action: "theatre.postpone",
      entityType: "operation",
      entityId: id,
      patientId: op.patient_id,
      detail: { reason },
    });
  });
  return getOperation(db, ctx, id);
}

/* ------------------------------------------------------------------ déroulement */

/** Une étape de la liste de contrôle est signée en entier ou pas du tout. */
export async function completeChecklist(
  db: Db,
  ctx: RequestContext,
  id: string,
  phase: Phase,
  codes: string[],
) {
  await withTransaction(db, async (tx) => {
    const op = await lockOp(tx, id, phase === "sign_out" ? "in_progress" : "scheduled");
    const items = await activeItems(tx, phase);
    const missing = items.filter((i) => !codes.includes(i.code));
    if (missing.length > 0)
      throw new DomainError(
        "checklist_incomplete",
        "Tous les points de la liste doivent être vérifiés.",
        400,
        { missing: missing.map((i) => i.code) },
      );
    const res = await tx.query(
      `insert into theatre.checklists (operation_id, phase, answers, completed_by, completed_by_name)
       values ($1, $2, $3, $4, $5) on conflict do nothing`,
      [
        id,
        phase,
        JSON.stringify(items.map((i) => ({ code: i.code, fr: i.labelFr, ar: i.labelAr }))),
        ctx.user.id,
        ctx.user.name,
      ],
    );
    if (!res.rowCount) throw new DomainError("already_signed", "Cette étape est déjà signée.", 409);
    await writeAudit(tx, ctx, {
      action: "theatre.checklist",
      entityType: "operation",
      entityId: id,
      patientId: op.patient_id,
      detail: { phase },
    });
  });
  return getOperation(db, ctx, id);
}
const donePhases = async (tx: Tx, id: string): Promise<Set<Phase>> =>
  new Set(
    (
      await tx.query<{ phase: Phase }>(
        "select phase from theatre.checklists where operation_id = $1 and voided_at is null",
        [id],
      )
    ).rows.map((r) => r.phase),
  );

/** Début : liste de contrôle signée, instruments stériles. L'urgence vitale passe outre la liste, jamais la stérilité. */
export async function start(db: Db, ctx: RequestContext, id: string, overrideReason?: string) {
  await withTransaction(db, async (tx) => {
    const op = await lockOp(tx, id, "scheduled");
    const phases = await donePhases(tx, id);
    const missing = (["sign_in", "time_out"] as const).filter((p) => !phases.has(p));
    if (missing.length > 0) {
      if (!op.emergency || !overrideReason)
        throw new DomainError(
          "checklist_required",
          op.emergency
            ? "Liste de contrôle non signée : en urgence vitale, écrivez le motif pour commencer."
            : "Signez d'abord la liste de contrôle (avant l'anesthésie et avant l'incision).",
          409,
          { missing },
        );
      if (!can(ctx.user.roles, "order:emergency"))
        throw new DomainError("forbidden", "Seul un médecin peut passer outre.", 403);
    }
    const used = await useTrays(tx, id);
    if (used === 0 && !op.no_tray_reason)
      throw new DomainError(
        "tray_required",
        "Aucun plateau stérile n'est prévu : ajoutez-le au programme, ou écrivez pourquoi il n'y en a pas.",
        409,
      );
    await startTicketIn(tx, ctx, op.ticket_id);
    await tx.query(
      `update theatre.operations set status = 'in_progress', started_at = now(),
              override_reason = coalesce($2, override_reason) where id = $1`,
      [id, missing.length > 0 ? overrideReason : null],
    );
    await writeAudit(tx, ctx, {
      action: "theatre.start",
      entityType: "operation",
      entityId: id,
      patientId: op.patient_id,
      detail: { checklistMissing: missing },
    });
  });
  return getOperation(db, ctx, id);
}

/**
 * Fin : liste de sortie signée et matériel relu. Le ticket se termine, ce qui prélève la recette de l'acte dans la réserve ;
 * les plateaux repartent à la stérilisation et l'équipe redevient disponible.
 */
export async function finish(db: Db, ctx: RequestContext, id: string) {
  await withTransaction(db, async (tx) => {
    const op = await lockOp(tx, id, "in_progress");
    if (!(await donePhases(tx, id)).has("sign_out"))
      throw new DomainError(
        "checklist_required",
        "Signez d'abord la liste de contrôle de fin d'intervention.",
        409,
        { missing: ["sign_out"] },
      );
    await tx.query(
      "update theatre.operations set status = 'done', finished_at = now(), materials_confirmed_by = $2 where id = $1",
      [id, ctx.user.id],
    );
    await completeTicketIn(tx, ctx, op.ticket_id);
    await returnTrays(tx, id);
    await finishEngagement(tx, "operation", id);
    await writeAudit(tx, ctx, {
      action: "theatre.finish",
      entityType: "operation",
      entityId: id,
      patientId: op.patient_id,
    });
  });
  return getOperation(db, ctx, id);
}

/* ------------------------------------------------------------------ médicaments et matériel */

interface MaterialRow {
  id: string;
  item_code: string;
  label: string;
  quantity: number;
  usage: "anaesthesia" | "surgery";
  depot_code: string;
  lots: { lotId: string; quantity: number }[];
  missing: number;
  shortfall_id: string | null;
  added_by_name: string | null;
  added_at: Date;
  voided_at: Date | null;
  void_reason: string | null;
}
const toMaterial = (m: MaterialRow) => ({
  id: m.id,
  itemCode: m.item_code,
  label: m.label,
  quantity: m.quantity,
  usage: m.usage,
  depot: m.depot_code,
  missing: m.missing,
  addedBy: m.added_by_name,
  addedAt: m.added_at.toISOString(),
  voidedAt: m.voided_at?.toISOString() ?? null,
  voidReason: m.void_reason,
});

/** Article utilisé : il sort du stock tout de suite, lot par lot. En plus de la recette de l'acte, prélevée à la fin. */
export async function addMaterial(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: { itemCode: string; quantity: number; usage: "anaesthesia" | "surgery" },
) {
  return withTransaction(db, async (tx) => {
    const op = await lockOp(tx, id, "scheduled", "in_progress");
    const used = await consumeForPatient(tx, ctx, {
      itemCode: input.itemCode,
      quantity: input.quantity,
      department: DEPARTMENT,
      patientId: op.patient_id,
      refType: "operation",
      refId: op.number,
    });
    const res = await tx.query<MaterialRow>(
      `insert into theatre.materials
         (operation_id, item_code, label, quantity, usage, depot_code, lots, missing, shortfall_id, added_by, added_by_name)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning *`,
      [
        id,
        input.itemCode,
        used.label,
        input.quantity,
        input.usage,
        used.depot,
        JSON.stringify(used.lots),
        used.missing,
        used.shortfallId,
        ctx.user.id,
        ctx.user.name,
      ],
    );
    const row = res.rows[0] as MaterialRow;
    await writeAudit(tx, ctx, {
      action: "theatre.material-add",
      entityType: "operation",
      entityId: id,
      patientId: op.patient_id,
      detail: { materialId: row.id, item: input.itemCode, quantity: input.quantity },
    });
    return toMaterial(row);
  });
}

/** Erreur de saisie : la ligne reste visible, barrée, et les unités reviennent dans leurs lots. */
export async function voidMaterial(
  db: Db,
  ctx: RequestContext,
  id: string,
  materialId: string,
  reason: string,
) {
  return withTransaction(db, async (tx) => {
    const op = await lockOp(tx, id, "scheduled", "in_progress");
    const res = await tx.query<MaterialRow>(
      `update theatre.materials set voided_at = now(), voided_by = $3, void_reason = $4
        where id = $1 and operation_id = $2 and voided_at is null returning *`,
      [materialId, id, ctx.user.id, reason],
    );
    const row = res.rows[0];
    if (!row) throw notFound("Ligne de matériel");
    await returnUsage(tx, ctx, {
      depot: row.depot_code,
      lots: row.lots,
      shortfallId: row.shortfall_id === null ? null : Number(row.shortfall_id),
      patientId: op.patient_id,
      refType: "operation",
      refId: op.number,
      reason,
    });
    await writeAudit(tx, ctx, {
      action: "theatre.material-void",
      entityType: "operation",
      entityId: id,
      patientId: op.patient_id,
      detail: { materialId },
    });
    return toMaterial(row);
  });
}

/* ------------------------------------------------------------------ comptes rendus */

export type ReportKind = "surgery" | "anaesthesia";
const REPORT_ROLES: Record<ReportKind, readonly TeamRole[]> = {
  surgery: ["surgeon"],
  anaesthesia: ["anaesthetist"],
};

export async function signReport(
  db: Db,
  ctx: RequestContext,
  id: string,
  kind: ReportKind,
  text: string,
) {
  await withTransaction(db, async (tx) => {
    const op = await lockOp(tx, id, "in_progress", "done");
    const mine = (await teamOf(tx, [id])).get(id)?.find((m) => m.user_id === ctx.user.id);
    if (!mine || !REPORT_ROLES[kind].includes(mine.role))
      throw new DomainError(
        "not_author",
        kind === "surgery"
          ? "Le compte rendu opératoire est signé par le chirurgien de l'intervention."
          : "Le compte rendu d'anesthésie est signé par l'anesthésiste de l'intervention.",
        403,
      );
    const res = await tx.query(
      `insert into theatre.reports (operation_id, kind, text, signed_by, signed_by_name)
       values ($1, $2, $3, $4, $5) on conflict do nothing`,
      [id, kind, text, ctx.user.id, ctx.user.name],
    );
    if (!res.rowCount)
      throw new DomainError("already_signed", "Ce compte rendu est déjà signé.", 409);
    await writeAudit(tx, ctx, {
      action: "theatre.report-sign",
      entityType: "operation",
      entityId: id,
      patientId: op.patient_id,
      detail: { kind },
    });
  });
  return getOperation(db, ctx, id);
}

/* ------------------------------------------------------------------ lecture */

/** Programme d'un jour, ou interventions d'un patient ; ce qui attend une date et ce qui est en cours est toujours montré. */
export async function listOperations(
  db: Db,
  ctx: RequestContext,
  filter: { date: string } | { patientId: string },
) {
  const patients = "patientId" in filter ? await relatedPatientIds(db, filter.patientId) : null;
  const res = await db.query<OpRow>(
    patients
      ? "select * from theatre.operations where patient_id = any($1::uuid[]) order by created_at desc limit 100"
      : `select * from theatre.operations
          where status in ('to_schedule', 'in_progress') or ${localDays("starts_at", "$1")}
             or ${localDays("ends_at", "$1")}
          order by starts_at nulls first, emergency desc, created_at limit 300`,
    [patients ?? (filter as { date: string }).date],
  );
  const ids = res.rows.map((r) => r.id);
  const teams = await teamOf(db, ids);
  const people = await patientSummaries(
    db,
    res.rows.map((r) => r.patient_id),
  );
  const out = [];
  for (const r of res.rows)
    out.push({
      ...toOp(r),
      patient: people.get(r.patient_id) ?? null,
      acts: await actsOf(db, r.ticket_id),
      team: (teams.get(r.id) ?? []).map(toMember),
    });
  if ("patientId" in filter)
    await writeAudit(db, ctx, {
      action: "theatre.patient-read",
      entityType: "patient",
      entityId: filter.patientId,
      patientId: filter.patientId,
    });
  return out;
}
const actsOf = async (tx: Tx | Db, ticketId: string) =>
  (await ticketContext(tx, ticketId)).items.map((i) => ({
    code: i.actCode,
    labelFr: i.labelFr,
    labelAr: i.labelAr,
    quantity: i.quantity,
  }));

/** Interface pour les repas : interventions de ces patients qui touchent ces jours locaux. Ni acte, ni équipe. */
export async function operationsBetween(
  tx: Tx | Db,
  patientIds: readonly string[],
  from: string,
  to: string,
) {
  const res = await tx.query<OpRow>(
    `select * from theatre.operations
      where patient_id = any($1::uuid[]) and status in ('scheduled', 'in_progress', 'done')
        and (${localDays("starts_at", "$2", "$3")} or ${localDays("ends_at", "$2", "$3")})
      order by starts_at`,
    [patientIds, from, to],
  );
  return res.rows.map((r) => ({
    id: r.id,
    patientId: r.patient_id,
    status: r.status,
    startsAt: r.starts_at as Date,
    endsAt: r.ends_at as Date,
  }));
}

/** Ce que la stérilisation affiche d'une intervention : numéro, jour, patient. */
export async function operationBriefs(db: Db, ctx: RequestContext, ids: string[]) {
  const res = await db.query<OpRow>(
    "select * from theatre.operations where id = any($1::uuid[]) order by started_at",
    [ids],
  );
  const people = await patientSummaries(
    db,
    res.rows.map((r) => r.patient_id),
  );
  for (const r of res.rows)
    await writeAudit(db, ctx, {
      action: "sterilization.trace-read",
      entityType: "operation",
      entityId: r.id,
      patientId: r.patient_id,
    });
  return new Map(
    res.rows.map((r) => [
      r.id,
      {
        id: r.id,
        number: r.number,
        startedAt: r.started_at?.toISOString() ?? null,
        patient: people.get(r.patient_id) ?? null,
      },
    ]),
  );
}

export async function getOperation(db: Db, ctx: RequestContext, id: string) {
  return withTransaction(db, async (tx) => {
    const op = (await tx.query<OpRow>("select * from theatre.operations where id = $1", [id]))
      .rows[0];
    if (!op) throw notFound("Intervention");
    const checklists = await tx.query<{
      phase: Phase;
      answers: { code: string; fr: string; ar: string }[];
      completed_by_name: string | null;
      completed_at: Date;
    }>("select * from theatre.checklists where operation_id = $1 and voided_at is null", [id]);
    const materials = await tx.query<MaterialRow>(
      "select * from theatre.materials where operation_id = $1 order by added_at",
      [id],
    );
    const reports = await tx.query<{
      kind: ReportKind;
      text: string;
      signed_by_name: string | null;
      signed_at: Date;
    }>("select * from theatre.reports where operation_id = $1 order by kind desc", [id]);
    const steps = [];
    for (const phase of PHASES) {
      const done = checklists.rows.find((c) => c.phase === phase);
      const items = await activeItems(tx, phase);
      steps.push({
        phase,
        // Une étape signée montre les textes tels qu'ils étaient ce jour-là.
        items: done
          ? done.answers.map((a) => ({ code: a.code, labelFr: a.fr, labelAr: a.ar }))
          : items.map(({ code, labelFr, labelAr }) => ({ code, labelFr, labelAr })),
        validated: items.every((i) => i.validatedBy !== null),
        completedBy: done?.completed_by_name ?? null,
        completedAt: done?.completed_at.toISOString() ?? null,
      });
    }
    const allergies = await activeAllergies(tx, op.patient_id);
    await writeAudit(tx, ctx, {
      action: "theatre.read",
      entityType: "operation",
      entityId: id,
      patientId: op.patient_id,
    });
    return {
      ...toOp(op),
      patient: (await patientSummaries(tx, [op.patient_id])).get(op.patient_id) ?? null,
      allergies,
      acts: await actsOf(tx, op.ticket_id),
      team: ((await teamOf(tx, [id])).get(id) ?? []).map(toMember),
      trays: await traysOf(tx, id),
      checklist: steps,
      materials: materials.rows.map(toMaterial),
      reports: reports.rows.map((r) => ({
        kind: r.kind,
        text: r.text,
        signedBy: r.signed_by_name,
        signedAt: r.signed_at.toISOString(),
      })),
    };
  });
}

const REPORT_TITLE: Record<ReportKind, { fr: string; ar: string }> = {
  surgery: { fr: "Compte rendu opératoire", ar: "تقرير العملية" },
  anaesthesia: { fr: "Compte rendu d'anesthésie", ar: "تقرير التخدير" },
};
export async function printReport(db: Db, ctx: RequestContext, id: string, kind: ReportKind) {
  const op = await getOperation(db, ctx, id);
  const r = op.reports.find((x) => x.kind === kind);
  if (!r) throw notFound("Compte rendu");
  const title = REPORT_TITLE[kind];
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${esc(title.fr)} ${esc(op.number)}</title></head><body>
<h2>CHU Djibouti — ${esc(title.fr)} ${esc(op.number)}</h2><h2 dir="rtl" lang="ar">مستشفى جيبوتي الجامعي — ${title.ar}</h2>
<p>Patient · المريض : ${esc(op.patient?.name ?? "—")} (${esc(op.patient?.identifier ?? "—")})<br>
Date · التاريخ : ${op.startedAt ? esc(localDate(new Date(op.startedAt))) : "—"}<br>
Intervention · العملية : ${op.acts.map((a) => `${esc(a.labelFr)} · <span dir="rtl">${esc(a.labelAr)}</span>`).join("<br>")}<br>
Équipe · الفريق : ${op.team.map((m) => esc(m.name)).join(", ")}</p>
<p dir="auto">${esc(r.text).replace(/\n/g, "<br>")}</p>
<p>Signé par · الموقّع : ${esc(r.signedBy ?? "—")} — ${esc(localDate(new Date(r.signedAt)))}</p></body></html>`;
}
