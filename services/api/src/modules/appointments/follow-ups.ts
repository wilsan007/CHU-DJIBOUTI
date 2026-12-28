import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { localDate } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { requireDepartment } from "../catalog/service.ts";
import {
  patientSummaries,
  relatedPatientIds,
  requireActivePatient,
  survivingPatient,
} from "../identity/interface.ts";
import { requirePractitioner } from "./schedule.ts";
import { bookAppointmentIn, type Appointment } from "./service.ts";

/**
 * « Patient à revoir » : le médecin demande, la réception planifie. Si le rendez-vous est annulé ensuite, la demande
 * redevient à planifier (`cancelInTx`) : un patient à revoir ne se perd pas en silence.
 */
export interface FollowUp {
  id: string;
  patientId: string;
  departmentCode: string;
  practitionerId: string | null;
  earliest: string;
  latest: string;
  note: string | null;
  status: "open" | "booked" | "cancelled";
  requestedBy: string;
  requestedByName: string | null;
  requestedAt: string;
  closedByName: string | null;
  closeReason: string | null;
  /** Encore à planifier alors que la date limite est passée. */
  overdue: boolean;
  appointment: { startsAt: string; practitionerId: string; status: Appointment["status"] } | null;
}

interface Row {
  id: string;
  patient_id: string;
  department_code: string;
  practitioner_id: string | null;
  earliest: string;
  latest: string;
  note: string | null;
  status: FollowUp["status"];
  requested_by: string;
  requested_by_name: string | null;
  requested_at: Date;
  closed_by_name: string | null;
  close_reason: string | null;
  starts_at: Date | null;
  appointment_practitioner: string | null;
  appointment_status: Appointment["status"] | null;
}

const SELECT = `select f.id, f.patient_id, f.department_code, f.practitioner_id, f.earliest::text, f.latest::text, f.note,
    f.status, f.requested_by, f.requested_by_name, f.requested_at, f.closed_by_name, f.close_reason,
    a.starts_at, a.practitioner_id as appointment_practitioner, a.status as appointment_status
  from appointments.follow_ups f left join appointments.appointments a on a.id = f.appointment_id`;

const toFollowUp = (r: Row, today: string): FollowUp => ({
  id: r.id,
  patientId: r.patient_id,
  departmentCode: r.department_code,
  practitionerId: r.practitioner_id,
  earliest: r.earliest,
  latest: r.latest,
  note: r.note,
  status: r.status,
  requestedBy: r.requested_by,
  requestedByName: r.requested_by_name,
  requestedAt: r.requested_at.toISOString(),
  closedByName: r.closed_by_name,
  closeReason: r.close_reason,
  overdue: r.status === "open" && r.latest < today,
  appointment:
    r.starts_at && r.appointment_practitioner && r.appointment_status
      ? {
          startsAt: r.starts_at.toISOString(),
          practitionerId: r.appointment_practitioner,
          status: r.appointment_status,
        }
      : null,
});

async function readOne(tx: Tx, id: string): Promise<FollowUp> {
  const res = await tx.query<Row>(`${SELECT} where f.id = $1`, [id]);
  return toFollowUp(res.rows[0] as Row, localDate(new Date()));
}

/** Verrouille une demande encore à planifier : deux agents ne la traitent pas en même temps. */
async function lockOpen(tx: Tx, id: string) {
  const res = await tx.query<{
    patient_id: string;
    department_code: string;
    note: string | null;
    status: FollowUp["status"];
  }>(
    "select patient_id, department_code, note, status from appointments.follow_ups where id = $1 for update",
    [id],
  );
  const row = res.rows[0];
  if (!row) throw notFound("Demande de rendez-vous");
  if (row.status !== "open")
    throw new DomainError("follow_up_closed", "Cette demande a déjà été traitée.", 409);
  return row;
}

