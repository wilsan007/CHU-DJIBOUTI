import { scopeArgs, type ExportScope } from "../../common/export.ts";
import type { Tx } from "../../db.ts";

/** Constantes relevées aux urgences, sans les notes, le tri ni la décision ; un relevé annulé n'est pas fourni. */
export async function exportEmergencyVitals(tx: Tx, scope: ExportScope) {
  const res = await tx.query<{
    observation_id: string;
    patient_id: string;
    encounter_id: string;
    kind: string;
    value: string;
    unit: string;
    observed_at: Date;
  }>(
    `select m.observation_id, v.patient_id, o.encounter_id, m.kind, m.value, m.unit, o.observed_at
       from emergency.observation_vitals m
       join emergency.observations o on o.id = m.observation_id
       join emergency.visits v on v.encounter_id = o.encounter_id
      where o.voided_at is null
        and ($1::uuid[] is null or v.patient_id = any($1)) and ($2::uuid is null or o.id = $2)`,
    scopeArgs(scope),
  );
  return res.rows.map((r) => ({
    recordId: r.observation_id,
    patientId: r.patient_id,
    encounterId: r.encounter_id,
    kind: r.kind,
    value: Number(r.value),
    unit: r.unit,
    observedAt: r.observed_at.toISOString(),
  }));
}
