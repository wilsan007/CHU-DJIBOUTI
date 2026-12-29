import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { groupBy } from "../../common/group.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { vitalLimits } from "../catalog/clinical.ts";
import { stayRef } from "../hospitalization/service.ts";
import { knownAgeInDays } from "../identity/interface.ts";
import type { RecordInput } from "./schemas.ts";

export interface NursingVital {
  kind: string;
  value: number;
  unit: string;
  unusual: boolean;
}
export interface NursingRecord {
  id: string;
  note: string | null;
  vitals: NursingVital[];
  observedAt: string;
  recordedAt: string;
  recordedBy: { id: string; name: string | null };
  corrects: string | null;
  correctionReason: string | null;
  /** Remplacé par une correction : à afficher barré, jamais à cacher. */
  superseded: boolean;
}

interface Row {
  id: string;
  note: string | null;
  observed_at: Date;
  recorded_at: Date;
  recorded_by: string;
  recorded_by_name: string | null;
  corrects: string | null;
  correction_reason: string | null;
  superseded: boolean;
}

/** Contrôle les constantes selon l'âge du patient : impossible = refus ; inhabituelle = confirmation demandée une fois pour toutes. */
export async function checkVitals(
  tx: Tx,
  input: Pick<RecordInput, "vitals" | "confirm">,
  measured: { patientId: string; at: Date },
): Promise<NursingVital[]> {
  // L'âge compte au moment de la mesure, pas au moment où elle est écrite.
  const age = await knownAgeInDays(tx, measured.patientId, measured.at);
  const limits = await vitalLimits(tx, age);
  if (new Set(input.vitals.map((v) => v.kind)).size !== input.vitals.length)
    throw new DomainError("duplicate_vital", "Une constante est saisie deux fois.", 400);
  const vitals = input.vitals.map((v): NursingVital => {
    const l = limits.get(v.kind);
    if (!l) throw new DomainError("unknown_vital", `Constante inconnue : ${v.kind}.`, 400);
    if (v.value < l.hardMin || v.value > l.hardMax)
      throw new DomainError(
        "vital_impossible",
        `Valeur impossible pour cette constante (${l.hardMin} à ${l.hardMax} ${l.unit}).`,
        400,
        { kind: v.kind, limits: l },
      );
    return { ...v, unit: l.unit, unusual: v.value < l.warnMin || v.value > l.warnMax };
  });
  const unusual = vitals.filter((v) => v.unusual).map((v) => v.kind);
  if (unusual.length > 0 && !input.confirm)
    throw new DomainError(
      "value_needs_confirmation",
      "Valeur inhabituelle : vérifiez la mesure puis confirmez.",
      409,
      { kinds: unusual, limits: unusual.map((k) => limits.get(k)) },
    );
  return vitals;
}

export async function addRecord(
  db: Db,
  ctx: RequestContext,
  stayId: string,
  input: RecordInput,
): Promise<NursingRecord> {
  return withTransaction(db, (tx) => addRecordIn(tx, ctx, stayId, input));
}

/** Même chose dans la transaction de l'appelant (ressaisie après une panne). */
export async function addRecordIn(
  tx: Tx,
  ctx: RequestContext,
  stayId: string,
  input: RecordInput,
): Promise<NursingRecord> {
  {
    const stay = await stayRef(tx, stayId);
    if (stay.status !== "admitted" && stay.status !== "discharge_pending")
      throw new DomainError("stay_not_admitted", "Ce patient n'est pas hospitalisé.", 409);
    const observedAt = input.observedAt ? new Date(input.observedAt) : new Date();
    // Cinq minutes de tolérance : l'horloge d'un poste n'est jamais exactement celle du serveur.
    if (observedAt.getTime() > Date.now() + 5 * 60_000)
      throw new DomainError("observed_in_future", "L'heure du soin est dans le futur.", 400);
    if (stay.admittedAt && observedAt < stay.admittedAt)
      throw new DomainError(
        "observed_before_stay",
        "L'heure du soin précède l'entrée au lit.",
        400,
      );
    if (input.corrects) {
      const old = await tx.query("select 1 from nursing.records where id = $1 and stay_id = $2", [
        input.corrects,
        stayId,
      ]);
      if (!old.rowCount) throw notFound("Relevé");
      const twice = await tx.query("select 1 from nursing.records where corrects = $1", [
        input.corrects,
      ]);
      if (twice.rowCount)
        throw new DomainError("already_corrected", "Ce relevé a déjà été corrigé.", 409);
    }
    const vitals = await checkVitals(tx, input, { patientId: stay.patientId, at: observedAt });
    const res = await tx.query<Row>(
      `insert into nursing.records
         (stay_id, patient_id, note, observed_at, recorded_by, recorded_by_name, corrects, correction_reason)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning *, false as superseded`,
      [
        stayId,
        stay.patientId,
        input.note ?? null,
        observedAt,
        ctx.user.id,
        ctx.user.name,
        input.corrects ?? null,
        input.correctionReason ?? null,
      ],
    );
    const row = res.rows[0] as Row;
    for (const v of vitals)
      await tx.query(
        "insert into nursing.vitals (record_id, kind, value, unit, confirmed_unusual) values ($1, $2, $3, $4, $5)",
        [row.id, v.kind, v.value, v.unit, v.unusual],
      );
    // L'audit dit qui a fait quoi, jamais le contenu médical.
    await writeAudit(tx, ctx, {
      action: input.corrects ? "nursing.correct" : "nursing.record",
      entityType: "stay",
      entityId: stayId,
      patientId: stay.patientId,
      detail: { recordId: row.id, kinds: vitals.map((v) => v.kind) },
    });
    return toRecord(row, vitals);
  }
}

