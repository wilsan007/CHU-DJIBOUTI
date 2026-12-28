import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { isoWeekday, localDate, localToUtc, minutesOfDay } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { requireDepartment } from "../catalog/service.ts";
import { onApprovedLeave } from "../staff/service.ts";
import { clashes } from "../staff/engagements.ts";

export interface Practitioner {
  id: string;
  displayName: string;
  departmentCode: string;
  active: boolean;
}

export interface AvailabilityRule {
  weekday: number;
  start: string;
  end: string;
  slotMinutes: number;
}

export interface Slot {
  startsAt: string;
  endsAt: string;
  status: "free" | "booked" | "absent" | "busy";
}

/** Le rendez-vous en cours de report ne se gêne pas lui-même. */
const ownRef = (id?: string) => (id ? { type: "appointment", id } : null);

const hhmm = (t: string) => t.slice(0, 5);

export async function requirePractitioner(tx: Tx | Db, id: string): Promise<Practitioner> {
  const res = await tx.query<{
    id: string;
    display_name: string;
    department_code: string;
    active: boolean;
  }>(
    "select id, display_name, department_code, active from appointments.practitioners where id = $1",
    [id],
  );
  const r = res.rows[0];
  if (!r) throw notFound("Praticien");
  if (!r.active)
    throw new DomainError("practitioner_inactive", "Ce praticien n'a plus d'agenda.", 409);
  return {
    id: r.id,
    displayName: r.display_name,
    departmentCode: r.department_code,
    active: r.active,
  };
}

export async function listPractitioners(db: Db, department?: string): Promise<Practitioner[]> {
  const res = await db.query<{
    id: string;
    display_name: string;
    department_code: string;
    active: boolean;
  }>(
    `select id, display_name, department_code, active from appointments.practitioners
      where ($1::text is null or department_code = $1) order by display_name`,
    [department ?? null],
  );
  return res.rows.map((r) => ({
    id: r.id,
    displayName: r.display_name,
    departmentCode: r.department_code,
    active: r.active,
  }));
}

export async function savePractitioner(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: { displayName: string; departmentCode: string; active?: boolean | undefined },
): Promise<Practitioner> {
  return withTransaction(db, async (tx) => {
    await requireDepartment(tx, input.departmentCode);
    await tx.query(
      `insert into appointments.practitioners (id, display_name, department_code, active)
       values ($1, $2, $3, $4)
       on conflict (id) do update set display_name = excluded.display_name,
         department_code = excluded.department_code, active = excluded.active`,
      [id, input.displayName, input.departmentCode, input.active ?? true],
    );
    await writeAudit(tx, ctx, {
      action: "schedule.practitioner",
      entityType: "practitioner",
      entityId: id,
      detail: input,
    });
    return {
      id,
      displayName: input.displayName,
      departmentCode: input.departmentCode,
      active: input.active ?? true,
    };
  });
}

/** Remplace les horaires hebdomadaires d'un praticien. Deux plages du même jour ne se chevauchent pas. */
export async function setAvailability(
  db: Db,
  ctx: RequestContext,
  practitionerId: string,
  rules: AvailabilityRule[],
): Promise<AvailabilityRule[]> {
  for (const r of rules) {
    if (minutesOfDay(r.end) <= minutesOfDay(r.start)) {
      throw new DomainError("invalid_rule", "L'heure de fin doit suivre l'heure de début.", 400);
    }
  }
  for (const a of rules) {
    for (const b of rules) {
      if (
        a !== b &&
        a.weekday === b.weekday &&
        minutesOfDay(a.start) < minutesOfDay(b.end) &&
        minutesOfDay(b.start) < minutesOfDay(a.end)
      ) {
        throw new DomainError("overlapping_rules", "Deux plages du même jour se chevauchent.", 400);
      }
    }
  }
  return withTransaction(db, async (tx) => {
    await requirePractitioner(tx, practitionerId);
    await tx.query("delete from appointments.availability where practitioner_id = $1", [
      practitionerId,
    ]);
    for (const r of rules) {
      await tx.query(
        `insert into appointments.availability (practitioner_id, weekday, start_time, end_time, slot_minutes)
         values ($1, $2, $3, $4, $5)`,
        [practitionerId, r.weekday, r.start, r.end, r.slotMinutes],
      );
    }
    await writeAudit(tx, ctx, {
      action: "schedule.availability",
      entityType: "practitioner",
      entityId: practitionerId,
      detail: { rules },
    });
    return rules;
  });
}

