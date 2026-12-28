import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { can } from "../../auth/permissions.ts";
import { groupBy } from "../../common/group.ts";
import { insertRecord, toJson } from "../../common/rows.ts";
import { localDays } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import {
  broughtBy,
  createMissionIn,
  linkArrivalIn,
  transferMission,
  withdrawTransferIn,
} from "../ambulance/interface.ts";
import { enqueueArrival, leaveQueueIn, queueStates } from "../appointments/queue.ts";
import { bookAppointmentIn, cancelIfBookedIn, getAppointment } from "../appointments/service.ts";
import { admitIn, getEncounter } from "../billing/service.ts";
import { getActs } from "../catalog/service.ts";
import { encounterConsultations } from "../clinical/service.ts";
import { cancelStayIn, createStayIn, NIGHT_ACT, stayRef } from "../hospitalization/service.ts";
import {
  isDeceased,
  patientSummaries,
  relatedPatientIds,
  survivingPatient,
} from "../identity/interface.ts";
import { createProvisionalIn } from "../identity/service.ts";
import { recordDeathIn } from "../mortuary/interface.ts";
import { checkVitals } from "../nursing/service.ts";
import type {
  AmbulanceRequest,
  ArrivalInput,
  DecisionInput,
  ObservationInput,
  TriageInput,
} from "./schemas.ts";
import { listBoxes, listLevels } from "./settings.ts";

export const DEPARTMENT = "URG";
const THEATRE = "BLOC";

interface VisitRow {
  encounter_id: string;
  patient_id: string;
  arrived_at: Date;
  arrival_mode: string | null;
  box_code: string | null;
  closed_at: Date | null;
}
const COLUMNS = "encounter_id, patient_id, arrived_at, arrival_mode, box_code, closed_at";

/** Verrouille le passage : deux décisions simultanées pour le même patient se suivent, la seconde est refusée. */
async function lockVisit(tx: Tx, encounterId: string, mustBeOpen = true): Promise<VisitRow> {
  const res = await tx.query<VisitRow>(
    `select ${COLUMNS} from emergency.visits where encounter_id = $1 for update`,
    [encounterId],
  );
  const row = res.rows[0];
  if (!row) throw notFound("Passage aux urgences");
  if (mustBeOpen && row.closed_at)
    throw new DomainError("visit_closed", "Ce patient a déjà quitté les urgences.", 409);
  return row;
}

async function closeVisitIn(tx: Tx, encounterId: string, at: Date = new Date()): Promise<void> {
  await tx.query(
    "update emergency.visits set closed_at = $2, box_code = null where encounter_id = $1 and closed_at is null",
    [encounterId, at],
  );
}

/* ------------------------------------------------------------------ arrivée */

/**
 * Ouvre le passage d'une admission aux urgences ; sans effet s'il existe déjà. Un passage antérieur resté ouvert (patient
 * reparti sans que personne ne le note) se ferme SANS décision : le registre montre l'oubli au lieu d'inventer une sortie.
 */
export async function startVisitIn(
  tx: Tx,
  input: {
    encounterId: string;
    patientId: string;
    arrivedAt: Date;
    arrivalMode?: string | undefined;
  },
): Promise<void> {
  const family = await relatedPatientIds(tx, input.patientId);
  const created = await tx.query(
    `insert into emergency.visits (encounter_id, patient_id, arrived_at, arrival_mode) values ($1, $2, $3, $4)
     on conflict (encounter_id) do nothing`,
    [input.encounterId, input.patientId, input.arrivedAt, input.arrivalMode ?? null],
  );
  if (!created.rowCount) return;
  await tx.query(
    `update emergency.visits set closed_at = $3, box_code = null
      where patient_id = any($1::uuid[]) and encounter_id <> $2 and closed_at is null and arrived_at <= $3`,
    [family, input.encounterId, input.arrivedAt],
  );
}

