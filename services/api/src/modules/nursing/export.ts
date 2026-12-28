import { scopeArgs, type ExportScope } from "../../common/export.ts";
import type { Tx } from "../../db.ts";

/** Constantes relevées pendant un séjour (sans les transmissions) ; un relevé corrigé laisse la place à sa correction. */
export async function exportNursingVitals(tx: Tx, scope: ExportScope) {
  const res = await tx.query<{
    record_id: string;
    patient_id: string;
    stay_id: string;
    kind: string;
    value: string;
    unit: string;
    observed_at: Date;
  }>(
    `select v.record_id, r.patient_id, r.stay_id, v.kind, v.value, v.unit, r.observed_at
       from nursing.vitals v join nursing.records r on r.id = v.record_id
      where not exists (select 1 from nursing.records c where c.corrects = r.id)
        and ($1::uuid[] is null or r.patient_id = any($1)) and ($2::uuid is null or r.id = $2)`,
    scopeArgs(scope),
  );
  return res.rows.map((r) => ({
    recordId: r.record_id,
    patientId: r.patient_id,
    stayId: r.stay_id,
    kind: r.kind,
    value: Number(r.value),
    unit: r.unit,
    observedAt: r.observed_at.toISOString(),
  }));
}
