import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { toCsv } from "../../common/csv.ts";
import { formatLocal, localDays } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { patientSummaries, requireActivePatient } from "../identity/interface.ts";
import { availability } from "../staff/service.ts";
import {
  ACTIVE,
  addEvent,
  audit,
  closedMission,
  createMissionIn,
  describe,
  lockMission,
  missionValues,
  type MissionRow,
  type MissionStatus,
} from "./interface.ts";
import type {
  CrewInput,
  DispatchInput,
  MissionInput,
  ProgressInput,
  ReassignInput,
  VehicleInput,
} from "./schemas.ts";

/**
 * Ambulances (P5-07) : véhicules, appels, départs et arrivées. Un véhicule et un agent n'ont qu'une mission à la fois ; les
 * étapes se suivent dans l'ordre, à l'heure où elles ont eu lieu.
 */

type VehicleStatus = "in_service" | "out_of_service" | "retired";
interface VehicleRow {
  id: string;
  name: string;
  plate: string;
  equipment: string | null;
  status: VehicleStatus;
}
const VEHICLE = "id, name, plate, equipment, status";

const auditVehicle = (
  tx: Tx,
  ctx: RequestContext,
  action: string,
  id: string,
  detail: Record<string, unknown>,
) =>
  writeAudit(tx, ctx, {
    action: `ambulance.vehicle.${action}`,
    entityType: "vehicle",
    entityId: id,
    detail,
  });

/** Départs et véhicules se décident un à la fois : deux envois simultanés s'attendent, le second voit le premier. */
const oneAtATime = (tx: Tx) =>
  tx.query("select 1 from ambulance.counters where name = 'mission' for update");

/* ------------------------------------------------------------------ véhicules */

async function lockVehicle(tx: Tx, id: string): Promise<VehicleRow> {
  const res = await tx.query<VehicleRow>(
    `select ${VEHICLE} from ambulance.vehicles where id = $1 for update`,
    [id],
  );
  if (!res.rows[0]) throw notFound("Véhicule");
  return res.rows[0];
}

async function assertVehicleFree(tx: Tx, v: VehicleInput, exceptId: string | null): Promise<void> {
  const res = await tx.query<{ same_plate: boolean; name: string }>(
    `select upper(regexp_replace(plate, '[^[:alnum:]]', '', 'g')) = upper(regexp_replace($1, '[^[:alnum:]]', '', 'g')) as same_plate, name
       from ambulance.vehicles
      where ($3::uuid is null or id <> $3)
        and (upper(regexp_replace(plate, '[^[:alnum:]]', '', 'g')) = upper(regexp_replace($1, '[^[:alnum:]]', '', 'g'))
             or (lower(name) = lower($2) and status <> 'retired'))
      order by 1 desc limit 1`,
    [v.plate, v.name, exceptId],
  );
  const found = res.rows[0];
  if (!found) return;
  throw found.same_plate
    ? new DomainError("plate_exists", `Cette immatriculation est celle de ${found.name}.`, 409, {
        name: found.name,
      })
    : new DomainError("name_exists", "Un autre véhicule porte déjà ce nom.", 409);
}

export async function createVehicle(db: Db, ctx: RequestContext, input: VehicleInput) {
  return withTransaction(db, async (tx) => {
    await oneAtATime(tx);
    await assertVehicleFree(tx, input, null);
    const res = await tx.query<VehicleRow>(
      `insert into ambulance.vehicles (name, plate, equipment, created_by, created_by_name)
       values ($1, $2, $3, $4, $5) returning ${VEHICLE}`,
      [input.name, input.plate, input.equipment ?? null, ctx.user.id, ctx.user.name],
    );
    const row = res.rows[0] as VehicleRow;
    await tx.query(
      `insert into ambulance.vehicle_states (vehicle_id, status, changed_by, changed_by_name) values ($1, 'in_service', $2, $3)`,
      [row.id, ctx.user.id, ctx.user.name],
    );
    await auditVehicle(tx, ctx, "create", row.id, { name: row.name, plate: row.plate });
    return row;
  });
}

export async function updateVehicle(db: Db, ctx: RequestContext, id: string, input: VehicleInput) {
  return withTransaction(db, async (tx) => {
    await oneAtATime(tx);
    const before = await lockVehicle(tx, id);
    await assertVehicleFree(tx, input, id);
    const res = await tx.query<VehicleRow>(
      `update ambulance.vehicles set name = $2, plate = $3, equipment = $4 where id = $1 returning ${VEHICLE}`,
      [id, input.name, input.plate, input.equipment ?? null],
    );
    await auditVehicle(tx, ctx, "update", id, {
      before: { name: before.name, plate: before.plate, equipment: before.equipment },
      after: { name: input.name, plate: input.plate, equipment: input.equipment ?? null },
    });
    return res.rows[0] as VehicleRow;
  });
}