/** Arrivée enregistrée par les urgences elles-mêmes (guichet fermé, patient porté) : l'admission, la facture et le numéro. */
export async function registerArrival(db: Db, ctx: RequestContext, input: ArrivalInput) {
  return withTransaction(db, async (tx) => {
    const patientId =
      input.patientId ?? (await createProvisionalIn(tx, ctx, input.unknown ?? {})).id;
    const { encounter } = await admitIn(tx, ctx, {
      patientId,
      departmentCode: DEPARTMENT,
      payerCode: input.payerCode,
      actCode: input.actCode,
    });
    const now = new Date();
    await startVisitIn(tx, {
      encounterId: encounter.id,
      patientId,
      arrivedAt: now,
      arrivalMode: input.arrivalMode,
    });
    if (input.missionId) await linkMissionIn(tx, ctx, input.missionId, encounter.id, patientId);
    const entry = await enqueueArrival(
      tx,
      { patientId, departmentCode: DEPARTMENT, encounterId: encounter.id },
      now,
    );
    await writeAudit(tx, ctx, {
      action: "emergency.arrival",
      entityType: "encounter",
      entityId: encounter.id,
      patientId,
      detail: { unknown: input.patientId === undefined },
    });
    return { encounterId: encounter.id, patientId, ticket: entry?.ticket ?? null };
  });
}

/** Relie le passage à sa mission ; le mode d'arrivée n'est rempli que s'il n'a pas été choisi. */
async function linkMissionIn(
  tx: Tx,
  ctx: RequestContext,
  missionId: string,
  encounterId: string,
  patientId: string,
): Promise<void> {
  const mode = await linkArrivalIn(tx, ctx, missionId, { encounterId, patientId });
  await tx.query(
    "update emergency.visits set arrival_mode = coalesce(arrival_mode, $2) where encounter_id = $1",
    [encounterId, mode],
  );
}

/** Le patient a déjà été inscrit (par la réception) : son passage est relié à l'ambulance qui l'a amené. */
export async function linkAmbulance(
  db: Db,
  ctx: RequestContext,
  encounterId: string,
  missionId: string,
): Promise<void> {
  await withTransaction(db, async (tx) => {
    const visit = await lockVisit(tx, encounterId);
    await linkMissionIn(tx, ctx, missionId, encounterId, visit.patient_id);
  });
}

/** Transfert décidé par un médecin : l'ambulance est demandée avec le patient et la destination de la décision. */
export async function requestAmbulance(
  db: Db,
  ctx: RequestContext,
  encounterId: string,
  input: AmbulanceRequest,
) {
  return withTransaction(db, async (tx) => {
    const visit = await lockVisit(tx, encounterId, false);
    const decision = await tx.query<{ destination: string }>(
      "select destination from emergency.decisions where encounter_id = $1 and outcome = 'transfer' and voided_at is null",
      [encounterId],
    );
    if (!decision.rows[0])
      throw new DomainError("no_transfer", "Aucun transfert n'est décidé pour ce patient.", 409);
    const patient = await survivingPatient(tx, visit.patient_id);
    return createMissionIn(
      tx,
      ctx,
      {
        kind: "outgoing",
        urgent: input.urgent,
        place: "Urgences du CHU",
        toEmergency: false,
        destination: decision.rows[0].destination,
        reason: input.note,
        patientId: patient.id,
        people: 1,
      },
      encounterId,
    );
  });
}

/* ------------------------------------------------------------------ tableau */

interface LastTriage {
  encounter_id: string;
  level_code: string | null;
  complaint: string;
  recorded_at: Date;
}