export async function requestFollowUp(
  db: Db,
  ctx: RequestContext,
  input: {
    patientId: string;
    departmentCode: string;
    practitionerId?: string | undefined;
    earliest: string;
    latest: string;
    note?: string | undefined;
  },
): Promise<FollowUp> {
  return withTransaction(db, async (tx) => {
    if (input.latest < input.earliest)
      throw new DomainError("bad_dates", "La dernière date précède la première.", 400);
    if (input.latest < localDate(new Date()))
      throw new DomainError("past_dates", "La dernière date est déjà passée.", 400);
    const patient = await requireActivePatient(tx, input.patientId);
    await requireDepartment(tx, input.departmentCode);
    if (input.practitionerId) {
      const p = await requirePractitioner(tx, input.practitionerId);
      if (p.departmentCode !== input.departmentCode)
        throw new DomainError(
          "wrong_department",
          "Ce praticien ne consulte pas dans ce service.",
          400,
        );
    }
    await tx.query("select pg_advisory_xact_lock(hashtextextended('follow-up:' || $1, 0))", [
      patient.id,
    ]);
    const twin = await tx.query(
      `select 1 from appointments.follow_ups
        where patient_id = any($1::uuid[]) and department_code = $2 and requested_by = $3 and status = 'open' limit 1`,
      [await relatedPatientIds(tx, patient.id), input.departmentCode, ctx.user.id],
    );
    if (twin.rowCount)
      throw new DomainError(
        "follow_up_exists",
        "Vous avez déjà demandé un rendez-vous dans ce service pour ce patient : il est à planifier.",
        409,
      );
    const res = await tx.query<{ id: string }>(
      `insert into appointments.follow_ups
         (patient_id, department_code, practitioner_id, earliest, latest, note, requested_by, requested_by_name)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [
        patient.id,
        input.departmentCode,
        input.practitionerId ?? null,
        input.earliest,
        input.latest,
        input.note || null,
        ctx.user.id,
        ctx.user.name,
      ],
    );
    const { id } = res.rows[0] as { id: string };
    await writeAudit(tx, ctx, {
      action: "follow-up.request",
      entityType: "follow_up",
      entityId: id,
      patientId: patient.id,
      detail: {
        departmentCode: input.departmentCode,
        earliest: input.earliest,
        latest: input.latest,
      },
    });
    return readOne(tx, id);
  });
}

/** À planifier, la date limite la plus proche d'abord ; avec `patientId` ou `requestedBy`, aussi celles déjà traitées. */
export async function listFollowUps(
  db: Db,
  filter: {
    department?: string | undefined;
    patientId?: string | undefined;
    requestedBy?: string | undefined;
  },
) {
  const all = Boolean(filter.patientId ?? filter.requestedBy);
  const res = await db.query<Row>(
    `${SELECT}
      where ($1::text is null or f.department_code = $1)
        and ($2::uuid[] is null or f.patient_id = any($2))
        and ($3::text is null or f.requested_by = $3)
        and (f.status = 'open' or ($4 and f.requested_at > now() - interval '180 days'))
      order by (f.status = 'open') desc, case when f.status = 'open' then f.latest end, f.requested_at desc
      limit 300`,
    [
      filter.department ?? null,
      filter.patientId ? await relatedPatientIds(db, filter.patientId) : null,
      filter.requestedBy ?? null,
      all,
    ],
  );
  const people = await patientSummaries(
    db,
    res.rows.map((r) => r.patient_id),
  );
  const today = localDate(new Date());
  return res.rows.map((r) => ({
    ...toFollowUp(r, today),
    patient: people.get(r.patient_id) ?? null,
  }));
}

export async function bookFollowUp(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: { practitionerId: string; startsAt: Date },
): Promise<FollowUp> {
  return withTransaction(db, async (tx) => {
    const row = await lockOpen(tx, id);
    const practitioner = await requirePractitioner(tx, input.practitionerId);
    if (practitioner.departmentCode !== row.department_code)
      throw new DomainError(
        "wrong_department",
        "Ce praticien ne consulte pas dans le service demandé.",
        400,
      );
    const appointment = await bookAppointmentIn(tx, ctx, {
      patientId: (await survivingPatient(tx, row.patient_id)).id,
      practitionerId: input.practitionerId,
      startsAt: input.startsAt,
      reason: row.note,
    });
    await tx.query(
      `update appointments.follow_ups set status = 'booked', appointment_id = $2, closed_by_name = $3, closed_at = now()
        where id = $1`,
      [id, appointment.id, ctx.user.name],
    );
    await writeAudit(tx, ctx, {
      action: "follow-up.book",
      entityType: "follow_up",
      entityId: id,
      patientId: row.patient_id,
      detail: { appointmentId: appointment.id },
    });
    return readOne(tx, id);
  });
}

/** Clôture sans rendez-vous (refus du patient, injoignable, demande faite par erreur) : le motif revient au médecin. */
export async function cancelFollowUp(
  db: Db,
  ctx: RequestContext,
  id: string,
  reason: string,
): Promise<FollowUp> {
  return withTransaction(db, async (tx) => {
    const row = await lockOpen(tx, id);
    await tx.query(
      `update appointments.follow_ups set status = 'cancelled', close_reason = $2, closed_by_name = $3, closed_at = now()
        where id = $1`,
      [id, reason, ctx.user.name],
    );
    await writeAudit(tx, ctx, {
      action: "follow-up.cancel",
      entityType: "follow_up",
      entityId: id,
      patientId: row.patient_id,
    });
    return readOne(tx, id);
  });
}
