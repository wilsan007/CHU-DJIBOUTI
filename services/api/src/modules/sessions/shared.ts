import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { formatLocal } from "../../common/time.ts";
import type { Db, Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { getActs } from "../catalog/service.ts";
import { patientSummaries, relatedPatientIds } from "../identity/interface.ts";
import { actUnits } from "../orders/service.ts";
import { isolatedPatients } from "../quality/infections.ts";
import { usedUnits } from "./interface.ts";
import type { Kind } from "./schemas.ts";

/** Lectures et contrôles communs aux postes, aux programmes et aux séances (P5-03). */

export interface StationRow {
  id: string;
  kind: Kind;
  name: string;
  note: string | null;
  status: "in_service" | "out_of_service" | "retired";
  status_reason: string | null;
}
export const STATION = "id, kind, name, note, status, status_reason";
export const toStation = (r: StationRow) => ({
  id: r.id,
  kind: r.kind,
  name: r.name,
  note: r.note,
  status: r.status,
  statusReason: r.status_reason,
});

export interface ProgrammeRow {
  id: string;
  number: string;
  patient_id: string;
  kind: Kind;
  act_code: string;
  indication: string;
  weekdays: number[];
  every_weeks: number;
  start_time: string;
  duration_minutes: number;
  station_id: string | null;
  target_weight: string | null;
  instructions: string | null;
  starts_on: string;
  status: "active" | "ended";
  end_reason: string | null;
  ended_at: Date | null;
  prescribed_by: string;
  prescribed_by_name: string | null;
  created_at: Date;
}
export const PROGRAMME = `id, number, patient_id, kind, act_code, indication, weekdays, every_weeks, start_time, duration_minutes,
  station_id, target_weight, instructions, starts_on::text as starts_on, status, end_reason, ended_at, prescribed_by,
  prescribed_by_name, created_at`;

export type SessionStatus = "planned" | "in_progress" | "done" | "absent" | "cancelled";
export interface SessionRow {
  id: string;
  number: string;
  programme_id: string;
  patient_id: string;
  act_code: string;
  station_id: string;
  starts_at: Date;
  ends_at: Date;
  status: SessionStatus;
  ticket_id: string | null;
  started_at: Date | null;
  started_by: string | null;
  started_by_name: string | null;
  finished_at: Date | null;
  finished_by: string | null;
  finished_by_name: string | null;
  weight_before: string | null;
  weight_after: string | null;
  report: string | null;
  interrupt_reason: string | null;
  close_reason: string | null;
}
export const SESSION = `id, number, programme_id, patient_id, act_code, station_id, starts_at, ends_at, status, ticket_id,
  started_at, started_by, started_by_name, finished_at, finished_by, finished_by_name, weight_before, weight_after, report,
  interrupt_reason, close_reason`;

const num = (v: string | null): number | null => (v === null ? null : Number(v));

/** Agenda et séances se décident un à la fois : deux saisies simultanées s'attendent, la seconde voit la première. */
export const oneAtATime = (tx: Tx) =>
  tx.query("select 1 from sessions.counters where name = 'session' for update");

export async function note(
  tx: Tx,
  ctx: RequestContext,
  entity: "station" | "programme" | "session",
  id: string,
  kind: string,
  text: string | null = null,
): Promise<void> {
  await tx.query(
    `insert into sessions.log (entity, entity_id, kind, note, recorded_by, recorded_by_name) values ($1, $2, $3, $4, $5, $6)`,
    [entity, id, kind, text, ctx.user.id, ctx.user.name],
  );
}
export async function logOf(tx: Tx | Db, id: string) {
  const res = await tx.query<{
    kind: string;
    note: string | null;
    recorded_by: string;
    recorded_by_name: string | null;
    recorded_at: Date;
  }>(
    `select kind, note, recorded_by, recorded_by_name, recorded_at from sessions.log where entity_id = $1 order by id desc limit 200`,
    [id],
  );
  return res.rows.map((r) => ({
    kind: r.kind,
    note: r.note,
    by: r.recorded_by_name ?? r.recorded_by,
    at: r.recorded_at.toISOString(),
  }));
}
export const audit = (
  tx: Tx | Db,
  ctx: RequestContext,
  action: string,
  entityId: string,
  patientId: string | null,
  detail: Record<string, unknown> = {},
) =>
  writeAudit(tx, ctx, {
    action: `sessions.${action}`,
    entityType: action.split(".")[0] as string,
    entityId,
    ...(patientId ? { patientId } : {}),
    detail,
  });

export async function lockStation(tx: Tx, id: string): Promise<StationRow> {
  const res = await tx.query<StationRow>(
    `select ${STATION} from sessions.stations where id = $1 for update`,
    [id],
  );
  if (!res.rows[0]) throw notFound("Poste");
  return res.rows[0];
}
/** Poste utilisable pour ce type de séance. */
export async function usableStation(tx: Tx, id: string, kind: Kind): Promise<StationRow> {
  const station = await lockStation(tx, id);
  if (station.kind !== kind)
    throw new DomainError("station_kind", `${station.name} ne sert pas à ce type de séance.`, 409);
  if (station.status !== "in_service")
    throw new DomainError("station_unavailable", `${station.name} n'est pas en service.`, 409);
  return station;
}
export async function lockProgramme(tx: Tx, id: string): Promise<ProgrammeRow> {
  const res = await tx.query<ProgrammeRow>(
    `select ${PROGRAMME} from sessions.programmes where id = $1 for update`,
    [id],
  );
  if (!res.rows[0]) throw notFound("Programme de séances");
  return res.rows[0];
}
export const requireActive = (p: ProgrammeRow): void => {
  if (p.status !== "active")
    throw new DomainError("programme_ended", "Ce programme est terminé.", 409);
};
export async function lockSession(tx: Tx, id: string): Promise<SessionRow> {
  const res = await tx.query<SessionRow>(
    `select ${SESSION} from sessions.sessions where id = $1 for update`,
    [id],
  );
  if (!res.rows[0]) throw notFound("Séance");
  return res.rows[0];
}

/** Séances payées et encore à faire, demande par demande, et celles qui attendent la caisse. */
export async function unitsLeft(tx: Tx | Db, patientId: string, actCode: string) {
  const family = await relatedPatientIds(tx, patientId);
  const units = await actUnits(tx, family, [actCode]);
  const used = await usedUnits(
    tx,
    units.flatMap((u) => u.ticket?.id ?? []),
  );
  const orders = units.map((u) => {
    const taken = u.ticket ? (used.get(`${u.ticket.id} ${actCode}`) ?? 0) : 0;
    const open = u.ticket !== null && ["sent", "in_progress"].includes(u.ticket.status);
    return {
      orderNumber: u.orderNumber,
      placedAt: u.placedAt,
      emergency: u.emergency,
      quantity: u.quantity,
      used: taken,
      left: open && !u.refunded ? Math.max(0, u.quantity - taken) : 0,
      awaiting: u.orderStatus === "awaiting_payment",
      refunded: u.refunded,
      ticketId: u.ticket?.id ?? null,
    };
  });
  return {
    left: orders.reduce((n, o) => n + o.left, 0),
    awaiting: orders.reduce((n, o) => n + (o.awaiting ? o.quantity : 0), 0),
    orders,
  };
}

/** Le créneau est libre pour le poste ET pour le patient ; sinon, dire par quoi il est pris. */
export async function slotConflict(
  tx: Tx,
  s: { stationId: string; patientIds: readonly string[]; startsAt: Date; endsAt: Date },
  exceptId: string | null = null,
): Promise<{ code: "station_busy" | "patient_busy"; number: string; at: Date } | null> {
  const res = await tx.query<{ number: string; starts_at: Date; same_patient: boolean }>(
    `select number, starts_at, patient_id = any($2::uuid[]) as same_patient from sessions.sessions
      where status in ('planned', 'in_progress') and (station_id = $1 or patient_id = any($2::uuid[]))
        and tstzrange(starts_at, ends_at) && tstzrange($3, $4) and ($5::uuid is null or id <> $5)
      order by 3 desc, starts_at limit 1`,
    [s.stationId, s.patientIds, s.startsAt, s.endsAt, exceptId],
  );
  const r = res.rows[0];
  return r
    ? { code: r.same_patient ? "patient_busy" : "station_busy", number: r.number, at: r.starts_at }
    : null;
}
export async function assertSlotFree(...args: Parameters<typeof slotConflict>): Promise<void> {
  const c = await slotConflict(...args);
  if (!c) return;
  const at = formatLocal(c.at);
  const when = `${at.date.split("-").reverse().join("/")} à ${at.time}`;
  throw new DomainError(
    c.code,
    c.code === "station_busy"
      ? `Ce poste est déjà pris à cette heure : séance ${c.number} du ${when}.`
      : `Ce patient a déjà une séance à cette heure : ${c.number} du ${when}.`,
    409,
    { number: c.number },
  );
}

export async function describeSessions(tx: Tx | Db, rows: readonly SessionRow[]) {
  // L'une après l'autre : dans une transaction, une seule connexion sert à tout.
  const people = await patientSummaries(
    tx,
    rows.map((r) => r.patient_id),
  );
  const stations = await tx.query<StationRow>(
    `select ${STATION} from sessions.stations where id = any($1::uuid[])`,
    [rows.map((r) => r.station_id)],
  );
  const byId = new Map(stations.rows.map((s) => [s.id, s]));
  return rows.map((r) => {
    const station = byId.get(r.station_id) as StationRow;
    return {
      id: r.id,
      number: r.number,
      programmeId: r.programme_id,
      kind: station.kind,
      patient: people.get(r.patient_id) ?? null,
      station: { id: station.id, name: station.name, status: station.status },
      startsAt: r.starts_at.toISOString(),
      endsAt: r.ends_at.toISOString(),
      status: r.status,
      startedAt: r.started_at?.toISOString() ?? null,
      startedBy: r.started_by ? (r.started_by_name ?? r.started_by) : null,
      finishedAt: r.finished_at?.toISOString() ?? null,
      finishedBy: r.finished_by ? (r.finished_by_name ?? r.finished_by) : null,
      weightBefore: num(r.weight_before),
      weightAfter: num(r.weight_after),
      report: r.report,
      interruptReason: r.interrupt_reason,
      closeReason: r.close_reason,
    };
  });
}

export async function describeProgrammes(tx: Tx | Db, rows: readonly ProgrammeRow[]) {
  const people = await patientSummaries(
    tx,
    rows.map((r) => r.patient_id),
  );
  const acts = await getActs(
    tx,
    rows.map((r) => r.act_code),
  );
  const isolated = await isolatedPatients(tx);
  const next = await tx.query<{ programme_id: string; at: Date; n: number }>(
    `select programme_id, min(starts_at) as at, count(*)::int as n from sessions.sessions
      where programme_id = any($1::uuid[]) and status = 'planned' and starts_at > now() - interval '12 hours' group by programme_id`,
    [rows.map((r) => r.id)],
  );
  const upcoming = new Map(next.rows.map((r) => [r.programme_id, r]));
  return rows.map((r) => {
    const patient = people.get(r.patient_id) ?? null;
    const act = acts.get(r.act_code);
    return {
      id: r.id,
      number: r.number,
      patient,
      kind: r.kind,
      act: { code: r.act_code, labelFr: act?.labelFr ?? r.act_code, labelAr: act?.labelAr ?? null },
      indication: r.indication,
      weekdays: r.weekdays,
      everyWeeks: r.every_weeks,
      startTime: r.start_time,
      durationMinutes: r.duration_minutes,
      stationId: r.station_id,
      targetWeight: num(r.target_weight),
      instructions: r.instructions,
      startsOn: r.starts_on,
      status: r.status,
      endReason: r.end_reason,
      endedAt: r.ended_at?.toISOString() ?? null,
      prescribedBy: r.prescribed_by_name ?? r.prescribed_by,
      createdAt: r.created_at.toISOString(),
      isolation: (patient && isolated.get(patient.id)) ?? [],
      nextAt: upcoming.get(r.id)?.at.toISOString() ?? null,
      upcoming: upcoming.get(r.id)?.n ?? 0,
    };
  });
}
