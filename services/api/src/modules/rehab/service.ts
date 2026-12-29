import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { groupBy } from "../../common/group.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { requireAct } from "../catalog/service.ts";
import { placeExtraOrderIn, stayRef } from "../hospitalization/service.ts";
import { completeTicketIn, getOrder, startTicketIn, ticketsOf } from "../orders/service.ts";
import { engage, finishEngagement, release, requireCarer } from "../staff/engagements.ts";

const DEPARTMENT = "REEDU";
/** Garde-fou de saisie : au-delà, la date de fin est une erreur de frappe. */
const MAX_HOURS = 8;

interface ProgramRow {
  id: string;
  stay_id: string;
  patient_id: string;
  order_id: string;
  order_number: string;
  act_code: string;
  act_label: string;
  goals: string;
  sessions_planned: number;
  status: "active" | "done" | "stopped";
  stop_reason: string | null;
  prescribed_by_name: string | null;
  prescribed_at: Date;
}
interface SessionRow {
  id: string;
  program_id: string;
  patient_id: string;
  therapist_id: string;
  therapist_name: string;
  starts_at: Date;
  ends_at: Date;
  status: "planned" | "done" | "missed" | "cancelled";
  note: string | null;
  closed_by_name: string | null;
}
const toSession = (s: SessionRow) => ({
  id: s.id,
  therapist: { id: s.therapist_id, name: s.therapist_name },
  startsAt: s.starts_at.toISOString(),
  endsAt: s.ends_at.toISOString(),
  status: s.status,
  note: s.note,
  closedBy: s.closed_by_name,
});

export async function listPrograms(db: Db, ctx: RequestContext, stayId: string) {
  return withTransaction(db, async (tx) => {
    const stay = await stayRef(tx, stayId);
    const programs = await tx.query<ProgramRow>(
      "select * from rehab.programs where stay_id = $1 order by prescribed_at desc",
      [stayId],
    );
    const sessions = await tx.query<SessionRow>(
      "select * from rehab.sessions where program_id = any($1::uuid[]) order by starts_at",
      [programs.rows.map((p) => p.id)],
    );
    const byProgram = groupBy(sessions.rows, (s) => s.program_id);
    await writeAudit(tx, ctx, {
      action: "rehab.read",
      entityType: "stay",
      entityId: stayId,
      patientId: stay.patientId,
    });
    const out = [];
    for (const p of programs.rows)
      out.push({
        id: p.id,
        orderNumber: p.order_number,
        orderStatus: (await getOrder(tx as unknown as Db, p.order_id)).status,
        actCode: p.act_code,
        actLabel: p.act_label,
        goals: p.goals,
        sessionsPlanned: p.sessions_planned,
        status: p.status,
        stopReason: p.stop_reason,
        prescribedBy: p.prescribed_by_name,
        prescribedAt: p.prescribed_at.toISOString(),
        sessions: (byProgram.get(p.id) ?? []).map(toSession),
      });
    return out;
  });
}

