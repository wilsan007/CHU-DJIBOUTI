import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { localDate } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { patientSummaries, relatedPatientIds, type PatientSummary } from "../identity/interface.ts";
import { todaysAppointment } from "./service.ts";

export interface QueueEntry {
  id: string;
  patientId: string;
  encounterId: string | null;
  departmentCode: string;
  ticket: string;
  priority: 0 | 1 | 2;
  status: "waiting" | "called" | "in_consultation" | "done" | "left";
  arrivedAt: string;
  calledAt: string | null;
  waitingMinutes: number;
  /** Admission payée à la caisse (vrai pour les urgences et les entrées sans admission). */
  settled?: boolean;
  patient?: PatientSummary;
}

interface Row {
  id: string;
  patient_id: string;
  encounter_id: string | null;
  department_code: string;
  ticket: string;
  priority: 0 | 1 | 2;
  status: QueueEntry["status"];
  arrived_at: Date;
  called_at: Date | null;
}

const COLUMNS =
  "id, patient_id, encounter_id, department_code, ticket, priority, status, arrived_at, called_at";

const minute = (d: Date): number => Math.floor(d.getTime() / 60_000);
const toEntry = (r: Row, now: Date): QueueEntry => ({
  id: r.id,
  patientId: r.patient_id,
  encounterId: r.encounter_id,
  departmentCode: r.department_code,
  ticket: r.ticket,
  priority: r.priority,
  status: r.status,
  arrivedAt: r.arrived_at.toISOString(),
  calledAt: r.called_at ? r.called_at.toISOString() : null,
  // Minutes d'horloge : toute la file avance au même instant, donc la liste ne change qu'une fois par minute (voir etag.ts).
  waitingMinutes: Math.max(0, minute(now) - minute(r.arrived_at)),
});

/**
 * Numéro suivant du jour. Après minuit, la numérotation repart à 001 alors que des patients de la veille attendent encore :
 * leurs numéros sont sautés, pour que l'écran d'appel ne montre jamais le même numéro pour deux personnes.
 */
async function nextTicket(
  tx: Tx,
  department: string,
  day: string,
  now: Date,
): Promise<{ number: number; ticket: string }> {
  for (;;) {
    // La ligne du compteur reste verrouillée jusqu'à la fin de la transaction : deux arrivées simultanées se suivent.
    const counter = await tx.query<{ value: number }>(
      `insert into appointments.queue_counters (department_code, queue_date, value) values ($1, $2, 1)
         on conflict (department_code, queue_date) do update set value = appointments.queue_counters.value + 1
       returning value`,
      [department, day],
    );
    const number = (counter.rows[0] as { value: number }).value;
    const ticket = `${department}-${String(number).padStart(3, "0")}`;
    const shown = await tx.query(
      `select 1 from appointments.queue_entries
        where department_code = $1 and ticket = $4 and ${inQueueNow("$2", "$3")}
          and status in ('waiting', 'called', 'in_consultation')`,
      [department, day, now, ticket],
    );
    if (!shown.rowCount) return { number, ticket };
  }
}

/**
 * Entrée en file d'attente à l'arrivée du patient (événement EncounterStarted).
 * Urgences d'abord, puis les patients avec rendez-vous du jour, puis les autres, par ordre d'arrivée.
 */
export async function enqueueArrival(
  tx: Tx,
  input: { patientId: string; departmentCode: string; encounterId: string },
  now: Date = new Date(),
): Promise<QueueEntry | null> {
  const existing = await tx.query(
    "select 1 from appointments.queue_entries where encounter_id = $1",
    [input.encounterId],
  );
  if (existing.rowCount) return null;
  const family = await relatedPatientIds(tx, input.patientId);
  const appointmentId = await todaysAppointment(tx, family, input.departmentCode, now);
  const priority = input.departmentCode === "URG" ? 0 : appointmentId ? 1 : 2;
  const day = localDate(now);
  const { number, ticket } = await nextTicket(tx, input.departmentCode, day, now);
  const res = await tx.query<Row>(
    `insert into appointments.queue_entries
       (patient_id, department_code, queue_date, number, ticket, priority, arrived_at, encounter_id, appointment_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning ${COLUMNS}`,
    [
      input.patientId,
      input.departmentCode,
      day,
      number,
      ticket,
      priority,
      now,
      input.encounterId,
      appointmentId,
    ],
  );
  if (appointmentId) {
    await tx.query("update appointments.appointments set status = 'arrived' where id = $1", [
      appointmentId,
    ]);
  }
  return toEntry(res.rows[0] as Row, now);
}

/**
 * File du jour, plus les patients arrivés la veille depuis moins de 12 heures : aux urgences, ouvertes la nuit, un patient
 * arrivé à 23 h 50 ne doit pas disparaître de la liste à minuit.
 */
const CARRY_OVER_HOURS = 12;
const inQueueNow = (day: string, now: string): string =>
  `(queue_date = ${day}::date or (queue_date = ${day}::date - 1 and arrived_at > ${now}::timestamptz - interval '${CARRY_OVER_HOURS} hours'))`;

