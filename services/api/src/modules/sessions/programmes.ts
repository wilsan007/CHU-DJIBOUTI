import type { RequestContext } from "../../audit/audit.ts";
import { nextNumber } from "../../common/numbering.ts";
import { addDays, daysBetween, isoWeekday, localDate, localToUtc } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { latestOpenEncounter } from "../billing/service.ts";
import { requireAct } from "../catalog/service.ts";
import {
  relatedPatientIds,
  requireActivePatient,
  survivingPatient,
} from "../identity/interface.ts";
import { placeOrderIn } from "../orders/service.ts";
import type { PlanInput, ProgrammeInput, ProgrammeUpdate } from "./schemas.ts";
import {
  audit,
  describeProgrammes,
  describeSessions,
  lockProgramme,
  logOf,
  note,
  oneAtATime,
  PROGRAMME,
  requireActive,
  SESSION,
  slotConflict,
  STATION,
  unitsLeft,
  usableStation,
  type ProgrammeRow,
  type SessionRow,
  type StationRow,
} from "./shared.ts";

/**
 * Programmes de séances : le médecin décide le rythme, l'équipe place les séances, la caisse encaisse les actes. L'application
 * ne propose ni rythme, ni durée, ni dose : tout vient du médecin.
 */

/** L'acte facturé pour une séance : ni consultation, ni analyse, ni imagerie, ni hospitalisation. */
async function requireSessionAct(tx: Tx, code: string): Promise<void> {
  const act = await requireAct(tx, code);
  if (act.category !== "other")
    throw new DomainError("act_not_session", "Cet acte ne correspond pas à une séance.", 400);
}

const inText = (p: {
  weekdays: number[];
  everyWeeks: number;
  startTime: string;
  durationMinutes: number;
}): string => `${p.weekdays.join(",")}/${p.everyWeeks} ${p.startTime} ${p.durationMinutes}`;

export async function createProgramme(db: Db, ctx: RequestContext, input: ProgrammeInput) {
  return withTransaction(db, async (tx) => {
    await oneAtATime(tx);
    const patient = await requireActivePatient(tx, input.patientId);
    await requireSessionAct(tx, input.actCode);
    if (input.stationId) await usableStation(tx, input.stationId, input.kind);
    const same = await tx.query<{ number: string }>(
      `select number from sessions.programmes where patient_id = any($1::uuid[]) and kind = $2 and status = 'active'`,
      [await relatedPatientIds(tx, patient.id), input.kind],
    );
    if (same.rows[0])
      throw new DomainError(
        "programme_exists",
        `Ce patient suit déjà un programme de ce type (${same.rows[0].number}) : modifiez-le ou terminez-le d'abord.`,
        409,
        { number: same.rows[0].number },
      );
    const number = await nextNumber(tx, "sessions", "programme", "PS");
    const res = await tx.query<{ id: string }>(
      `insert into sessions.programmes (number, patient_id, kind, act_code, indication, weekdays, every_weeks, start_time,
         duration_minutes, station_id, target_weight, instructions, starts_on, prescribed_by, prescribed_by_name)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) returning id`,
      [
        number,
        patient.id,
        input.kind,
        input.actCode,
        input.indication,
        input.weekdays,
        input.everyWeeks,
        input.startTime,
        input.durationMinutes,
        input.stationId ?? null,
        input.targetWeight ?? null,
        input.instructions ?? null,
        input.startsOn,
        ctx.user.id,
        ctx.user.name,
      ],
    );
    const id = (res.rows[0] as { id: string }).id;
    await note(tx, ctx, "programme", id, "created", inText(input));
    await audit(tx, ctx, "programme.create", id, patient.id, { number, kind: input.kind });
    return programmeIn(tx, id);
  });
}

