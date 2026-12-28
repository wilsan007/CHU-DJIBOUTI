import type { RequestContext } from "../../audit/audit.ts";
import { localDate, localDays } from "../../common/time.ts";
import { formatLocal } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { parseCardPayload } from "../identity/card.ts";
import {
  findActiveByIdentifier,
  patientSummaries,
  relatedPatientIds,
  survivingPatient,
} from "../identity/interface.ts";
import { reportIn } from "../quality/incidents.ts";
import {
  auditUnit,
  event,
  lockRequest,
  lockUnit,
  requireClear,
  type RequestRow,
  type UnitRow,
} from "./common.ts";
import type { EndInput, ReactionInput, ScanInput } from "./schemas.ts";
import { transfusionsOf } from "./units.ts";

/**
 * Au lit du patient. Une première personne lit la carte et la poche ; une seconde, avec son propre compte, relit les deux : la
 * transfusion commence alors. Tout refus est tracé : une mauvaise carte lue est un accident évité de peu.
 */

const wrongPatient = (): DomainError =>
  new DomainError("wrong_patient", "ARRÊTEZ : cette poche n'est pas destinée à ce patient.", 409);

async function scanned(tx: Tx, scan: ScanInput) {
  const identifier = parseCardPayload(scan.card);
  if (!identifier)
    throw new DomainError("invalid_card", "Code de carte illisible ou invalide.", 400);
  const patient = await findActiveByIdentifier(tx, identifier);
  if (!patient) throw notFound("Patient");
  const found = await tx.query<{ id: string; status: string; request_id: string | null }>(
    "select id, status, request_id from blood.units where number = $1",
    [scan.unitNumber],
  );
  const at = found.rows[0];
  if (!at) throw notFound("Poche");
  if (!at.request_id)
    throw at.status === "discarded"
      ? new DomainError("unit_discarded", "Cette poche a été éliminée.", 409)
      : new DomainError("unit_not_issued", "Cette poche n'a pas été délivrée.", 409);
  const request = await lockRequest(tx, at.request_id);
  const unit = await lockUnit(tx, at.id);
  if (!(await relatedPatientIds(tx, request.patient_id)).includes(patient.id)) throw wrongPatient();
  return { patient, request, unit };
}

/** Garde la trace d'un refus au lit, dans l'audit et dans l'histoire de la poche, hors de la transaction annulée. */
async function traced<T>(
  db: Db,
  ctx: RequestContext,
  scan: ScanInput,
  action: () => Promise<T>,
): Promise<T> {
  try {
    return await action();
  } catch (error) {
    const e = error as { code?: unknown; detail?: unknown };
    const code = error instanceof DomainError ? error.code : e.code === "CH409" ? e.detail : null;
    if (typeof code === "string") {
      await withTransaction(db, async (tx) => {
        const unit = (
          await tx.query<UnitRow>("select * from blood.units where number = $1", [scan.unitNumber])
        ).rows[0];
        if (unit)
          await event(tx, ctx, {
            kind: "bedside_refused",
            unitId: unit.id,
            requestId: unit.request_id,
            note: code,
          });
        await auditUnit(
          tx,
          ctx,
          "bedside.refused",
          unit ?? { id: scan.unitNumber, number: scan.unitNumber },
          { code },
        );
      });
    }
    throw error;
  }
}

export async function firstCheck(db: Db, ctx: RequestContext, scan: ScanInput) {
  return traced(db, ctx, scan, () =>
    withTransaction(db, async (tx) => {
      const { patient, request, unit } = await scanned(tx, scan);
      await requireClear(tx, unit.id, request.id, "transfuse");
      const known = await tx.query(
        "select 1 from blood.transfusions where unit_id = $1 and cancelled_at is null",
        [unit.id],
      );
      if (known.rowCount)
        throw new DomainError(
          "already_checked",
          "La première vérification est déjà faite : la seconde personne doit confirmer.",
          409,
        );
      const res = await tx.query<{ id: string }>(
        `insert into blood.transfusions (unit_id, request_id, patient_id, verified_by, verified_by_name)
         values ($1, $2, $3, $4, $5) returning id`,
        [unit.id, request.id, patient.id, ctx.user.id, ctx.user.name],
      );
      const id = (res.rows[0] as { id: string }).id;
      await event(tx, ctx, {
        kind: "first_check",
        unitId: unit.id,
        requestId: request.id,
        transfusionId: id,
      });
      await auditUnit(tx, ctx, "bedside.first", unit, { request: request.number }, patient.id);
      return { id };
    }),
  );
}