/** Patients présents : non triés d'abord, puis par niveau, puis par ordre d'arrivée. */
export async function board(db: Db, now: Date = new Date()) {
  const visits = (
    await db.query<VisitRow>(
      `select ${COLUMNS} from emergency.visits where closed_at is null order by arrived_at, encounter_id`,
    )
  ).rows;
  const ids = visits.map((v) => v.encounter_id);
  const [levels, boxes, people, queue, consultations, triages, observed, decisions] =
    await Promise.all([
      listLevels(db),
      listBoxes(db),
      patientSummaries(
        db,
        visits.map((v) => v.patient_id),
      ),
      queueStates(db, ids),
      encounterConsultations(db, ids),
      db.query<LastTriage>(
        `select distinct on (encounter_id) encounter_id, level_code, complaint, recorded_at
           from emergency.triages where encounter_id = any($1::uuid[]) order by encounter_id, recorded_at desc`,
        [ids],
      ),
      db.query<{ encounter_id: string; observed_at: Date; unusual: boolean }>(
        `select distinct on (o.encounter_id) o.encounter_id, o.observed_at,
                exists (select 1 from emergency.observation_vitals v where v.observation_id = o.id and v.confirmed_unusual) as unusual
           from emergency.observations o where o.encounter_id = any($1::uuid[]) and o.voided_at is null
          order by o.encounter_id, o.observed_at desc`,
        [ids],
      ),
      db.query<{ encounter_id: string; outcome: string; stay_id: string | null }>(
        `select encounter_id, outcome, stay_id from emergency.decisions
          where encounter_id = any($1::uuid[]) and voided_at is null`,
        [ids],
      ),
    ]);
  const byCode = new Map(levels.map((l) => [l.code, l]));
  const triageOf = new Map(triages.rows.map((x) => [x.encounter_id, x]));
  const observedOf = new Map(observed.rows.map((x) => [x.encounter_id, x]));
  const decisionOf = new Map(decisions.rows.map((x) => [x.encounter_id, x]));
  const patients = await Promise.all(
    visits.map(async (v) => {
      const triage = triageOf.get(v.encounter_id);
      const level = triage?.level_code ? byCode.get(triage.level_code) : undefined;
      const consultation = consultations.get(v.encounter_id) ?? null;
      const decision = decisionOf.get(v.encounter_id);
      const last = observedOf.get(v.encounter_id);
      const waiting = Math.max(0, Math.floor((now.getTime() - v.arrived_at.getTime()) / 60_000));
      // Délai validé par le CHU seulement ; l'attente s'arrête quand un médecin commence l'examen ou décide.
      const target = level?.validatedBy ? level.targetMinutes : null;
      return {
        encounterId: v.encounter_id,
        patient: people.get(v.patient_id) ?? null,
        ticket: queue.get(v.encounter_id)?.ticket ?? null,
        queueStatus: queue.get(v.encounter_id)?.status ?? null,
        arrivedAt: v.arrived_at.toISOString(),
        waitingMinutes: waiting,
        overdue: target !== null && !consultation && !decision && waiting > target,
        boxCode: v.box_code,
        triage: triage
          ? {
              levelCode: triage.level_code,
              complaint: triage.complaint,
              at: triage.recorded_at.toISOString(),
            }
          : null,
        consultation,
        lastObservation: last
          ? { at: last.observed_at.toISOString(), unusual: last.unusual }
          : null,
        decision: decision
          ? {
              outcome: decision.outcome,
              stay: decision.stay_id ? await stayRef(db, decision.stay_id) : null,
            }
          : null,
        rank: triage ? (level?.rank ?? 10) : 0,
      };
    }),
  );
  patients.sort((a, b) => a.rank - b.rank || a.arrivedAt.localeCompare(b.arrivedAt));
  return {
    levels,
    boxes: boxes.filter((b) => b.active || patients.some((p) => p.boxCode === b.code)),
    patients: patients.map(({ rank: _rank, ...p }) => p),
  };
}

/** Registre d'un jour : chaque arrivée, son niveau de tri et sa sortie. */
export async function register(db: Db, date: string) {
  const res = await db.query<
    VisitRow & { level_code: string | null; outcome: string | null; decided_by: string | null }
  >(
    `select ${COLUMNS.split(", ")
      .map((c) => `v.${c}`)
      .join(", ")},
            (select x.level_code from emergency.triages x where x.encounter_id = v.encounter_id order by x.recorded_at desc limit 1) as level_code,
            d.outcome, d.recorded_by_name as decided_by
       from emergency.visits v
       left join emergency.decisions d on d.encounter_id = v.encounter_id and d.voided_at is null
      where ${localDays("v.arrived_at", "$1")} order by v.arrived_at limit 1000`,
    [date],
  );
  const people = await patientSummaries(
    db,
    res.rows.map((r) => r.patient_id),
  );
  return res.rows.map((r) => ({
    encounterId: r.encounter_id,
    patient: people.get(r.patient_id) ?? null,
    arrivedAt: r.arrived_at.toISOString(),
    closedAt: r.closed_at?.toISOString() ?? null,
    levelCode: r.level_code,
    outcome: r.outcome,
    decidedBy: r.decided_by,
  }));
}