export async function changeVehicleStatus(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: { status: VehicleStatus; reason: string },
) {
  return withTransaction(db, async (tx) => {
    await oneAtATime(tx);
    const vehicle = await lockVehicle(tx, id);
    if (vehicle.status === input.status)
      throw new DomainError("same_status", "Le véhicule est déjà dans cet état.", 409);
    const mission = await tx.query<{ number: string }>(
      `select number from ambulance.missions where vehicle_id = $1 and status in ${ACTIVE}`,
      [id],
    );
    if (mission.rows[0])
      throw new DomainError(
        "vehicle_on_mission",
        `Ce véhicule est en mission (${mission.rows[0].number}) : changez d'abord le véhicule de cette mission.`,
        409,
        { number: mission.rows[0].number },
      );
    // Un véhicule retiré a pu laisser son nom à un autre.
    if (vehicle.status === "retired")
      await assertVehicleFree(tx, { name: vehicle.name, plate: vehicle.plate }, id);
    await tx.query("update ambulance.vehicles set status = $2 where id = $1", [id, input.status]);
    await tx.query(
      `insert into ambulance.vehicle_states (vehicle_id, status, reason, changed_by, changed_by_name) values ($1, $2, $3, $4, $5)`,
      [id, input.status, input.reason, ctx.user.id, ctx.user.name],
    );
    await auditVehicle(tx, ctx, "status", id, {
      from: vehicle.status,
      to: input.status,
      reason: input.reason,
    });
    return { ...vehicle, status: input.status };
  });
}

export async function getVehicle(db: Db, id: string) {
  const found = await db.query<VehicleRow>(
    `select ${VEHICLE} from ambulance.vehicles where id = $1`,
    [id],
  );
  if (!found.rows[0]) throw notFound("Véhicule");
  const [states, missions] = await Promise.all([
    db.query<{
      status: VehicleStatus;
      reason: string | null;
      changed_by: string;
      changed_by_name: string | null;
      changed_at: Date;
    }>(
      `select status, reason, changed_by, changed_by_name, changed_at from ambulance.vehicle_states
        where vehicle_id = $1 order by id desc limit 50`,
      [id],
    ),
    db.query<{
      id: string;
      number: string;
      status: MissionStatus;
      called_at: Date;
      distance_km: number | null;
    }>(
      `select id, number, status, called_at, distance_km from ambulance.missions
        where vehicle_id = $1 order by called_at desc limit 20`,
      [id],
    ),
  ]);
  return {
    ...found.rows[0],
    states: states.rows.map((s) => ({
      status: s.status,
      reason: s.reason,
      by: s.changed_by_name ?? s.changed_by,
      at: s.changed_at.toISOString(),
    })),
    missions: missions.rows.map((m) => ({
      id: m.id,
      number: m.number,
      status: m.status,
      calledAt: m.called_at.toISOString(),
      distanceKm: m.distance_km,
    })),
  };
}

/* ------------------------------------------------------------------ tableau, registre */

/** Les véhicules et les missions ouvertes : appels urgents d'abord, puis transports par heure prévue. */
export async function board(db: Db) {
  const [vehicles, open] = await Promise.all([
    db.query<
      VehicleRow & {
        mission_id: string | null;
        mission_number: string | null;
        mission_status: MissionStatus | null;
        reason: string | null;
      }
    >(
      `select v.id, v.name, v.plate, v.equipment, v.status, m.id as mission_id, m.number as mission_number, m.status as mission_status,
              (select s.reason from ambulance.vehicle_states s where s.vehicle_id = v.id order by s.id desc limit 1) as reason
         from ambulance.vehicles v
         left join ambulance.missions m on m.vehicle_id = v.id and m.status in ${ACTIVE}
        order by v.status = 'retired', v.name`,
    ),
    db.query<MissionRow>(
      `select * from ambulance.missions where closed_at is null
        order by (status = 'called') desc, urgent desc, coalesce(planned_for, called_at), number`,
    ),
  ]);
  return {
    vehicles: vehicles.rows.map((v) => ({
      id: v.id,
      name: v.name,
      plate: v.plate,
      equipment: v.equipment,
      status: v.status,
      reason: v.status === "in_service" ? null : v.reason,
      mission: v.mission_id
        ? { id: v.mission_id, number: v.mission_number, status: v.mission_status }
        : null,
    })),
    missions: await describe(db, open.rows),
  };
}

