import { localDate } from "../../common/time.ts";
import { appendEvent } from "../../events/outbox.ts";
import type { Consumer } from "../../events/dispatcher.ts";
import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import type { Tx } from "../../db.ts";
import { consultationFinished } from "../clinical/service.ts";
import { patientSummaries, deceasedFamily } from "../identity/interface.ts";
import { enqueueArrival } from "./queue.ts";
import { cancelAllAtDeath } from "./service.ts";

const REMINDER_HOURS_BEFORE = Number(process.env.REMINDER_HOURS_BEFORE ?? 24);

/**
 * L'admission et la clôture sont traitées par deux consommateurs indépendants : après une panne, ou si tout va très vite,
 * la clôture peut passer la première. Ce verrou les met l'un derrière l'autre pour une même admission ; le second voit donc
 * toujours ce que le premier a fait.
 */
const lockEncounter = (tx: Tx, encounterId: string) =>
  tx.query("select pg_advisory_xact_lock(hashtextextended('queue:' || $1, 0))", [encounterId]);

/** Le patient sort de la file et son rendez-vous est honoré. */
async function leaveQueue(
  tx: Tx,
  ctx: RequestContext,
  encounterId: string,
  patientId: string | null,
): Promise<void> {
  const res = await tx.query<{ id: string; appointment_id: string | null }>(
    `update appointments.queue_entries set status = 'done'
      where encounter_id = $1 and status in ('waiting', 'called', 'in_consultation')
      returning id, appointment_id`,
    [encounterId],
  );
  for (const row of res.rows) {
    if (row.appointment_id) {
      await tx.query(
        "update appointments.appointments set status = 'completed' where id = $1 and status in ('booked', 'arrived')",
        [row.appointment_id],
      );
    }
    await writeAudit(tx, ctx, {
      action: "queue.done-by-consultation",
      entityType: "queue_entry",
      entityId: row.id,
      patientId,
    });
  }
}

/** Un patient admis entre dans la file d'attente de son service. */
export const queueOnAdmission: Consumer = {
  name: "appointments.queue-on-admission",
  types: ["EncounterStarted"],
  handle: async (event, tx, ctx) => {
    if (event.type !== "EncounterStarted" || !event.patientId) return;
    const { encounterId } = event.payload;
    await lockEncounter(tx, encounterId);
    const entry = await enqueueArrival(
      tx,
      {
        patientId: event.patientId,
        departmentCode: event.payload.departmentCode,
        encounterId,
      },
      new Date(event.occurredAt),
    );
    if (entry) {
      await writeAudit(tx, ctx, {
        action: "queue.enqueue",
        entityType: "queue_entry",
        entityId: entry.id,
        patientId: event.patientId,
        detail: { ticket: entry.ticket, priority: entry.priority },
      });
      // Consultation déjà close avant que l'admission soit traitée : sans cela, le patient resterait dans la file.
      if (await consultationFinished(tx, encounterId))
        await leaveQueue(tx, ctx, encounterId, event.patientId);
    }
  },
};

/** Programme le rappel d'un rendez-vous (24 h avant par défaut). */
export const scheduleReminder: Consumer = {
  name: "appointments.schedule-reminder",
  types: ["AppointmentBooked"],
  handle: async (event, tx) => {
    if (event.type !== "AppointmentBooked" || !event.patientId) return;
    const starts = new Date(event.payload.startsAt);
    const due = new Date(
      Math.max(starts.getTime() - REMINDER_HOURS_BEFORE * 3_600_000, Date.now()),
    );
    await tx.query(
      `insert into appointments.reminders (appointment_id, patient_id, kind, due_at)
       values ($1, $2, 'reminder', $3) on conflict (appointment_id, kind) do nothing`,
      [event.payload.appointmentId, event.patientId, due],
    );
  },
};

/** Un créneau libéré est proposé au premier patient de la liste d'attente qui peut le prendre. */
export const offerFreedSlot: Consumer = {
  name: "appointments.offer-freed-slot",
  types: ["AppointmentCancelled"],
  handle: async (event, tx, ctx) => {
    if (event.type !== "AppointmentCancelled") return;
    const { practitionerId, departmentCode, startsAt } = event.payload;
    const slot = new Date(startsAt);
    if (slot.getTime() <= Date.now()) return;
    const taken = await tx.query(
      "select 1 from appointments.appointments where practitioner_id = $1 and starts_at = $2 and status in ('booked', 'arrived')",
      [practitionerId, slot],
    );
    if (taken.rowCount) return;
    const day = localDate(slot);
    const next = await tx.query<{ id: string; patient_id: string }>(
      `select id, patient_id from appointments.waitlist
        where (status = 'waiting' or (status = 'offered' and offered_slot <= now())) and department_code = $1 and (practitioner_id is null or practitioner_id = $2)
          and $3::date between earliest and latest
        order by created_at limit 20 for update skip locked`,
      [departmentCode, practitionerId, day],
    );
    // Un patient décédé dont l'attente n'est pas encore annulée ne reçoit pas de proposition.
    const people = await patientSummaries(
      tx,
      next.rows.map((r) => r.patient_id),
    );
    const entry = next.rows.find((r) => !people.get(r.patient_id)?.deceasedAt);
    if (!entry) return;
    await tx.query(
      `update appointments.waitlist set status = 'offered', offered_practitioner_id = $2, offered_slot = $3, offered_at = now()
        where id = $1`,
      [entry.id, practitionerId, slot],
    );
    await tx.query(
      "insert into appointments.reminders (appointment_id, patient_id, kind, due_at) values (null, $1, 'waitlist_offer', now())",
      [entry.patient_id],
    );
    await writeAudit(tx, ctx, {
      action: "waitlist.offer",
      entityType: "waitlist",
      entityId: entry.id,
      patientId: entry.patient_id,
      detail: { practitionerId, startsAt },
    });
    await appendEvent(tx, ctx, {
      type: "WaitlistSlotOffered",
      patientId: entry.patient_id,
      payload: { waitlistEntryId: entry.id, practitionerId, startsAt },
    });
  },
};

/** Consultation clôturée : le patient sort de la file d'attente et son rendez-vous est honoré. */
export const closeQueueOnConsultation: Consumer = {
  name: "appointments.close-queue-on-consultation",
  types: ["ConsultationClosed"],
  handle: async (event, tx, ctx) => {
    if (event.type !== "ConsultationClosed") return;
    await lockEncounter(tx, event.payload.encounterId);
    await leaveQueue(tx, ctx, event.payload.encounterId, event.patientId);
  },
};

/** Patient décédé : rendez-vous à venir, attente et rappels annulés. Aucun message n'est envoyé à la famille. */
export const cancelOnDeath: Consumer = {
  name: "appointments.cancel-on-death",
  types: ["PatientDied"],
  handle: async (event, tx, ctx) => {
    if (event.type === "PatientDied" && event.patientId)
      await cancelAllAtDeath(tx, ctx, await deceasedFamily(tx, event.patientId));
  },
};

export const appointmentConsumers: Consumer[] = [
  queueOnAdmission,
  scheduleReminder,
  offerFreedSlot,
  closeQueueOnConsultation,
  cancelOnDeath,
];