/* ------------------------------------------------------------------ dossier du passage */

export async function visitDetail(db: Db, ctx: RequestContext, encounterId: string) {
  const found = await db.query<VisitRow>(
    `select ${COLUMNS} from emergency.visits where encounter_id = $1`,
    [encounterId],
  );
  const visit = found.rows[0];
  if (!visit) throw notFound("Passage aux urgences");
  const patient = await survivingPatient(db, visit.patient_id);
  const family = await relatedPatientIds(db, patient.id);
  const rows = (table: string, order: string) =>
    db.query<Record<string, unknown>>(
      `select * from emergency.${table} where encounter_id = $1 order by ${order} desc`,
      [encounterId],
    );
  const [triages, observations, vitals, decisions, consultations, previous] = await Promise.all([
    rows("triages", "recorded_at"),
    rows("observations", "observed_at"),
    db.query<{
      observation_id: string;
      kind: string;
      value: string;
      unit: string;
      confirmed_unusual: boolean;
    }>(
      `select v.* from emergency.observation_vitals v join emergency.observations o on o.id = v.observation_id
        where o.encounter_id = $1 order by v.kind`,
      [encounterId],
    ),
    rows("decisions", "recorded_at"),
    encounterConsultations(db, [encounterId]),
    db.query<{ encounter_id: string; arrived_at: Date; outcome: string | null }>(
      `select v.encounter_id, v.arrived_at, d.outcome from emergency.visits v
         left join emergency.decisions d on d.encounter_id = v.encounter_id and d.voided_at is null
        where v.patient_id = any($1::uuid[]) and v.encounter_id <> $2 order by v.arrived_at desc limit 10`,
      [family, encounterId],
    ),
  ]);
  const measured = groupBy(vitals.rows, (v) => v.observation_id);
  await withTransaction(db, (tx) =>
    writeAudit(tx, ctx, {
      action: "emergency.read",
      entityType: "encounter",
      entityId: encounterId,
      patientId: patient.id,
    }),
  );
  return {
    encounterId,
    patient,
    arrivedAt: visit.arrived_at.toISOString(),
    arrivalMode: visit.arrival_mode,
    boxCode: visit.box_code,
    closedAt: visit.closed_at?.toISOString() ?? null,
    broughtBy: await broughtBy(db, encounterId),
    transferMission: await transferMission(db, encounterId),
    consultation: consultations.get(encounterId) ?? null,
    triages: triages.rows.map((r) => toJson(r)),
    observations: observations.rows.map((r) => ({
      ...toJson(r),
      vitals: (measured.get(String(r.id)) ?? []).map((v) => ({
        kind: v.kind,
        value: Number(v.value),
        unit: v.unit,
        unusual: v.confirmed_unusual,
      })),
    })),
    decisions: await Promise.all(
      decisions.rows.map(async (r) => ({
        ...toJson(r),
        stay: r.stay_id ? await stayRef(db, String(r.stay_id)) : null,
        appointment: r.appointment_id ? await getAppointment(db, String(r.appointment_id)) : null,
      })),
    ),
    previous: previous.rows.map((r) => toJson(r as unknown as Record<string, unknown>)),
  };
}