const REGISTER_LIMIT = 500;
async function closedBetween(db: Db, from: string, to: string, limit: number | null) {
  const res = await db.query<MissionRow>(
    `select * from ambulance.missions where closed_at is not null and ${localDays("called_at", "$1", "$2")}
      order by called_at desc, number desc limit $3`,
    [from, to, limit],
  );
  return describe(db, res.rows);
}
export async function register(db: Db, from: string, to: string) {
  const missions = await closedBetween(db, from, to, REGISTER_LIMIT + 1);
  return { missions: missions.slice(0, REGISTER_LIMIT), more: missions.length > REGISTER_LIMIT };
}

const KIND_FR = {
  rescue: "secours",
  incoming: "transfert vers le CHU",
  outgoing: "départ du CHU",
} as const;
const STATUS_FR: Partial<Record<MissionStatus, string>> = {
  arrived: "arrivée",
  no_transport: "sans transport",
  cancelled: "annulée",
};
/** Registre pour un tableur : ni nom, ni motif d'appel, ni téléphone. */
export async function exportRegister(
  db: Db,
  ctx: RequestContext,
  from: string,
  to: string,
): Promise<string> {
  const missions = await closedBetween(db, from, to, null);
  await withTransaction(db, (tx) =>
    writeAudit(tx, ctx, {
      action: "ambulance.export",
      entityType: "mission",
      detail: { from, to, count: missions.length },
    }),
  );
  const at = (v: string | null): string => {
    if (!v) return "";
    const local = formatLocal(new Date(v));
    return `${local.date} ${local.time}`;
  };
  return toCsv([
    [
      "numero",
      "type",
      "urgent",
      "appel",
      "depart",
      "sur_place",
      "retour",
      "arrivee",
      "issue",
      "vehicule",
      "personnes",
      "distance_km",
    ],
    ...missions.map((m) => [
      m.number,
      KIND_FR[m.kind],
      m.urgent ? "oui" : "non",
      at(m.calledAt),
      at(m.dispatchedAt),
      at(m.onSiteAt),
      at(m.departedAt),
      at(m.arrivedAt),
      STATUS_FR[m.status] ?? m.status,
      m.vehicle?.name ?? "",
      m.people,
      m.distanceKm ?? "",
    ]),
  ]);
}

export async function getMission(db: Db, ctx: RequestContext, id: string) {
  const found = await db.query<MissionRow>("select * from ambulance.missions where id = $1", [id]);
  const row = found.rows[0];
  if (!row) throw notFound("Mission");
  const [mission] = await describe(db, [row]);
  const [events, arrivals] = await Promise.all([
    db.query<{
      kind: string;
      note: string | null;
      vehicle: string | null;
      happened_at: Date;
      recorded_by: string;
      recorded_by_name: string | null;
    }>(
      `select e.kind, e.note, v.name as vehicle, e.happened_at, e.recorded_by, e.recorded_by_name
         from ambulance.mission_events e left join ambulance.vehicles v on v.id = e.vehicle_id
        where e.mission_id = $1 order by e.id`,
      [id],
    ),
    db.query<{ patient_id: string }>(
      "select patient_id from ambulance.arrivals where mission_id = $1 order by linked_at",
      [id],
    ),
  ]);
  const people = await patientSummaries(
    db,
    arrivals.rows.map((a) => a.patient_id),
  );
  if (row.patient_id) await withTransaction(db, (tx) => audit(tx, ctx, "read", row));
  return {
    ...(mission as NonNullable<typeof mission>),
    arrivals: arrivals.rows.map((a) => people.get(a.patient_id)?.name ?? null),
    events: events.rows.map((e) => ({
      kind: e.kind,
      note: e.note,
      vehicle: e.vehicle,
      by: e.recorded_by_name ?? e.recorded_by,
      at: e.happened_at.toISOString(),
    })),
  };
}

/* ------------------------------------------------------------------ missions */

export const createMission = (db: Db, ctx: RequestContext, input: MissionInput) =>
  withTransaction(db, (tx) => createMissionIn(tx, ctx, input));