export async function secondCheck(db: Db, ctx: RequestContext, id: string, scan: ScanInput) {
  return traced(db, ctx, scan, () =>
    withTransaction(db, async (tx) => {
      const { patient, request, unit } = await scanned(tx, scan);
      const row = await lockTransfusion(tx, id);
      if (row.unit_id !== unit.id)
        throw new DomainError(
          "wrong_unit",
          "ARRÊTEZ : ce n'est pas la poche de la première vérification.",
          409,
        );
      if (row.cancelled_at)
        throw new DomainError("check_cancelled", "La première vérification a été annulée.", 409);
      if (row.started_at)
        throw new DomainError("already_started", "Cette transfusion a déjà commencé.", 409);
      if (row.verified_by === ctx.user.id)
        throw new DomainError(
          "same_person",
          "La seconde vérification revient à une autre personne.",
          409,
        );
      await requireClear(tx, unit.id, request.id, "transfuse");
      // La base vérifie tout de nouveau, pose l'heure et marque la poche comme transfusée.
      await tx.query(
        "update blood.transfusions set second_verified_by = $2, second_verified_by_name = $3, started_at = now() where id = $1",
        [id, ctx.user.id, ctx.user.name],
      );
      await event(tx, ctx, {
        kind: "started",
        unitId: unit.id,
        requestId: request.id,
        transfusionId: id,
      });
      await auditUnit(tx, ctx, "bedside.second", unit, { request: request.number }, patient.id);
      return { id, status: "started" };
    }),
  );
}

interface TransfusionRow {
  id: string;
  unit_id: string;
  request_id: string;
  patient_id: string;
  verified_by: string;
  started_at: Date | null;
  ended_at: Date | null;
  cancelled_at: Date | null;
}
async function lockTransfusion(tx: Tx, id: string): Promise<TransfusionRow> {
  const res = await tx.query<TransfusionRow>(
    "select * from blood.transfusions where id = $1 for update",
    [id],
  );
  if (!res.rows[0]) throw notFound("Transfusion");
  return res.rows[0];
}
/** Transfusion verrouillée après sa demande et sa poche, comme partout ailleurs. */
async function lockAll(tx: Tx, id: string) {
  const at = await tx.query<TransfusionRow>("select * from blood.transfusions where id = $1", [id]);
  if (!at.rows[0]) throw notFound("Transfusion");
  const request: RequestRow = await lockRequest(tx, at.rows[0].request_id);
  const unit = await lockUnit(tx, at.rows[0].unit_id);
  return { request, unit, row: await lockTransfusion(tx, id) };
}
const requireStarted = (row: TransfusionRow): void => {
  if (!row.started_at)
    throw new DomainError("not_started", "Cette transfusion n'a pas commencé.", 409);
};
const requireRunning = (row: TransfusionRow): void => {
  requireStarted(row);
  if (row.ended_at)
    throw new DomainError("already_ended", "Cette transfusion est déjà terminée.", 409);
};

export async function cancelCheck(db: Db, ctx: RequestContext, id: string, reason: string) {
  return withTransaction(db, async (tx) => {
    const { row, unit } = await lockAll(tx, id);
    if (row.started_at)
      throw new DomainError("already_started", "Cette transfusion a déjà commencé.", 409);
    if (row.cancelled_at)
      throw new DomainError("check_cancelled", "Cette vérification est déjà annulée.", 409);
    await tx.query(
      `update blood.transfusions set cancelled_at = now(), cancelled_by = $2, cancelled_by_name = $3, cancel_reason = $4 where id = $1`,
      [id, ctx.user.id, ctx.user.name, reason],
    );
    await event(tx, ctx, {
      kind: "check_cancelled",
      unitId: unit.id,
      requestId: row.request_id,
      transfusionId: id,
      note: reason,
    });
    await auditUnit(tx, ctx, "bedside.cancel", unit, {}, row.patient_id);
    return { status: "cancelled" };
  });
}