export async function addAbsence(
  db: Db,
  ctx: RequestContext,
  practitionerId: string,
  input: { from: string; to: string; reason?: string | undefined },
): Promise<void> {
  if (input.to < input.from)
    throw new DomainError("bad_dates", "La fin de l'absence précède son début.", 400);
  await withTransaction(db, async (tx) => {
    await requirePractitioner(tx, practitionerId);
    await tx.query(
      "insert into appointments.absences (practitioner_id, from_date, to_date, reason) values ($1, $2, $3, $4)",
      [practitionerId, input.from, input.to, input.reason ?? null],
    );
    await writeAudit(tx, ctx, {
      action: "schedule.absence",
      entityType: "practitioner",
      entityId: practitionerId,
      detail: input,
    });
  });
}

/** Semaine type et absences à venir d'un praticien. */
export async function getAvailability(db: Db, practitionerId: string, today: string) {
  const rules = await db.query<{
    weekday: number;
    start_time: string;
    end_time: string;
    slot_minutes: number;
  }>(
    `select weekday, start_time::text, end_time::text, slot_minutes from appointments.availability
      where practitioner_id = $1 order by weekday, start_time`,
    [practitionerId],
  );
  const absences = await db.query<{
    id: string;
    from_date: string;
    to_date: string;
    reason: string | null;
  }>(
    `select id, from_date::text, to_date::text, reason from appointments.absences
      where practitioner_id = $1 and to_date >= $2::date order by from_date`,
    [practitionerId, today],
  );
  return {
    rules: rules.rows.map((r): AvailabilityRule => ({
      weekday: r.weekday,
      start: hhmm(r.start_time),
      end: hhmm(r.end_time),
      slotMinutes: r.slot_minutes,
    })),
    absences: absences.rows.map((a) => ({
      id: Number(a.id),
      from: a.from_date,
      to: a.to_date,
      reason: a.reason,
    })),
  };
}

/** Absence saisie par erreur : les créneaux redeviennent libres. */
export async function removeAbsence(
  db: Db,
  ctx: RequestContext,
  practitionerId: string,
  absenceId: number,
): Promise<void> {
  await withTransaction(db, async (tx) => {
    const res = await tx.query<{ from_date: string; to_date: string }>(
      `delete from appointments.absences where id = $1 and practitioner_id = $2
       returning from_date::text, to_date::text`,
      [absenceId, practitionerId],
    );
    const row = res.rows[0];
    if (!row) throw notFound("Absence");
    await writeAudit(tx, ctx, {
      action: "schedule.absence-remove",
      entityType: "practitioner",
      entityId: practitionerId,
      detail: { from: row.from_date, to: row.to_date },
    });
  });
}

/**
 * Créneaux d'un jour local : libres, pris ou en absence. `ignoreAppointment` : rendez-vous en cours de report, dont la place
 * se libère dans la même transaction.
 */