/** L'appelant se corrige : lieu, motif, personne. Possible jusqu'à la fin de la mission ; le type ne change pas. */
export async function updateMission(db: Db, ctx: RequestContext, id: string, input: MissionInput) {
  return withTransaction(db, async (tx) => {
    const before = await lockMission(tx, id);
    if (before.closed_at) throw closedMission();
    if (before.kind !== input.kind)
      throw new DomainError(
        "kind_fixed",
        "Le type de mission ne change pas : annulez-la et enregistrez un nouvel appel.",
        409,
      );
    // Le patient d'un transfert est celui de la décision médicale.
    if (before.transfer_encounter_id && input.patientId !== before.patient_id)
      throw new DomainError(
        "patient_fixed",
        "Le patient de ce transfert vient de la décision des urgences.",
        409,
      );
    if (input.patientId && input.patientId !== before.patient_id)
      await requireActivePatient(tx, input.patientId);
    const res = await tx.query<MissionRow>(
      `update ambulance.missions set kind = $2, urgent = $3, planned_for = $4, place = $5, to_emergency = $6, destination = $7,
         reason = $8, caller_name = $9, caller_phone = $10, patient_id = $11, sex = $12, estimated_age = $13, person_note = $14,
         people = $15 where id = $1 returning *`,
      [id, ...missionValues(input)],
    );
    const after = res.rows[0] as MissionRow;
    const changed = (Object.keys(after) as (keyof MissionRow)[]).filter(
      (k) => String(after[k]) !== String(before[k]),
    );
    // L'ancien lieu reste lisible au journal : l'équipage est peut-être déjà parti vers lui.
    await addEvent(tx, ctx, id, "corrected", {
      note: before.place === after.place ? null : `${before.place} → ${after.place}`,
    });
    await audit(tx, ctx, "correct", after, { fields: changed });
    return (await describe(tx, [after]))[0];
  });
}

async function takeVehicle(tx: Tx, id: string, missionId: string): Promise<VehicleRow> {
  const vehicle = await lockVehicle(tx, id);
  if (vehicle.status !== "in_service")
    throw new DomainError("vehicle_unavailable", "Ce véhicule n'est pas en service.", 409);
  const busy = await tx.query<{ number: string }>(
    `select number from ambulance.missions where vehicle_id = $1 and status in ${ACTIVE} and id <> $2`,
    [id, missionId],
  );
  if (busy.rows[0])
    throw new DomainError(
      "vehicle_busy",
      `Ce véhicule est déjà en mission (${busy.rows[0].number}).`,
      409,
      { number: busy.rows[0].number },
    );
  return vehicle;
}

/** Équipage : chaque agent du registre est en activité, présent (pas en congé) et sans autre mission en cours. */
async function takeCrew(tx: Tx, missionId: string, crew: CrewInput): Promise<void> {
  const ids = crew.flatMap((c) => c.memberId ?? []);
  const known = new Map((await availability(tx, ids)).map((m) => [m.id, m]));
  const away = ids.filter((id) => !known.has(id) || known.get(id)?.onLeave);
  if (away.length > 0)
    throw new DomainError(
      "crew_absent",
      "Un agent choisi est en congé ou n'est plus en activité.",
      409,
      { memberIds: away, names: away.flatMap((id) => known.get(id)?.name ?? []) },
    );
  const busy = await tx.query<{ member_id: string; name: string; number: string }>(
    `select c.member_id, c.name, m.number from ambulance.crew c join ambulance.missions m on m.id = c.mission_id
      where c.member_id = any($1::uuid[]) and c.released_at is null and m.status in ${ACTIVE} and m.id <> $2`,
    [ids, missionId],
  );
  if (busy.rows[0])
    throw new DomainError(
      "crew_busy",
      `${busy.rows[0].name} est déjà en mission (${busy.rows[0].number}).`,
      409,
      { name: busy.rows[0].name, number: busy.rows[0].number },
    );
  await tx.query(
    "update ambulance.crew set released_at = now() where mission_id = $1 and released_at is null",
    [missionId],
  );
  for (const c of crew)
    await tx.query(
      "insert into ambulance.crew (mission_id, member_id, name, duty) values ($1, $2, $3, $4)",
      [missionId, c.memberId ?? null, c.memberId ? known.get(c.memberId)?.name : c.name, c.duty],
    );
}

const badOrder = (): DomainError =>
  new DomainError(
    "time_order",
    "Cette heure précède l'étape d'avant : vérifiez l'heure saisie.",
    400,
  );
/** Une saisie à la minute près tombe dans la même minute que l'étape d'avant : ce n'est pas une erreur d'ordre. */
const notBefore = (at: Date, previous: Date): Date => {
  if (at >= previous) return at;
  if (Math.floor(at.getTime() / 60_000) === Math.floor(previous.getTime() / 60_000))
    return previous;
  throw badOrder();
};