/** Le changement vaut pour les prochaines séances à placer ; celles déjà placées ne bougent pas toutes seules. */
export async function updateProgramme(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: ProgrammeUpdate,
) {
  return withTransaction(db, async (tx) => {
    await oneAtATime(tx);
    const before = await lockProgramme(tx, id);
    requireActive(before);
    if (before.kind !== "dialysis" && input.targetWeight)
      throw new DomainError("target_weight", "Le poids visé ne concerne que la dialyse.", 400);
    if (input.actCode !== before.act_code) await requireSessionAct(tx, input.actCode);
    if (input.stationId && input.stationId !== before.station_id)
      await usableStation(tx, input.stationId, before.kind);
    await tx.query(
      `update sessions.programmes set act_code = $2, indication = $3, weekdays = $4, every_weeks = $5, start_time = $6,
         duration_minutes = $7, station_id = $8, target_weight = $9, instructions = $10 where id = $1`,
      [
        id,
        input.actCode,
        input.indication,
        input.weekdays,
        input.everyWeeks,
        input.startTime,
        input.durationMinutes,
        input.stationId ?? null,
        input.targetWeight ?? null,
        input.instructions ?? null,
      ],
    );
    // Une séance pas encore commencée se facture avec l'acte du programme.
    await tx.query(
      "update sessions.sessions set act_code = $2 where programme_id = $1 and status = 'planned'",
      [id, input.actCode],
    );
    const old = inText({
      weekdays: before.weekdays,
      everyWeeks: before.every_weeks,
      startTime: before.start_time,
      durationMinutes: before.duration_minutes,
    });
    const changes = [
      ...(old !== inText(input) ? [`${old} → ${inText(input)}`] : []),
      ...(before.act_code !== input.actCode ? [`${before.act_code} → ${input.actCode}`] : []),
      ...(Number(before.target_weight ?? 0) !== (input.targetWeight ?? 0)
        ? [`${before.target_weight ?? "—"} → ${input.targetWeight ?? "—"} kg`]
        : []),
      ...(before.indication !== input.indication ? [before.indication] : []),
      ...((before.instructions ?? null) !== (input.instructions ?? null) && before.instructions
        ? [before.instructions]
        : []),
    ];
    await note(tx, ctx, "programme", id, "updated", [input.reason, ...changes].join(" · "));
    await audit(tx, ctx, "programme.update", id, before.patient_id, { reason: input.reason });
    return programmeIn(tx, id);
  });
}

/** Annule les séances placées et pas commencées ; celles d'hier non renseignées comprises. */
async function cancelPlannedIn(
  tx: Tx,
  ctx: RequestContext,
  programmeId: string,
  reason: string,
): Promise<number> {
  const res = await tx.query<{ id: string }>(
    `update sessions.sessions set status = 'cancelled', close_reason = $2
      where programme_id = $1 and status = 'planned' returning id`,
    [programmeId, reason],
  );
  for (const s of res.rows) await note(tx, ctx, "session", s.id, "cancelled", reason);
  return res.rows.length;
}

export async function clearProgramme(db: Db, ctx: RequestContext, id: string, reason: string) {
  return withTransaction(db, async (tx) => {
    await oneAtATime(tx);
    const p = await lockProgramme(tx, id);
    requireActive(p);
    const cancelled = await cancelPlannedIn(tx, ctx, id, reason);
    if (cancelled === 0)
      throw new DomainError("nothing_planned", "Aucune séance à venir n'est placée.", 409);
    await note(tx, ctx, "programme", id, "cleared", `${cancelled} · ${reason}`);
    await audit(tx, ctx, "programme.clear", id, p.patient_id, { cancelled });
    return { cancelled };
  });
}

export async function endProgramme(db: Db, ctx: RequestContext, id: string, reason: string) {
  return withTransaction(db, async (tx) => {
    await oneAtATime(tx);
    const p = await lockProgramme(tx, id);
    requireActive(p);
    const running = await tx.query<{ number: string }>(
      "select number from sessions.sessions where programme_id = $1 and status = 'in_progress'",
      [id],
    );
    if (running.rows[0])
      throw new DomainError(
        "session_running",
        `La séance ${running.rows[0].number} est en cours : terminez-la d'abord.`,
        409,
      );
    const cancelled = await cancelPlannedIn(tx, ctx, id, reason);
    await tx.query(
      "update sessions.programmes set status = 'ended', ended_at = now(), end_reason = $2 where id = $1",
      [id, reason],
    );
    await note(tx, ctx, "programme", id, "ended", reason);
    await audit(tx, ctx, "programme.end", id, p.patient_id, { cancelled });
    return programmeIn(tx, id);
  });
}

/** Le patient est décédé : programmes arrêtés, séances à venir annulées. Une séance en cours se termine par l'infirmier. */
export async function stopAtDeath(tx: Tx, ctx: RequestContext, patientIds: readonly string[]) {
  const reason = "Décès du patient";
  await oneAtATime(tx);
  const res = await tx.query<{ id: string; patient_id: string }>(
    `select id, patient_id from sessions.programmes where patient_id = any($1::uuid[]) and status = 'active' for update`,
    [patientIds],
  );
  for (const p of res.rows) {
    const cancelled = await cancelPlannedIn(tx, ctx, p.id, reason);
    await tx.query(
      "update sessions.programmes set status = 'ended', ended_at = now(), end_reason = $2 where id = $1",
      [p.id, reason],
    );
    await note(tx, ctx, "programme", p.id, "ended", reason);
    await audit(tx, ctx, "programme.end", p.id, p.patient_id, { cancelled });
  }
}