export async function addTriage(
  db: Db,
  ctx: RequestContext,
  encounterId: string,
  input: TriageInput,
): Promise<string> {
  return withTransaction(db, async (tx) => {
    const visit = await lockVisit(tx, encounterId);
    const active = (await listLevels(tx)).filter((l) => l.active);
    if (input.levelCode === undefined && active.length > 0)
      throw new DomainError("level_required", "Choisissez un niveau de tri.", 400);
    if (input.levelCode !== undefined && !active.some((l) => l.code === input.levelCode))
      throw new DomainError("unknown_level", "Niveau de tri inconnu ou inactif.", 400);
    const id = await insertRecord(tx, ctx, "emergency.triages", {
      encounterId,
      levelCode: input.levelCode,
      complaint: input.complaint,
    });
    if (input.arrivalMode)
      await tx.query("update emergency.visits set arrival_mode = $2 where encounter_id = $1", [
        encounterId,
        input.arrivalMode,
      ]);
    await writeAudit(tx, ctx, {
      action: "emergency.triage",
      entityType: "encounter",
      entityId: encounterId,
      patientId: visit.patient_id,
      detail: { triageId: id },
    });
    return id;
  });
}

export async function moveToBox(
  db: Db,
  ctx: RequestContext,
  encounterId: string,
  boxCode: string | null,
): Promise<void> {
  await withTransaction(db, async (tx) => {
    const visit = await lockVisit(tx, encounterId);
    if (boxCode !== null) {
      const box = await tx.query<{ active: boolean }>(
        "select active from emergency.boxes where code = $1 for update",
        [boxCode],
      );
      if (!box.rows[0]?.active) throw new DomainError("unknown_box", "Box inconnu ou fermé.", 400);
      const taken = await tx.query(
        "select 1 from emergency.visits where box_code = $1 and closed_at is null and encounter_id <> $2",
        [boxCode, encounterId],
      );
      if (taken.rowCount) throw new DomainError("box_occupied", "Ce box est déjà occupé.", 409);
    }
    await tx.query("update emergency.visits set box_code = $2 where encounter_id = $1", [
      encounterId,
      boxCode,
    ]);
    await writeAudit(tx, ctx, {
      action: "emergency.box",
      entityType: "encounter",
      entityId: encounterId,
      patientId: visit.patient_id,
      detail: { from: visit.box_code, to: boxCode },
    });
  });
}

export async function addObservation(
  db: Db,
  ctx: RequestContext,
  encounterId: string,
  input: ObservationInput,
): Promise<string> {
  return withTransaction(db, async (tx) => {
    const visit = await lockVisit(tx, encounterId);
    const observedAt = input.observedAt ?? new Date();
    const vitals = await checkVitals(tx, input, {
      patientId: visit.patient_id,
      at: new Date(observedAt),
    });
    const id = await insertRecord(tx, ctx, "emergency.observations", {
      encounterId,
      note: input.note,
      observedAt,
    });
    for (const v of vitals)
      await tx.query(
        "insert into emergency.observation_vitals (observation_id, kind, value, unit, confirmed_unusual) values ($1, $2, $3, $4, $5)",
        [id, v.kind, v.value, v.unit, v.unusual],
      );
    await writeAudit(tx, ctx, {
      action: "emergency.observe",
      entityType: "encounter",
      entityId: encounterId,
      patientId: visit.patient_id,
      detail: { observationId: id, kinds: vitals.map((v) => v.kind) },
    });
    return id;
  });
}

/** Marque la ligne annulée et rend son passage ; refuse une ligne inconnue ou déjà annulée. */
async function voidRow(
  tx: Tx,
  ctx: RequestContext,
  table: "observations" | "decisions",
  id: string,
  reason: string,
) {
  const res = await tx.query<{
    encounter_id: string;
    outcome?: string;
    appointment_id?: string | null;
    stay_id?: string | null;
  }>(
    `update emergency.${table} set voided_at = now(), voided_by = $2, void_reason = $3
      where id = $1 and voided_at is null returning *`,
    [id, ctx.user.name ?? ctx.user.id, reason],
  );
  const row = res.rows[0];
  if (row) return row;
  const known = await tx.query(`select 1 from emergency.${table} where id = $1`, [id]);
  if (!known.rowCount) throw notFound(table === "decisions" ? "Décision" : "Relevé");
  throw new DomainError("already_voided", "Cette ligne est déjà annulée.", 409);
}