const toRecord = (r: Row, vitals: NursingVital[]): NursingRecord => ({
  id: r.id,
  note: r.note,
  vitals,
  observedAt: r.observed_at.toISOString(),
  recordedAt: r.recorded_at.toISOString(),
  recordedBy: { id: r.recorded_by, name: r.recorded_by_name },
  corrects: r.corrects,
  correctionReason: r.correction_reason,
  superseded: r.superseded,
});

/** Relevés d'un séjour, tous ou entre deux instants (feuille de 24 heures) : deux requêtes, quel que soit leur nombre. */
export async function recordsOf(
  tx: Tx | Db,
  stayId: string,
  window?: { from: Date; to: Date },
): Promise<NursingRecord[]> {
  const rows = await tx.query<Row>(
    `select r.*, exists (select 1 from nursing.records c where c.corrects = r.id) as superseded
       from nursing.records r
      where r.stay_id = $1 and ($2::timestamptz is null or (r.observed_at >= $2 and r.observed_at < $3))
      order by r.observed_at desc, r.recorded_at desc limit $4`,
    [stayId, window?.from ?? null, window?.to ?? null, window ? 5000 : 500],
  );
  // Une seule requête pour toutes les constantes : la base peut être distante.
  const vitals = await tx.query<{
    record_id: string;
    kind: string;
    value: string;
    unit: string;
    confirmed_unusual: boolean;
  }>(
    "select record_id, kind, value, unit, confirmed_unusual from nursing.vitals where record_id = any($1::uuid[]) order by kind",
    [rows.rows.map((r) => r.id)],
  );
  const byRecord = groupBy(vitals.rows, (v) => v.record_id);
  return rows.rows.map((r) =>
    toRecord(
      r,
      (byRecord.get(r.id) ?? []).map((v) => ({
        kind: v.kind,
        value: Number(v.value),
        unit: v.unit,
        unusual: v.confirmed_unusual,
      })),
    ),
  );
}

export async function listRecords(
  db: Db,
  ctx: RequestContext,
  stayId: string,
): Promise<NursingRecord[]> {
  return withTransaction(db, async (tx) => {
    const stay = await stayRef(tx, stayId);
    const records = await recordsOf(tx, stayId);
    await writeAudit(tx, ctx, {
      action: "nursing.read",
      entityType: "stay",
      entityId: stayId,
      patientId: stay.patientId,
    });
    return records;
  });
}

/** Interface pour les fiches de secours : dernière valeur de chaque constante, par séjour. L'appelant trace la lecture. */
export async function lastVitals(tx: Tx | Db, stayIds: readonly string[]) {
  const res = await tx.query<{
    stay_id: string;
    kind: string;
    value: string;
    unusual: boolean;
    observed_at: Date;
  }>(
    `select distinct on (r.stay_id, v.kind) r.stay_id, v.kind, v.value, v.confirmed_unusual as unusual, r.observed_at
       from nursing.records r join nursing.vitals v on v.record_id = r.id
      where r.stay_id = any($1::uuid[]) and not exists (select 1 from nursing.records c where c.corrects = r.id)
      order by r.stay_id, v.kind, r.observed_at desc, r.recorded_at desc`,
    [stayIds],
  );
  return groupBy(
    res.rows.map((r) => ({
      stayId: r.stay_id,
      kind: r.kind,
      value: Number(r.value),
      unusual: r.unusual,
      observedAt: r.observed_at,
    })),
    (v) => v.stayId,
  );
}