/** Jours du programme entre deux dates : ses jours de la semaine, une semaine sur `every_weeks` depuis la première. */
export function programmeDays(
  p: { weekdays: readonly number[]; every_weeks: number; starts_on: string },
  from: string,
  to: string,
): string[] {
  const monday = (d: string): string => addDays(d, 1 - isoWeekday(d));
  const first = monday(p.starts_on);
  const days: string[] = [];
  for (let d = from < p.starts_on ? p.starts_on : from; d <= to; d = addDays(d, 1)) {
    const week = daysBetween(first, monday(d)) / 7;
    if (p.weekdays.includes(isoWeekday(d)) && week % p.every_weeks === 0) days.push(d);
  }
  return days;
}

/**
 * Place les séances d'une période : sur le poste habituel s'il est libre, sinon sur un autre poste du même type. Un jour
 * impossible est rendu avec sa raison : jamais oublié en silence.
 */
export async function planProgramme(db: Db, ctx: RequestContext, id: string, input: PlanInput) {
  if (daysBetween(input.from, input.to) > 183)
    throw new DomainError("period_too_long", "Placez six mois de séances au plus à la fois.", 400);
  return withTransaction(db, async (tx) => {
    await oneAtATime(tx);
    const p = await lockProgramme(tx, id);
    requireActive(p);
    const patient = await survivingPatient(tx, p.patient_id);
    const family = await relatedPatientIds(tx, patient.id);
    const found = await tx.query<StationRow>(
      `select ${STATION} from sessions.stations where kind = $1 and status = 'in_service'
        order by (id = $2) desc nulls last, lower(name)`,
      [p.kind, p.station_id],
    );
    if (found.rows.length === 0)
      throw new DomainError("no_station", "Aucun poste de ce type n'est en service.", 409);
    const already = await tx.query<{ day: string }>(
      `select to_char(starts_at at time zone 'Africa/Djibouti', 'YYYY-MM-DD') as day from sessions.sessions
        where programme_id = $1 and status <> 'cancelled'
       union select programme_day::text from sessions.sessions
        where programme_id = $1 and status <> 'cancelled' and programme_day is not null`,
      [id],
    );
    const known = new Set(already.rows.map((r) => r.day));
    const planned: string[] = [];
    const skipped: { date: string; reason: "past" | "already" | "patient_busy" | "full" }[] = [];
    for (const date of programmeDays(p, input.from, input.to)) {
      const startsAt = localToUtc(date, p.start_time);
      if (known.has(date)) {
        skipped.push({ date, reason: "already" });
        continue;
      }
      if (startsAt.getTime() < Date.now()) {
        skipped.push({ date, reason: "past" });
        continue;
      }
      const endsAt = new Date(startsAt.getTime() + p.duration_minutes * 60_000);
      let reason: "patient_busy" | "full" = "full";
      let placed = false;
      for (const station of found.rows) {
        const conflict = await slotConflict(tx, {
          stationId: station.id,
          patientIds: family,
          startsAt,
          endsAt,
        });
        if (conflict?.code === "patient_busy") {
          reason = "patient_busy";
          break;
        }
        if (conflict) continue;
        await insertSession(tx, ctx, p, patient.id, station.id, startsAt, endsAt, date);
        placed = true;
        break;
      }
      if (placed) planned.push(date);
      else skipped.push({ date, reason });
    }
    if (planned.length > 0) {
      await note(
        tx,
        ctx,
        "programme",
        id,
        "planned",
        `${planned.length} · ${planned[0]} → ${planned.at(-1)}`,
      );
      await audit(tx, ctx, "programme.plan", id, p.patient_id, { planned: planned.length });
    }
    return { planned, skipped };
  });
}

