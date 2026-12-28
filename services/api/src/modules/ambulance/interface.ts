import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { nextNumber } from "../../common/numbering.ts";
import type { Db, Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { patientSummaries, requireActivePatient } from "../identity/interface.ts";
import type { MissionInput } from "./schemas.ts";

/**
 * Missions d'ambulance : lecture d'une mission, et ce que les urgences utilisent (ambulances attendues, patient inscrit à
 * l'arrivée, transfert demandé). Ce fichier n'appelle jamais les urgences : ce sont elles qui l'appellent.
 */

export type MissionStatus =
  "called" | "dispatched" | "on_site" | "transporting" | "arrived" | "no_transport" | "cancelled";
/** En route : le véhicule est pris. */
export const ACTIVE = "('dispatched', 'on_site', 'transporting')";

export interface MissionRow {
  id: string;
  number: string;
  kind: "rescue" | "incoming" | "outgoing";
  urgent: boolean;
  planned_for: Date | null;
  place: string;
  to_emergency: boolean;
  destination: string | null;
  reason: string;
  caller_name: string | null;
  caller_phone: string | null;
  patient_id: string | null;
  sex: "female" | "male" | null;
  estimated_age: number | null;
  person_note: string | null;
  people: number;
  transfer_encounter_id: string | null;
  status: MissionStatus;
  vehicle_id: string | null;
  called_at: Date;
  dispatched_at: Date | null;
  on_site_at: Date | null;
  departed_at: Date | null;
  arrived_at: Date | null;
  closed_at: Date | null;
  close_reason: string | null;
  distance_km: number | null;
}

export const audit = (
  tx: Tx,
  ctx: RequestContext,
  action: string,
  m: Pick<MissionRow, "id" | "patient_id" | "number">,
  detail: Record<string, unknown> = {},
) =>
  writeAudit(tx, ctx, {
    action: `ambulance.${action}`,
    entityType: "mission",
    entityId: m.id,
    ...(m.patient_id ? { patientId: m.patient_id } : {}),
    detail: { number: m.number, ...detail },
  });

export async function lockMission(tx: Tx, id: string): Promise<MissionRow> {
  const res = await tx.query<MissionRow>(
    "select * from ambulance.missions where id = $1 for update",
    [id],
  );
  if (!res.rows[0]) throw notFound("Mission");
  return res.rows[0];
}

export const closedMission = (): DomainError =>
  new DomainError("mission_closed", "Cette mission est terminée ou annulée.", 409);

export async function addEvent(
  tx: Tx,
  ctx: RequestContext,
  missionId: string,
  kind: string,
  more: { note?: string | null; vehicleId?: string | null; at?: Date } = {},
): Promise<void> {
  await tx.query(
    `insert into ambulance.mission_events (mission_id, kind, note, vehicle_id, happened_at, recorded_by, recorded_by_name)
     values ($1, $2, $3, $4, coalesce($5, now()), $6, $7)`,
    [
      missionId,
      kind,
      more.note ?? null,
      more.vehicleId ?? null,
      more.at ?? null,
      ctx.user.id,
      ctx.user.name,
    ],
  );
}

/** Missions prêtes à afficher : véhicule, équipage du moment, identité à jour, nombre de personnes déjà inscrites. */
export async function describe(db: Tx | Db, rows: readonly MissionRow[]) {
  const ids = rows.map((r) => r.id);
  const vehicleIds = rows.flatMap((r) => r.vehicle_id ?? []);
  const people = await patientSummaries(
    db,
    rows.flatMap((r) => r.patient_id ?? []),
  );
  const vehicles = await db.query<{ id: string; name: string; plate: string }>(
    "select id, name, plate from ambulance.vehicles where id = any($1::uuid[])",
    [vehicleIds],
  );
  const crews = await db.query<{
    mission_id: string;
    member_id: string | null;
    name: string;
    duty: string;
  }>(
    `select mission_id, member_id, name, duty from ambulance.crew
      where mission_id = any($1::uuid[]) and released_at is null order by id`,
    [ids],
  );
  const arrived = await db.query<{ mission_id: string; n: number }>(
    `select mission_id, count(*)::int as n from ambulance.arrivals where mission_id = any($1::uuid[]) group by mission_id`,
    [ids],
  );
  const vehicleOf = new Map(vehicles.rows.map((v) => [v.id, v]));
  const registered = new Map(arrived.rows.map((a) => [a.mission_id, a.n]));
  const iso = (d: Date | null): string | null => d?.toISOString() ?? null;
  return rows.map((r) => ({
    id: r.id,
    number: r.number,
    kind: r.kind,
    status: r.status,
    urgent: r.urgent,
    plannedFor: iso(r.planned_for),
    place: r.place,
    toEmergency: r.to_emergency,
    destination: r.destination,
    reason: r.reason,
    callerName: r.caller_name,
    callerPhone: r.caller_phone,
    patient: r.patient_id ? (people.get(r.patient_id) ?? null) : null,
    sex: r.sex,
    estimatedAge: r.estimated_age,
    personNote: r.person_note,
    people: r.people,
    registered: registered.get(r.id) ?? 0,
    transferEncounterId: r.transfer_encounter_id,
    vehicle: r.vehicle_id ? (vehicleOf.get(r.vehicle_id) ?? null) : null,
    crew: crews.rows
      .filter((c) => c.mission_id === r.id)
      .map((c) => ({ memberId: c.member_id, name: c.name, duty: c.duty })),
    calledAt: r.called_at.toISOString(),
    dispatchedAt: iso(r.dispatched_at),
    onSiteAt: iso(r.on_site_at),
    departedAt: iso(r.departed_at),
    arrivedAt: iso(r.arrived_at),
    closedAt: iso(r.closed_at),
    closeReason: r.close_reason,
    distanceKm: r.distance_km,
  }));
}
export type Mission = Awaited<ReturnType<typeof describe>>[number];

export async function createMissionIn(
  tx: Tx,
  ctx: RequestContext,
  input: MissionInput,
  transferEncounterId: string | null = null,
): Promise<Mission> {
  if (input.patientId) await requireActivePatient(tx, input.patientId);
  const number = await nextNumber(tx, "ambulance", "mission", "MA");
  if (transferEncounterId) {
    const known = await tx.query<{ number: string }>(
      `select number from ambulance.missions
        where transfer_encounter_id = $1 and status not in ('cancelled', 'no_transport')`,
      [transferEncounterId],
    );
    if (known.rows[0])
      throw new DomainError(
        "already_requested",
        `L'ambulance est déjà demandée : mission ${known.rows[0].number}.`,
        409,
        { number: known.rows[0].number },
      );
  }
  const res = await tx.query<MissionRow>(
    `insert into ambulance.missions (number, kind, urgent, planned_for, place, to_emergency, destination, reason, caller_name,
       caller_phone, patient_id, sex, estimated_age, person_note, people, transfer_encounter_id, created_by, created_by_name)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) returning *`,
    [number, ...missionValues(input), transferEncounterId, ctx.user.id, ctx.user.name],
  );
  const row = res.rows[0] as MissionRow;
  await addEvent(tx, ctx, row.id, "called");
  await audit(tx, ctx, "call", row, { kind: row.kind, urgent: row.urgent });
  return (await describe(tx, [row]))[0] as Mission;
}

/** Valeurs d'un appel dans l'ordre des colonnes ; une personne connue n'a pas de description à part. */
export const missionValues = (m: MissionInput) => [
  m.kind,
  m.urgent,
  m.plannedFor ?? null,
  m.place,
  m.toEmergency,
  m.toEmergency ? null : (m.destination ?? null),
  m.reason,
  m.callerName ?? null,
  m.callerPhone ?? null,
  m.patientId ?? null,
  m.patientId ? null : (m.sex ?? null),
  m.patientId ? null : (m.estimatedAge ?? null),
  m.patientId ? null : (m.personNote ?? null),
  m.people,
];

/* ------------------------------------------------------------------ pour les urgences */

/** Ambulances en route vers les urgences, ou arrivées depuis moins d'un jour avec quelqu'un qui n'est pas encore inscrit ; les messages de l'équipage avec. */
export async function expectedArrivals(db: Db) {
  const res = await db.query<MissionRow>(
    `select m.* from ambulance.missions m
      where m.to_emergency
        and (m.status in ${ACTIVE} or (m.status = 'arrived' and m.arrived_at > now() - interval '24 hours'))
        and (select count(*) from ambulance.arrivals a where a.mission_id = m.id) < m.people
      order by (m.status = 'arrived') desc, (m.status = 'transporting') desc, m.urgent desc, m.called_at limit 50`,
  );
  const missions = await describe(db, res.rows);
  return Promise.all(missions.map(async (m) => ({ ...m, notes: await notesOf(db, m.id) })));
}

/**
 * Le patient amené est inscrit aux urgences. Si l'équipage n'avait pas encore noté l'arrivée, elle l'est maintenant : les
 * étapes sautées restent vides, aucune heure n'est inventée. Rend le mode d'arrivée qui en découle.
 */
export async function linkArrivalIn(
  tx: Tx,
  ctx: RequestContext,
  missionId: string,
  arrival: { encounterId: string; patientId: string },
): Promise<"ambulance" | "transfer"> {
  const m = await lockMission(tx, missionId);
  if (!m.to_emergency)
    throw new DomainError("not_expected", "Cette ambulance ne vient pas aux urgences.", 409);
  if (m.status === "called")
    throw new DomainError("not_dispatched", "Cette ambulance n'est pas encore partie.", 409);
  if (m.status === "cancelled" || m.status === "no_transport") throw closedMission();
  const linked = await tx.query<{ encounter_id: string }>(
    "select encounter_id from ambulance.arrivals where mission_id = $1",
    [missionId],
  );
  if (linked.rows.length >= m.people)
    throw new DomainError(
      "all_registered",
      "Toutes les personnes de cette ambulance sont déjà inscrites.",
      409,
    );
  const added = await tx.query(
    `insert into ambulance.arrivals (encounter_id, mission_id, patient_id, linked_by, linked_by_name)
     values ($1, $2, $3, $4, $5) on conflict (encounter_id) do nothing`,
    [arrival.encounterId, missionId, arrival.patientId, ctx.user.id, ctx.user.name],
  );
  if (!added.rowCount)
    throw new DomainError("already_linked", "Ce passage est déjà relié à une ambulance.", 409);
  if (m.status !== "arrived") {
    await tx.query(
      "update ambulance.missions set status = 'arrived', arrived_at = now(), closed_at = now() where id = $1",
      [missionId],
    );
    await addEvent(tx, ctx, missionId, "arrived", { vehicleId: m.vehicle_id });
  }
  await writeAudit(tx, ctx, {
    action: "ambulance.registered",
    entityType: "mission",
    entityId: m.id,
    patientId: arrival.patientId,
    detail: { number: m.number, encounterId: arrival.encounterId },
  });
  return m.kind === "incoming" ? "transfer" : "ambulance";
}

/** Ce que l'ambulance a transmis, pour le dossier du passage. */
export async function broughtBy(db: Tx | Db, encounterId: string) {
  const res = await db.query<MissionRow>(
    `select m.* from ambulance.missions m join ambulance.arrivals a on a.mission_id = m.id where a.encounter_id = $1`,
    [encounterId],
  );
  const mission = (await describe(db, res.rows))[0];
  if (!mission) return null;
  return {
    number: mission.number,
    place: mission.place,
    reason: mission.reason,
    calledAt: mission.calledAt,
    arrivedAt: mission.arrivedAt,
    vehicle: mission.vehicle?.name ?? null,
    notes: await notesOf(db, mission.id),
  };
}

export async function notesOf(db: Tx | Db, missionId: string) {
  const res = await db.query<{
    note: string;
    recorded_by: string;
    recorded_by_name: string | null;
    recorded_at: Date;
  }>(
    `select note, recorded_by, recorded_by_name, recorded_at from ambulance.mission_events
      where mission_id = $1 and kind = 'note' order by id`,
    [missionId],
  );
  return res.rows.map((n) => ({
    note: n.note,
    by: n.recorded_by_name ?? n.recorded_by,
    at: n.recorded_at.toISOString(),
  }));
}

/** Ambulance demandée pour un transfert décidé aux urgences : la dernière, même annulée. */
export async function transferMission(db: Tx | Db, encounterId: string) {
  const res = await db.query<{ id: string; number: string; status: MissionStatus }>(
    `select id, number, status from ambulance.missions where transfer_encounter_id = $1 order by called_at desc limit 1`,
    [encounterId],
  );
  return res.rows[0] ?? null;
}

/** Le transfert est annulé aux urgences : la demande tombe avec lui, sauf si l'ambulance est déjà partie. */
export async function withdrawTransferIn(
  tx: Tx,
  ctx: RequestContext,
  encounterId: string,
  reason: string,
): Promise<void> {
  const known = await transferMission(tx, encounterId);
  if (!known) return;
  const m = await lockMission(tx, known.id);
  if (m.status === "cancelled" || m.status === "no_transport") return;
  if (m.status !== "called")
    throw new DomainError(
      "ambulance_left",
      `L'ambulance du transfert est déjà partie (mission ${m.number}).`,
      409,
      { number: m.number },
    );
  await tx.query(
    "update ambulance.missions set status = 'cancelled', closed_at = now(), close_reason = $2 where id = $1",
    [m.id, reason],
  );
  await addEvent(tx, ctx, m.id, "cancelled", { note: reason });
  await audit(tx, ctx, "cancel", m);
}