export async function voidObservation(
  db: Db,
  ctx: RequestContext,
  id: string,
  reason: string,
): Promise<void> {
  await withTransaction(db, async (tx) => {
    const row = await voidRow(tx, ctx, "observations", id, reason);
    const visit = await lockVisit(tx, row.encounter_id, false);
    await writeAudit(tx, ctx, {
      action: "emergency.observe-void",
      entityType: "encounter",
      entityId: row.encounter_id,
      patientId: visit.patient_id,
      detail: { observationId: id },
    });
  });
}

/* ------------------------------------------------------------------ décision */

/** Séjour demandé par la décision : première nuit, actes choisis, et au moins un acte du bloc pour une opération. */
async function requestStay(
  tx: Tx,
  ctx: RequestContext,
  encounterId: string,
  patientId: string,
  input: Extract<DecisionInput, { outcome: "hospitalized" | "theatre" }>,
): Promise<string> {
  const codes = [...new Set(input.acts)].filter((a) => a !== NIGHT_ACT);
  if (input.outcome === "theatre") {
    const acts = await getActs(tx, codes);
    if (![...acts.values()].some((a) => a.departmentCode === THEATRE))
      throw new DomainError(
        "theatre_act_required",
        "Choisissez l'opération parmi les actes du bloc opératoire.",
        400,
      );
  }
  const stay = await createStayIn(tx, ctx, {
    patientId,
    encounterId,
    items: [NIGHT_ACT, ...codes].map((actCode) => ({ actCode, quantity: 1 })),
    ...(input.vitalEmergency ? { emergency: { justification: input.vitalEmergency } } : {}),
  });
  return stay.id;
}

/**
 * Décision de sortie, liée dans la même transaction à ce qu'elle déclenche : le rendez-vous est pris, ou le séjour (et
 * l'opération) est demandé. Un patient hospitalisé garde sa place aux urgences jusqu'à son entrée au lit.
 */
export async function decide(
  db: Db,
  ctx: RequestContext,
  encounterId: string,
  input: DecisionInput,
) {
  if (input.outcome !== "left" && !can(ctx.user.roles, "emergency:decide"))
    throw new DomainError("forbidden", "Seul un médecin décide de la sortie des urgences.", 403);
  return withTransaction(db, async (tx) => {
    const visit = await lockVisit(tx, encounterId);
    const already = await tx.query(
      "select 1 from emergency.decisions where encounter_id = $1 and voided_at is null",
      [encounterId],
    );
    if (already.rowCount)
      throw new DomainError(
        "already_decided",
        "Une décision est déjà enregistrée : annulez-la avec son motif pour en prendre une autre.",
        409,
      );
    const patient = await survivingPatient(tx, visit.patient_id);
    const appointment =
      input.outcome === "appointment"
        ? await bookAppointmentIn(tx, ctx, {
            patientId: patient.id,
            practitionerId: input.practitionerId,
            startsAt: new Date(input.startsAt),
            reason: "Suite d'un passage aux urgences",
          })
        : null;
    const stayId =
      input.outcome === "hospitalized" || input.outcome === "theatre"
        ? await requestStay(tx, ctx, encounterId, patient.id, input)
        : null;
    const id = await insertRecord(tx, ctx, "emergency.decisions", {
      encounterId,
      outcome: input.outcome,
      note: input.note,
      destination: input.outcome === "transfer" ? input.destination : undefined,
      happenedAt: input.outcome === "death" ? input.happenedAt : new Date(),
      appointmentId: appointment?.id,
      stayId,
    });
    if (!stayId) await closeVisitIn(tx, encounterId);
    // La décision du médecin vaut déclaration : registre, dossier, séjour et rendez-vous suivent dans la même transaction.
    if (input.outcome === "death")
      await recordDeathIn(tx, ctx, {
        patientId: patient.id,
        diedAt: new Date(input.happenedAt),
        place: "emergency",
        medicoLegal: input.medicoLegal ?? null,
        encounterId,
      });
    // Une consultation encore ouverte garde le patient dans la file du médecin : c'est là qu'il la clôture.
    const draft =
      (await encounterConsultations(tx, [encounterId])).get(encounterId)?.status === "draft";
    if (!draft) await leaveQueueIn(tx, encounterId, input.outcome === "left" ? "left" : "done");
    await writeAudit(tx, ctx, {
      action: "emergency.decide",
      entityType: "encounter",
      entityId: encounterId,
      patientId: patient.id,
      detail: { decisionId: id, outcome: input.outcome },
    });
    return { id, outcome: input.outcome, stayId, appointment, consultationOpen: draft };
  });
}