/** Observation pendant ou après la transfusion. En ajout seul. */
export async function addNote(db: Db, ctx: RequestContext, id: string, note: string) {
  return withTransaction(db, async (tx) => {
    const { row, unit } = await lockAll(tx, id);
    requireStarted(row);
    await event(tx, ctx, {
      kind: "note",
      unitId: unit.id,
      requestId: row.request_id,
      transfusionId: id,
      note,
    });
    await auditUnit(tx, ctx, "bedside.note", unit, {}, row.patient_id);
    return { status: "recorded" };
  });
}

async function finish(
  tx: Tx,
  ctx: RequestContext,
  row: TransfusionRow,
  unit: UnitRow,
  outcome: "complete" | "stopped",
  observations: string | null,
): Promise<void> {
  await tx.query(
    `update blood.transfusions set ended_at = now(), ended_by = $2, ended_by_name = $3, outcome = $4, observations = $5 where id = $1`,
    [row.id, ctx.user.id, ctx.user.name, outcome, observations],
  );
  await event(tx, ctx, {
    kind: outcome === "complete" ? "ended" : "stopped",
    unitId: unit.id,
    requestId: row.request_id,
    transfusionId: row.id,
    note: observations,
  });
}

export async function endTransfusion(db: Db, ctx: RequestContext, id: string, input: EndInput) {
  return withTransaction(db, async (tx) => {
    const { row, unit } = await lockAll(tx, id);
    requireRunning(row);
    await finish(tx, ctx, row, unit, input.outcome, input.observations ?? null);
    await auditUnit(tx, ctx, "bedside.end", unit, { outcome: input.outcome }, row.patient_id);
    return { status: input.outcome };
  });
}

const SIGN_FR: Record<string, string> = {
  fever: "fièvre",
  chills: "frissons",
  rash: "boutons ou rougeurs",
  breathing: "gêne pour respirer",
  pressure: "tension anormale",
  pain: "douleur",
  vomiting: "nausées ou vomissements",
  dark_urine: "urines foncées",
  bleeding: "saignement",
  other: "autre signe",
};

/**
 * Réaction transfusionnelle, pendant ou après. Ouvre une déclaration à la cellule qualité et bloque les autres poches de la demande :
 * tout ou rien, dans la même transaction. Permise même si le module vient d'être éteint.
 */