export async function listQueue(
  db: Db,
  department: string,
  now: Date = new Date(),
): Promise<QueueEntry[]> {
  // Payé à la caisse ? (les urgences ne sont jamais bloquées par le paiement ; même règle que admissionSettled)
  const res = await db.query<Row & { settled: boolean }>(
    `select ${COLUMNS},
            (department_code = 'URG' or encounter_id is null or exists (
              select 1 from billing.invoices i where i.encounter_id = queue_entries.encounter_id
                 and i.kind = 'invoice' and i.order_id is null and i.status = 'paid')) as settled
       from appointments.queue_entries
      where department_code = $1 and ${inQueueNow("$2", "$3")} and status in ('waiting', 'called', 'in_consultation')
      order by (status = 'waiting') desc, priority, arrived_at, number`,
    [department, localDate(now), now],
  );
  const entries = res.rows.map((r) => ({ ...toEntry(r, now), settled: r.settled }) as QueueEntry);
  const people = await patientSummaries(
    db,
    entries.map((e) => e.patientId),
  );
  for (const e of entries) {
    const p = people.get(e.patientId);
    if (p) e.patient = p;
  }
  return entries;
}

/** Écran d'appel : seulement des numéros de ticket, jamais de noms. */
export async function displayBoard(db: Db, department: string, now: Date = new Date()) {
  const res = await db.query<{ ticket: string; status: string }>(
    `select ticket, status from appointments.queue_entries
      where department_code = $1 and ${inQueueNow("$2", "$3")} and status in ('called', 'in_consultation')
      order by called_at desc nulls last limit 10`,
    [department, localDate(now), now],
  );
  const next = await db.query<{ ticket: string }>(
    `select ticket from appointments.queue_entries
      where department_code = $1 and ${inQueueNow("$2", "$3")} and status = 'waiting'
      order by priority, arrived_at limit 5`,
    [department, localDate(now), now],
  );
  return { called: res.rows.map((r) => r.ticket), next: next.rows.map((r) => r.ticket) };
}

const STATUS_LABEL: Record<QueueEntry["status"], string> = {
  waiting: "en attente",
  called: "appelé",
  in_consultation: "en consultation",
  done: "sorti",
  left: "parti",
};

const TRANSITIONS: Record<string, { from: QueueEntry["status"][]; to: QueueEntry["status"] }> = {
  call: { from: ["waiting"], to: "called" },
  start: { from: ["called"], to: "in_consultation" },
  done: { from: ["in_consultation"], to: "done" },
  left: { from: ["waiting", "called"], to: "left" },
};

export async function moveQueueEntry(
  db: Db,
  ctx: RequestContext,
  id: string,
  action: "call" | "start" | "done" | "left",
  now: Date = new Date(),
): Promise<QueueEntry> {
  const rule = TRANSITIONS[action] as { from: QueueEntry["status"][]; to: QueueEntry["status"] };
  return withTransaction(db, async (tx) => {
    const found = await tx.query<Row>(
      `select ${COLUMNS} from appointments.queue_entries where id = $1 for update`,
      [id],
    );
    const row = found.rows[0];
    if (!row) throw notFound("Entrée de la file");
    if (!rule.from.includes(row.status)) {
      throw new DomainError(
        "invalid_transition",
        `Action impossible : le patient est « ${STATUS_LABEL[row.status]} ».`,
        409,
      );
    }
    const res = await tx.query<Row>(
      `update appointments.queue_entries
          set status = $2, called_at = case when $3 then $4::timestamptz else called_at end,
              called_by = case when $3 then $5 else called_by end
        where id = $1 returning ${COLUMNS}`,
      [id, rule.to, action === "call", now, ctx.user.id],
    );
    const entry = toEntry(res.rows[0] as Row, now);
    await writeAudit(tx, ctx, {
      action: `queue.${action}`,
      entityType: "queue_entry",
      entityId: id,
      patientId: entry.patientId,
      detail: { ticket: entry.ticket },
    });
    return entry;
  });
}

/* ------------------------------------------------------------------ interface pour les urgences */

/** Numéro d'ordre et état dans la file de ces passages. */
export async function queueStates(
  db: Db,
  encounterIds: readonly string[],
): Promise<Map<string, { ticket: string; status: QueueEntry["status"] }>> {
  const res = await db.query<{
    encounter_id: string;
    ticket: string;
    status: QueueEntry["status"];
  }>(
    "select encounter_id, ticket, status from appointments.queue_entries where encounter_id = any($1::uuid[])",
    [encounterIds],
  );
  return new Map(res.rows.map((r) => [r.encounter_id, { ticket: r.ticket, status: r.status }]));
}

/** Le patient a quitté le service : il sort de la file, où qu'il en soit. */
export async function leaveQueueIn(
  tx: Tx,
  encounterId: string,
  to: "done" | "left",
): Promise<void> {
  await tx.query(
    `update appointments.queue_entries set status = $2
      where encounter_id = $1 and status in ('waiting', 'called', 'in_consultation')`,
    [encounterId, to],
  );
}

/** Interface pour les autres modules : cette personne a-t-elle appelé ce patient depuis moins de 24 heures, sans qu'il soit reparti ? */
export async function hasCalledPatient(
  tx: Tx | Db,
  userId: string,
  patientIds: readonly string[],
): Promise<boolean> {
  const res = await tx.query(
    `select 1 from appointments.queue_entries
      where called_by = $1 and patient_id = any($2::uuid[]) and called_at > now() - interval '24 hours'
        and status in ('called', 'in_consultation') limit 1`,
    [userId, patientIds],
  );
  return res.rows.length > 0;
}