/** Le patient est-il revenu aux urgences après ce passage ? */
async function cameBack(tx: Tx, visit: VisitRow): Promise<boolean> {
  const res = await tx.query(
    `select 1 from emergency.visits where patient_id = any($1::uuid[]) and encounter_id <> $2 and arrived_at > $3 limit 1`,
    [await relatedPatientIds(tx, visit.patient_id), visit.encounter_id, visit.arrived_at],
  );
  return Boolean(res.rowCount);
}

/** Décision prise par erreur : ce qu'elle avait déclenché est annulé avec elle et le patient revient au tableau. */
export async function voidDecision(
  db: Db,
  ctx: RequestContext,
  id: string,
  reason: string,
): Promise<{ encounterId: string }> {
  return withTransaction(db, async (tx) => {
    const target = await tx.query<{ encounter_id: string }>(
      "select encounter_id from emergency.decisions where id = $1",
      [id],
    );
    if (!target.rows[0]) throw notFound("Décision");
    // Même ordre de verrouillage que `decide` : le passage d'abord.
    const visit = await lockVisit(tx, target.rows[0].encounter_id, false);
    const row = await voidRow(tx, ctx, "decisions", id, reason);
    if (row.outcome === "death" && (await isDeceased(tx, visit.patient_id)))
      throw new DomainError(
        "death_declared",
        "Ce décès est inscrit au registre : seule l'administration peut l'annuler, depuis l'écran « Décès ».",
        409,
      );
    if (visit.closed_at && (await cameBack(tx, visit)))
      throw new DomainError(
        "newer_visit",
        "Ce patient est revenu depuis : ce passage ne peut plus être rouvert.",
        409,
      );
    if (visit.closed_at && (await getEncounter(tx, visit.encounter_id)).status !== "open")
      throw new DomainError("encounter_closed", "Cette admission est clôturée.", 409);
    if (row.stay_id) await cancelStayIn(tx, ctx, row.stay_id, reason);
    if (row.appointment_id) await cancelIfBookedIn(tx, ctx, row.appointment_id, reason);
    await withdrawTransferIn(tx, ctx, visit.encounter_id, reason);
    await tx.query("update emergency.visits set closed_at = null where encounter_id = $1", [
      visit.encounter_id,
    ]);
    await writeAudit(tx, ctx, {
      action: "emergency.decide-void",
      entityType: "encounter",
      entityId: visit.encounter_id,
      patientId: visit.patient_id,
      detail: { decisionId: id },
    });
    return { encounterId: visit.encounter_id };
  });
}

/**
 * Interface pour le registre des décès. Le patient est encore aux urgences : son passage se termine par un décès, même si une
 * hospitalisation avait été décidée. Rend le passage terminé, ou `null` s'il n'y en avait pas.
 */
export async function closeByDeathIn(
  tx: Tx,
  ctx: RequestContext,
  patientId: string,
  diedAt: Date,
): Promise<string | null> {
  const open = await tx.query<VisitRow>(
    `select ${COLUMNS} from emergency.visits
      where patient_id = any($1::uuid[]) and closed_at is null order by arrived_at desc for update`,
    [await relatedPatientIds(tx, patientId)],
  );
  for (const visit of open.rows) {
    await tx.query(
      `update emergency.decisions set voided_at = now(), voided_by = $2, void_reason = 'décès du patient'
        where encounter_id = $1 and voided_at is null`,
      [visit.encounter_id, ctx.user.name ?? ctx.user.id],
    );
    const decisionId = await insertRecord(tx, ctx, "emergency.decisions", {
      encounterId: visit.encounter_id,
      outcome: "death",
      happenedAt: diedAt,
    });
    await closeVisitIn(tx, visit.encounter_id);
    await leaveQueueIn(tx, visit.encounter_id, "done");
    await writeAudit(tx, ctx, {
      action: "emergency.decide",
      entityType: "encounter",
      entityId: visit.encounter_id,
      patientId: visit.patient_id,
      detail: { decisionId, outcome: "death" },
    });
  }
  return open.rows[0]?.encounter_id ?? null;
}