/** Le médecin prescrit un nombre de séances : c'est une demande de prestations, payée à la caisse comme les autres. */
export async function prescribeProgram(
  db: Db,
  ctx: RequestContext,
  stayId: string,
  input: { actCode: string; sessions: number; goals: string },
) {
  return withTransaction(db, async (tx) => {
    const act = await requireAct(tx, input.actCode);
    if (act.departmentCode !== DEPARTMENT)
      throw new DomainError("not_rehab", "Cet acte n'est pas un acte de rééducation.", 400);
    const order = await placeExtraOrderIn(tx, ctx, stayId, {
      items: [{ actCode: act.code, quantity: input.sessions }],
    });
    const res = await tx.query<{ id: string }>(
      `insert into rehab.programs
         (stay_id, patient_id, order_id, order_number, act_code, act_label, goals, sessions_planned,
          prescribed_by, prescribed_by_name)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
      [
        stayId,
        order.patientId,
        order.id,
        order.number,
        act.code,
        act.labelFr,
        input.goals,
        input.sessions,
        ctx.user.id,
        ctx.user.name,
      ],
    );
    const id = res.rows[0]?.id as string;
    await writeAudit(tx, ctx, {
      action: "rehab.prescribe",
      entityType: "stay",
      entityId: stayId,
      patientId: order.patientId,
      detail: { programId: id, sessions: input.sessions, orderNumber: order.number },
    });
    return { id, orderNumber: order.number };
  });
}

async function lockProgram(tx: Tx, id: string): Promise<ProgramRow> {
  const res = await tx.query<ProgramRow>("select * from rehab.programs where id = $1 for update", [
    id,
  ]);
  const row = res.rows[0];
  if (!row) throw notFound("Programme de rééducation");
  if (row.status !== "active")
    throw new DomainError("program_closed", "Ce programme est terminé ou arrêté.", 409);
  return row;
}

export async function planSession(
  db: Db,
  ctx: RequestContext,
  programId: string,
  input: { therapistId: string; startsAt: string; endsAt: string },
) {
  try {
    return await withTransaction(db, async (tx) => {
      const program = await lockProgram(tx, programId);
      const stay = await stayRef(tx, program.stay_id);
      if (stay.status !== "admitted")
        throw new DomainError("stay_not_admitted", "Ce patient n'est pas hospitalisé.", 409);
      if ((await getOrder(tx as unknown as Db, program.order_id)).status !== "released")
        throw new DomainError(
          "payment_required",
          "Les séances ne sont pas encore payées à la caisse.",
          409,
        );
      const startsAt = new Date(input.startsAt);
      const endsAt = new Date(input.endsAt);
      if (endsAt <= startsAt || endsAt.getTime() - startsAt.getTime() > MAX_HOURS * 3_600_000)
        throw new DomainError("bad_dates", "Vérifiez les heures de début et de fin.", 400);
      if (endsAt <= new Date())
        throw new DomainError("in_the_past", "Cette séance est déjà passée.", 400);
      // Une séance manquée ou annulée se replanifie : seules les séances prévues et faites comptent.
      const count = await tx.query<{ n: string }>(
        "select count(*) as n from rehab.sessions where program_id = $1 and status in ('planned', 'done')",
        [programId],
      );
      if (Number(count.rows[0]?.n) >= program.sessions_planned)
        throw new DomainError(
          "all_sessions_planned",
          "Toutes les séances payées sont déjà planifiées.",
          409,
        );
      const therapist = await requireCarer(tx, input.therapistId);
      const res = await tx.query<SessionRow>(
        `insert into rehab.sessions (program_id, patient_id, therapist_id, therapist_name, starts_at, ends_at, created_by)
         values ($1, $2, $3, $4, $5, $6, $7) returning *`,
        [
          programId,
          program.patient_id,
          therapist.userId,
          therapist.name,
          startsAt,
          endsAt,
          ctx.user.id,
        ],
      );
      const session = res.rows[0] as SessionRow;
      await engage(tx, {
        userId: therapist.userId,
        kind: "rehab",
        departmentCode: DEPARTMENT,
        startsAt,
        endsAt,
        refType: "rehab",
        refId: session.id,
      });
      await writeAudit(tx, ctx, {
        action: "rehab.session-plan",
        entityType: "stay",
        entityId: program.stay_id,
        patientId: program.patient_id,
        detail: { sessionId: session.id, therapist: therapist.userId },
      });
      return toSession(session);
    });
  } catch (error) {
    if ((error as { constraint?: string }).constraint === "sessions_patient_free")
      throw new DomainError(
        "patient_busy",
        "Ce patient a déjà une séance prévue à ces heures.",
        409,
      );
    throw error;
  }
}

/** Séance faite, manquée ou annulée. La première séance faite commence le ticket, la dernière le termine. */
export async function closeSession(
  db: Db,
  ctx: RequestContext,
  sessionId: string,
  input: { outcome: "done" | "missed" | "cancelled"; note: string },
) {
  return withTransaction(db, async (tx) => {
    const found = await tx.query<{ program_id: string }>(
      "select program_id from rehab.sessions where id = $1",
      [sessionId],
    );
    if (!found.rows[0]) throw notFound("Séance");
    const program = await lockProgram(tx, found.rows[0].program_id);
    const res = await tx.query<SessionRow>(
      `update rehab.sessions set status = $2, note = $3, closed_by = $4, closed_by_name = $5, closed_at = now()
        where id = $1 and status = 'planned' and ($2 <> 'done' or starts_at <= now()) returning *`,
      [sessionId, input.outcome, input.note, ctx.user.id, ctx.user.name],
    );
    const session = res.rows[0];
    if (!session)
      throw new DomainError(
        "session_not_closable",
        "Cette séance est déjà close, ou n'a pas encore commencé.",
        409,
      );
    if (input.outcome === "done") {
      await finishEngagement(tx, "rehab", sessionId);
      const ticket = (await ticketsOf(tx, program.order_id)).find(
        (t) => t.departmentCode === DEPARTMENT,
      );
      if (!ticket) throw new DomainError("ticket_required", "Ticket introuvable.", 409);
      if (ticket.status === "sent") await startTicketIn(tx, ctx, ticket.id);
      const done = await tx.query<{ n: string }>(
        "select count(*) as n from rehab.sessions where program_id = $1 and status = 'done'",
        [program.id],
      );
      if (Number(done.rows[0]?.n) >= program.sessions_planned) {
        await tx.query("update rehab.programs set status = 'done' where id = $1", [program.id]);
        await completeTicketIn(tx, ctx, ticket.id);
      }
    } else await release(tx, "rehab", sessionId);
    await writeAudit(tx, ctx, {
      action: `rehab.session-${input.outcome}`,
      entityType: "stay",
      entityId: program.stay_id,
      patientId: program.patient_id,
      detail: { sessionId },
    });
    return toSession(session);
  });
}

async function stopIn(tx: Tx, ctx: RequestContext, program: ProgramRow, reason: string) {
  const open = await tx.query<{ id: string }>(
    `update rehab.sessions set status = 'cancelled', note = $2, closed_by = $3, closed_at = now()
      where program_id = $1 and status = 'planned' returning id`,
    [program.id, reason, ctx.user.id],
  );
  for (const s of open.rows) await release(tx, "rehab", s.id);
  await tx.query("update rehab.programs set status = 'stopped', stop_reason = $2 where id = $1", [
    program.id,
    reason,
  ]);
  await writeAudit(tx, ctx, {
    action: "rehab.stop",
    entityType: "stay",
    entityId: program.stay_id,
    patientId: program.patient_id,
    detail: { programId: program.id },
  });
}

/** Arrêt par le médecin : les séances prévues sont annulées. Le remboursement éventuel est un avoir de la caisse. */
export async function stopProgram(db: Db, ctx: RequestContext, id: string, reason: string) {
  return withTransaction(db, async (tx) => {
    await stopIn(tx, ctx, await lockProgram(tx, id), reason);
    return { id, status: "stopped" as const };
  });
}
/** Sortie du patient ou avoir de la caisse : les soignants réservés redeviennent disponibles. */
export async function stopWhere(
  tx: Tx,
  ctx: RequestContext,
  where: { stayId: string } | { orderId: string },
  reason: string,
): Promise<void> {
  const res = await tx.query<ProgramRow>(
    `select * from rehab.programs where ${"stayId" in where ? "stay_id" : "order_id"} = $1 and status = 'active' for update`,
    ["stayId" in where ? where.stayId : where.orderId],
  );
  for (const p of res.rows) await stopIn(tx, ctx, p, reason);
}