export async function slotsFor(
  tx: Tx | Db,
  practitionerId: string,
  date: string,
  ignoreAppointment?: string,
): Promise<Slot[]> {
  const rules = await tx.query<{ start_time: string; end_time: string; slot_minutes: number }>(
    `select start_time::text, end_time::text, slot_minutes from appointments.availability
      where practitioner_id = $1 and weekday = $2 order by start_time`,
    [practitionerId, isoWeekday(date)],
  );
  const absent = await tx.query(
    "select 1 from appointments.absences where practitioner_id = $1 and $2::date between from_date and to_date",
    [practitionerId, date],
  );
  // Congé approuvé par les ressources humaines : même effet qu'une absence saisie dans l'agenda.
  const away = Boolean(absent.rowCount) || (await onApprovedLeave(tx, practitionerId, date));
  const slots: Slot[] = [];
  for (const r of rules.rows) {
    const startMin = minutesOfDay(hhmm(r.start_time));
    const endMin = minutesOfDay(hhmm(r.end_time));
    for (let m = startMin; m + r.slot_minutes <= endMin; m += r.slot_minutes) {
      const hh = String(Math.floor(m / 60)).padStart(2, "0");
      const mm = String(m % 60).padStart(2, "0");
      const start = localToUtc(date, `${hh}:${mm}`);
      const end = new Date(start.getTime() + r.slot_minutes * 60_000);
      slots.push({
        startsAt: start.toISOString(),
        endsAt: end.toISOString(),
        status: away ? "absent" : "free",
      });
    }
  }
  // Tournée, intervention, garde, congé : la personne est prise ailleurs, le créneau n'est pas proposé. Lu AVANT les
  // rendez-vous : une réservation simultanée se présente alors toujours comme « créneau pris ».
  const free = slots.filter((s) => s.status === "free");
  const busy = await clashes(
    tx,
    practitionerId,
    "appointment",
    null,
    free,
    ownRef(ignoreAppointment),
  );
  const booked = await tx.query<{ starts_at: Date; ends_at: Date }>(
    `select starts_at, ends_at from appointments.appointments
      where practitioner_id = $1 and status in ('booked', 'arrived')
        and starts_at >= $2 and starts_at < $3 and ($4::uuid is null or id <> $4)`,
    [
      practitionerId,
      localToUtc(date, "00:00"),
      new Date(localToUtc(date, "00:00").getTime() + 86_400_000),
      ignoreAppointment ?? null,
    ],
  );
  // Chevauchement et non égalité : après un changement de durée des créneaux, un rendez-vous déjà pris de 9 h 00 à 9 h 30
  // occupe aussi le nouveau créneau de 9 h 15.
  const taken = (start: Date, end: Date) =>
    booked.rows.some((b) => b.starts_at < end && b.ends_at > start);
  free.forEach((s, i) => {
    if (taken(new Date(s.startsAt), new Date(s.endsAt))) s.status = "booked";
    else if (busy[i]) s.status = "busy";
  });
  return slots;
}

/** Le créneau demandé existe-t-il dans l'agenda, hors absence et dans le futur ? */
export async function assertBookableSlot(
  tx: Tx | Db,
  practitionerId: string,
  startsAt: Date,
  now: Date = new Date(),
  ignoreAppointment?: string,
): Promise<{ endsAt: Date }> {
  if (startsAt.getTime() <= now.getTime()) {
    throw new DomainError("slot_in_past", "Ce créneau est passé.", 400);
  }
  const slots = await slotsFor(tx, practitionerId, localDate(startsAt), ignoreAppointment);
  const slot = slots.find((s) => new Date(s.startsAt).getTime() === startsAt.getTime());
  if (!slot)
    throw new DomainError(
      "not_a_slot",
      "Ce n'est pas un créneau de l'agenda de ce praticien.",
      400,
    );
  if (slot.status === "absent")
    throw new DomainError("practitioner_absent", "Le praticien est absent ce jour-là.", 409);
  if (slot.status === "busy") {
    const [why] = await clashes(
      tx,
      practitionerId,
      "appointment",
      null,
      [slot],
      ownRef(ignoreAppointment),
    );
    throw new DomainError(why?.code ?? "staff_busy", why?.message ?? "Praticien déjà pris.", 409);
  }
  if (slot.status === "booked")
    throw new DomainError(
      "slot_taken",
      "Ce créneau vient d'être pris. Choisissez-en un autre.",
      409,
    );
  return { endsAt: new Date(slot.endsAt) };
}

/** Interface pour les autres modules : service de l'agenda actif de cette personne, sinon `null`. */
export async function practitionerDepartment(tx: Tx | Db, userId: string): Promise<string | null> {
  const res = await tx.query<{ department_code: string }>(
    "select department_code from appointments.practitioners where id = $1 and active",
    [userId],
  );
  return res.rows[0]?.department_code ?? null;
}