/**
 * Déclaration de décès annulée : la décision l'est aussi et le patient revient au tableau, sauf s'il est revenu depuis ou si son
 * admission est clôturée. Rend `true` si le passage est rouvert.
 */
export async function reopenAfterDeathIn(
  tx: Tx,
  ctx: RequestContext,
  encounterId: string,
  reason: string,
): Promise<boolean> {
  const visit = await lockVisit(tx, encounterId, false);
  const voided = await tx.query(
    `update emergency.decisions set voided_at = now(), voided_by = $2, void_reason = $3
      where encounter_id = $1 and outcome = 'death' and voided_at is null`,
    [encounterId, ctx.user.name ?? ctx.user.id, reason],
  );
  if (!voided.rowCount) return false;
  const reopened =
    !(await cameBack(tx, visit)) && (await getEncounter(tx, encounterId)).status === "open";
  if (reopened)
    await tx.query("update emergency.visits set closed_at = null where encounter_id = $1", [
      encounterId,
    ]);
  await writeAudit(tx, ctx, {
    action: "emergency.decide-void",
    entityType: "encounter",
    entityId: encounterId,
    patientId: visit.patient_id,
    detail: { outcome: "death", reopened },
  });
  return reopened;
}

/** Le patient est entré dans son lit : il quitte les urgences, même si le séjour a été demandé depuis un autre écran. */
export async function leaveForBed(tx: Tx, ctx: RequestContext, stayId: string, at: Date) {
  const stay = await stayRef(tx, stayId);
  const open = await tx.query<VisitRow>(
    `select ${COLUMNS} from emergency.visits where encounter_id = $1 and closed_at is null for update`,
    [stay.encounterId],
  );
  if (!open.rows[0]) return;
  const decided = await tx.query(
    "select 1 from emergency.decisions where encounter_id = $1 and voided_at is null",
    [stay.encounterId],
  );
  if (!decided.rowCount)
    await insertRecord(tx, ctx, "emergency.decisions", {
      encounterId: stay.encounterId,
      outcome: "hospitalized",
      happenedAt: at,
      stayId,
    });
  await closeVisitIn(tx, stay.encounterId, at);
  await leaveQueueIn(tx, stay.encounterId, "done");
  await writeAudit(tx, ctx, {
    action: "emergency.left-for-bed",
    entityType: "encounter",
    entityId: stay.encounterId,
    patientId: open.rows[0].patient_id,
    detail: { stayId },
  });
}

/** Interface pour les autres modules : patient en ce moment aux urgences, et soignants qui l'y ont pris en charge ; sinon `null`. */
export async function currentVisit(
  tx: Tx | Db,
  patientIds: readonly string[],
): Promise<{ caregivers: string[] } | null> {
  const visits = await tx.query<{ encounter_id: string }>(
    "select encounter_id from emergency.visits where patient_id = any($1::uuid[]) and closed_at is null",
    [patientIds],
  );
  if (visits.rows.length === 0) return null;
  const res = await tx.query<{ recorded_by: string }>(
    `select recorded_by from emergency.triages where encounter_id = any($1::uuid[])
     union select recorded_by from emergency.observations where encounter_id = any($1::uuid[]) and voided_at is null
     union select recorded_by from emergency.decisions where encounter_id = any($1::uuid[]) and voided_at is null`,
    [visits.rows.map((v) => v.encounter_id)],
  );
  return { caregivers: res.rows.map((r) => r.recorded_by) };
}