export async function insertSession(
  tx: Tx,
  ctx: RequestContext,
  p: ProgrammeRow,
  patientId: string,
  stationId: string,
  startsAt: Date,
  endsAt: Date,
  programmeDay: string | null = null,
): Promise<string> {
  const number = await nextNumber(tx, "sessions", "session", "SE");
  const res = await tx.query<{ id: string }>(
    `insert into sessions.sessions (number, programme_id, patient_id, act_code, station_id, starts_at, ends_at, created_by, created_by_name, programme_day)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
    [
      number,
      p.id,
      patientId,
      p.act_code,
      stationId,
      startsAt,
      endsAt,
      ctx.user.id,
      ctx.user.name,
      programmeDay,
    ],
  );
  const id = (res.rows[0] as { id: string }).id;
  await note(tx, ctx, "session", id, "planned");
  return id;
}

/** Demande à la caisse le paiement de plusieurs séances d'un coup, rattachée à l'admission ouverte du patient. */
export async function requestSessions(db: Db, ctx: RequestContext, id: string, quantity: number) {
  return withTransaction(db, async (tx) => {
    const p = await lockProgramme(tx, id);
    requireActive(p);
    const patient = await survivingPatient(tx, p.patient_id);
    const encounterId = await latestOpenEncounter(tx, await relatedPatientIds(tx, patient.id));
    if (!encounterId)
      throw new DomainError(
        "no_open_encounter",
        "Ce patient n'a pas d'admission ouverte : la réception doit d'abord l'admettre.",
        409,
      );
    const order = await placeOrderIn(tx, ctx, {
      patientId: patient.id,
      encounterId,
      note: `Programme ${p.number}`,
      items: [{ actCode: p.act_code, quantity }],
    });
    await note(tx, ctx, "programme", id, "requested", `${quantity} · ${order.number}`);
    await audit(tx, ctx, "programme.request", id, patient.id, { quantity, order: order.number });
    return { orderNumber: order.number, quantity };
  });
}

export async function listProgrammes(db: Db, status: "active" | "ended") {
  const res = await db.query<ProgrammeRow>(
    `select ${PROGRAMME} from sessions.programmes where status = $1
      order by coalesce(ended_at, created_at) desc, number desc limit 500`,
    [status],
  );
  const programmes = await describeProgrammes(db, res.rows);
  const left = await Promise.all(res.rows.map((r) => unitsLeft(db, r.patient_id, r.act_code)));
  return programmes.map((p, i) => ({
    ...p,
    unitsLeft: left[i]?.left ?? 0,
    awaiting: left[i]?.awaiting ?? 0,
  }));
}

async function programmeIn(tx: Tx | Db, id: string) {
  const res = await tx.query<ProgrammeRow>(
    `select ${PROGRAMME} from sessions.programmes where id = $1`,
    [id],
  );
  const row = res.rows[0];
  if (!row) throw notFound("Programme de séances");
  const [programme] = await describeProgrammes(tx, [row]);
  const units = await unitsLeft(tx, row.patient_id, row.act_code);
  const sessions = await tx.query<SessionRow>(
    `select ${SESSION} from sessions.sessions where programme_id = $1 order by starts_at desc limit 200`,
    [id],
  );
  return {
    ...(programme as NonNullable<typeof programme>),
    unitsLeft: units.left,
    awaiting: units.awaiting,
    orders: units.orders.map(({ ticketId: _, ...o }) => o),
    sessions: await describeSessions(tx, sessions.rows),
    log: await logOf(tx, id),
  };
}

export async function getProgramme(db: Db, ctx: RequestContext, id: string) {
  const programme = await programmeIn(db, id);
  await audit(db, ctx, "programme.read", id, programme.patient?.id ?? null);
  return programme;
}

/** Dossier du patient : ses programmes (avec la prochaine séance) et ses dernières séances passées, dossiers fusionnés compris. */
export async function patientSessions(db: Db, ctx: RequestContext, patientId: string) {
  const family = await relatedPatientIds(db, patientId);
  const [programmes, sessions] = await Promise.all([
    db.query<ProgrammeRow>(
      `select ${PROGRAMME} from sessions.programmes where patient_id = any($1::uuid[]) order by created_at desc limit 20`,
      [family],
    ),
    db.query<SessionRow>(
      `select ${SESSION} from sessions.sessions where patient_id = any($1::uuid[]) and status <> 'cancelled' and (status <> 'planned' or starts_at < now())
        order by starts_at desc limit 30`,
      [family],
    ),
  ]);
  if (programmes.rows.length > 0) await audit(db, ctx, "patient.read", patientId, patientId);
  return {
    programmes: await describeProgrammes(db, programmes.rows),
    sessions: await describeSessions(db, sessions.rows),
    today: localDate(new Date()),
  };
}