export async function dispatch(db: Db, ctx: RequestContext, id: string, input: DispatchInput) {
  return withTransaction(db, async (tx) => {
    await oneAtATime(tx);
    const m = await lockMission(tx, id);
    if (m.closed_at) throw closedMission();
    if (m.status !== "called")
      throw new DomainError("already_dispatched", "Une ambulance est déjà partie.", 409);
    const vehicle = await takeVehicle(tx, input.vehicleId, id);
    await takeCrew(tx, id, input.crew);
    // L'appel est horodaté à sa saisie ; une ambulance peut être partie avant que quelqu'un l'enregistre.
    const at = input.at ? new Date(input.at) : new Date();
    const res = await tx.query<MissionRow>(
      `update ambulance.missions set status = 'dispatched', vehicle_id = $2, dispatched_at = $3, called_at = least(called_at, $3)
        where id = $1 returning *`,
      [id, vehicle.id, at],
    );
    await addEvent(tx, ctx, id, "dispatched", { vehicleId: vehicle.id, at });
    await audit(tx, ctx, "dispatch", m, { vehicleId: vehicle.id, crew: input.crew.length });
    return (await describe(tx, res.rows))[0];
  });
}

/** Panne ou relève en route : un autre véhicule ou un autre équipage continue la même mission. */
export async function reassign(db: Db, ctx: RequestContext, id: string, input: ReassignInput) {
  return withTransaction(db, async (tx) => {
    await oneAtATime(tx);
    const m = await lockMission(tx, id);
    if (m.closed_at) throw closedMission();
    if (m.status === "called")
      throw new DomainError("not_dispatched", "Cette ambulance n'est pas encore partie.", 409);
    const vehicle = await takeVehicle(tx, input.vehicleId, id);
    await takeCrew(tx, id, input.crew);
    const res = await tx.query<MissionRow>(
      "update ambulance.missions set vehicle_id = $2 where id = $1 returning *",
      [id, vehicle.id],
    );
    await addEvent(tx, ctx, id, "reassigned", { vehicleId: vehicle.id, note: input.reason });
    await audit(tx, ctx, "reassign", m, {
      fromVehicleId: m.vehicle_id,
      vehicleId: vehicle.id,
      crew: input.crew.length,
    });
    return (await describe(tx, res.rows))[0];
  });
}

/** Étape suivante. Une étape ne se saute pas et ne revient pas en arrière. */
const STEP = {
  on_site: { from: "dispatched", column: "on_site_at" },
  transporting: { from: "on_site", column: "departed_at" },
  arrived: { from: "transporting", column: "arrived_at" },
} as const;

export async function progress(db: Db, ctx: RequestContext, id: string, input: ProgressInput) {
  return withTransaction(db, async (tx) => {
    const m = await lockMission(tx, id);
    if (m.closed_at) throw closedMission();
    const step = STEP[input.status];
    if (m.status !== step.from)
      throw new DomainError(
        "bad_transition",
        "Cette étape ne suit pas l'étape actuelle de la mission.",
        409,
        { from: m.status, to: input.status },
      );
    const previous = m.departed_at ?? m.on_site_at ?? m.dispatched_at ?? m.called_at;
    const at = notBefore(input.at ? new Date(input.at) : new Date(), previous);
    const res = await tx.query<MissionRow>(
      `update ambulance.missions set status = $2, ${step.column} = $3, distance_km = $4,
              closed_at = case when $2 = 'arrived' then now() end where id = $1 returning *`,
      [id, input.status, at, input.distanceKm ?? null],
    );
    await addEvent(tx, ctx, id, input.status, { vehicleId: m.vehicle_id, at });
    await audit(tx, ctx, "progress", m, { from: m.status, to: input.status });
    return (await describe(tx, res.rows))[0];
  });
}