export async function reportReaction(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: ReactionInput,
) {
  return withTransaction(db, async (tx) => {
    const { row, unit, request } = await lockAll(tx, id);
    requireStarted(row);
    if (row.started_at && Date.parse(input.noticedAt) < row.started_at.getTime() - 60_000)
      throw new DomainError(
        "before_start",
        "La réaction ne peut pas commencer avant la transfusion.",
        409,
      );
    const noticed = new Date(Math.min(Date.parse(input.noticedAt), Date.now()));
    const patient = await survivingPatient(tx, row.patient_id);
    const local = formatLocal(noticed);
    const incident = await reportIn(tx, ctx, {
      kind: "transfusion",
      severity: input.severity,
      departmentCode: request.department_code,
      happenedOn: localDate(noticed),
      happenedAt: local.time,
      description: [
        `Réaction pendant ou après une transfusion. Poche ${unit.number} (don ${unit.donation_number}), demande ${request.number}.`,
        `Signes : ${input.signs.map((s) => SIGN_FR[s]).join(", ")}.`,
        input.description ?? "",
      ]
        .join(" ")
        .trim(),
      immediateAction: input.immediateAction ?? null,
      patientId: patient.id,
    });
    await tx.query(
      `insert into blood.reactions (transfusion_id, noticed_at, signs, severity, description, immediate_action, incident_number,
         recorded_by, recorded_by_name) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        id,
        noticed,
        input.signs,
        input.severity,
        input.description ?? null,
        input.immediateAction ?? null,
        incident.number,
        ctx.user.id,
        ctx.user.name,
      ],
    );
    await event(tx, ctx, {
      kind: "reaction",
      unitId: unit.id,
      requestId: request.id,
      transfusionId: id,
      note: incident.number,
    });
    await event(tx, ctx, { kind: "blocked", requestId: request.id, note: incident.number });
    if (input.stopped && !row.ended_at)
      await finish(tx, ctx, row, unit, "stopped", input.immediateAction ?? null);
    await auditUnit(
      tx,
      ctx,
      "bedside.reaction",
      unit,
      { request: request.number, incident: incident.number },
      row.patient_id,
    );
    return { incidentNumber: incident.number };
  });
}

/** Travail au lit : poches sorties qui attendent, vérifications à confirmer, transfusions en cours ou finies depuis peu. */
export async function bedsideBoard(db: Db) {
  const waiting = await db.query<
    UnitRow & {
      request_number: string;
      patient_id: string;
      stay_id: string | null;
      why: { code: string; message: string } | null;
    }
  >(
    `select u.*, r.number as request_number, r.patient_id, r.stay_id,
       (select json_build_object('code', x.code, 'message', x.message) from blood.refusal(u.id, r.id, 'transfuse') x) as why
     from blood.units u join blood.requests r on r.id = u.request_id
     where u.status = 'issued' and not exists
       (select 1 from blood.transfusions x where x.unit_id = u.id and x.cancelled_at is null)
     order by u.issued_at`,
  );
  const live = await db.query<{ id: string }>(
    `select id from blood.transfusions where cancelled_at is null and (ended_at is null or ended_at > now() - interval '24 hours')`,
  );
  const transfusions = await transfusionsOf(
    db,
    "id",
    live.rows.map((x) => x.id),
  );
  const crossmatches = await crossmatchesOfUnits(db, [
    ...waiting.rows.map((u) => u.id),
    ...transfusions.map((x) => x.unitId),
  ]);
  const people = await patientSummaries(db, [
    ...waiting.rows.map((u) => u.patient_id),
    ...transfusions.map((x) => x.patientId),
  ]);
  const recalled = new Set(
    (
      await db.query<{ id: string }>(
        `select u.id from blood.units u join blood.recalls x on x.donation_number = u.donation_number
          where x.outcome is distinct from 'cleared' and u.id = any($1::uuid[])`,
        [transfusions.map((x) => x.unitId)],
      )
    ).rows.map((r) => r.id),
  );
  const who = (id: string) => {
    const p = people.get(id);
    return p ? { id: p.id, name: p.name, identifier: p.identifier } : null;
  };
  return {
    waiting: waiting.rows.map((u) => ({
      id: u.id,
      number: u.number,
      productCode: u.product_code,
      bloodGroup: u.blood_group,
      expiresOn: u.expires_on,
      requestNumber: u.request_number,
      issuedAt: u.issued_at?.toISOString() ?? null,
      issuedTo: u.issued_to,
      withoutCrossmatch: u.issued_without_crossmatch,
      crossmatch: crossmatches.get(u.id) ?? null,
      patient: who(u.patient_id),
      why: u.why,
    })),
    transfusions: transfusions.map((x) => ({
      ...x,
      patient: who(x.patientId),
      crossmatch: crossmatches.get(x.unitId) ?? null,
      recalled: recalled.has(x.unitId),
    })),
  };
}

/** Dernière épreuve saisie pour chaque poche : l'écran montre ce que le laboratoire a écrit, sans rien en déduire. */
async function crossmatchesOfUnits(db: Db, unitIds: readonly string[]) {
  const res = await db.query<{
    unit_id: string;
    result: string;
    performed_at: Date;
    recorded_by_name: string | null;
  }>(
    `select distinct on (x.unit_id) x.unit_id, x.result, x.performed_at, x.recorded_by_name
       from blood.crossmatches x join blood.units u on u.id = x.unit_id and u.request_id = x.request_id
      where x.unit_id = any($1::uuid[]) and x.voided_at is null order by x.unit_id, x.performed_at desc, x.recorded_at desc`,
    [unitIds],
  );
  return new Map(
    res.rows.map((x) => [
      x.unit_id,
      { result: x.result, performedAt: x.performed_at.toISOString(), by: x.recorded_by_name },
    ]),
  );
}

/** Pour le tableau de bord : poches sorties ce jour-là sans épreuve, en urgence vitale. Un nombre, jamais un patient. */
export async function issuedWithoutCrossmatch(db: Db, day: string): Promise<number> {
  const res = await db.query<{ n: number }>(
    `select count(*)::int as n from blood.events where kind = 'issued_without_crossmatch' and ${localDays("recorded_at", "$1")}`,
    [day],
  );
  return res.rows[0]?.n ?? 0;
}