async function close(
  db: Db,
  ctx: RequestContext,
  id: string,
  to: "no_transport" | "cancelled",
  reason: string,
) {
  return withTransaction(db, async (tx) => {
    const m = await lockMission(tx, id);
    if (m.closed_at) throw closedMission();
    if (to === "no_transport" && m.status !== "on_site")
      throw new DomainError("not_on_site", "L'équipage n'est pas encore sur place.", 409);
    if (to === "cancelled" && m.status !== "called" && m.status !== "dispatched")
      throw new DomainError(
        "too_late",
        "L'équipage est déjà auprès du patient : notez plutôt l'issue de la mission.",
        409,
      );
    const res = await tx.query<MissionRow>(
      "update ambulance.missions set status = $2, closed_at = now(), close_reason = $3 where id = $1 returning *",
      [id, to, reason],
    );
    await addEvent(tx, ctx, id, to, { note: reason, vehicleId: m.vehicle_id });
    await audit(tx, ctx, to === "cancelled" ? "cancel" : "no-transport", m, { from: m.status });
    return (await describe(tx, res.rows))[0];
  });
}
/** Refus, personne sur place, décès constaté : l'équipage repart sans patient. */
export const noTransport = (db: Db, ctx: RequestContext, id: string, reason: string) =>
  close(db, ctx, id, "no_transport", reason);
export const cancelMission = (db: Db, ctx: RequestContext, id: string, reason: string) =>
  close(db, ctx, id, "cancelled", reason);

/** Message de l'équipage. Encore possible après l'arrivée : le journal s'allonge, rien n'est réécrit. */
export async function addNote(db: Db, ctx: RequestContext, id: string, note: string) {
  return withTransaction(db, async (tx) => {
    const m = await lockMission(tx, id);
    if (m.status === "cancelled") throw closedMission();
    await addEvent(tx, ctx, id, "note", { note });
    await audit(tx, ctx, "note", m);
    return { id };
  });
}

/** Qui peut partir : agents en activité ; congé, garde et mission en cours sont dits. */
export async function crewCandidates(db: Db) {
  const [members, busy] = await Promise.all([
    availability(db),
    db.query<{ member_id: string; number: string }>(
      `select c.member_id, m.number from ambulance.crew c join ambulance.missions m on m.id = c.mission_id
        where c.member_id is not null and c.released_at is null and m.status in ${ACTIVE}`,
    ),
  ]);
  const missionOf = new Map(busy.rows.map((b) => [b.member_id, b.number]));
  return members
    .map((m) => ({ ...m, mission: missionOf.get(m.id) ?? null }))
    .sort((a, b) => Number(b.onDuty) - Number(a.onDuty));
}

/* ------------------------------------------------------------------ direction */

/** Des nombres seulement. Délais médians, en minutes, des missions urgentes dont les deux heures sont connues. */
export async function summary(db: Db, from: string, to: string) {
  const [fleet, missions] = await Promise.all([
    db.query<{ in_service: number; out_of_service: number; on_mission: number }>(
      `select count(*) filter (where status = 'in_service')::int as in_service,
              count(*) filter (where status = 'out_of_service')::int as out_of_service,
              (select count(*) from ambulance.missions where status in ${ACTIVE})::int as on_mission
         from ambulance.vehicles`,
    ),
    db.query<{
      total: number;
      waiting: number;
      arrived: number;
      no_transport: number;
      cancelled: number;
      to_leave: number | null;
      to_site: number | null;
      whole: number | null;
      distance: number;
    }>(
      `select count(*)::int as total,
              count(*) filter (where status = 'called')::int as waiting,
              count(*) filter (where status = 'arrived')::int as arrived,
              count(*) filter (where status = 'no_transport')::int as no_transport,
              count(*) filter (where status = 'cancelled')::int as cancelled,
              round((percentile_cont(0.5) within group (order by extract(epoch from dispatched_at - called_at) / 60)
                filter (where urgent))::numeric)::int as to_leave,
              round((percentile_cont(0.5) within group (order by extract(epoch from on_site_at - called_at) / 60)
                filter (where urgent))::numeric)::int as to_site,
              round((percentile_cont(0.5) within group (order by extract(epoch from arrived_at - called_at) / 60)
                filter (where urgent))::numeric)::int as whole,
              coalesce(sum(distance_km), 0)::int as distance
         from ambulance.missions where ${localDays("called_at", "$1", "$2")}`,
      [from, to],
    ),
  ]);
  const f = fleet.rows[0] as (typeof fleet.rows)[number];
  const m = missions.rows[0] as (typeof missions.rows)[number];
  return {
    from,
    to,
    vehicles: {
      inService: f.in_service,
      outOfService: f.out_of_service,
      onMission: f.on_mission,
    },
    missions: {
      total: m.total,
      waiting: m.waiting,
      arrived: m.arrived,
      noTransport: m.no_transport,
      cancelled: m.cancelled,
    },
    medianMinutes: { toLeave: m.to_leave, toSite: m.to_site, total: m.whole },
    distanceKm: m.distance,
  };
}
