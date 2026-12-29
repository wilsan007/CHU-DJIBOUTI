import { scopeArgs, type ExportScope } from "../../common/export.ts";
import type { Tx } from "../../db.ts";
import type { Route } from "../prescriptions/service.ts";

/** Médicaments prescrits pendant un séjour ; ni les soins, ni les prises, ni le motif d'arrêt. */
export async function exportStayMedications(tx: Tx, scope: ExportScope) {
  const res = await tx.query<{
    id: string;
    patient_id: string;
    stay_id: string;
    drug_code: string;
    label: string;
    dose: string;
    route: Route;
    times: string[];
    as_needed: boolean;
    instructions: string | null;
    starts_at: Date;
    ends_at: Date | null;
    prescribed_at: Date;
    stopped_at: Date | null;
  }>(
    `select id, patient_id, stay_id, drug_code, label, dose, route, times, as_needed, instructions, starts_at, ends_at,
            prescribed_at, stopped_at
       from inpatient.treatment_orders
      where kind = 'medication' and ($1::uuid[] is null or patient_id = any($1)) and ($2::uuid is null or id = $2)`,
    scopeArgs(scope),
  );
  return res.rows.map((r) => ({
    id: r.id,
    patientId: r.patient_id,
    stayId: r.stay_id,
    drugCode: r.drug_code,
    label: r.label,
    dose: Number(r.dose),
    route: r.route,
    times: r.times,
    asNeeded: r.as_needed,
    instructions: r.instructions,
    startsAt: r.starts_at.toISOString(),
    endsAt: r.ends_at?.toISOString() ?? null,
    prescribedAt: r.prescribed_at.toISOString(),
    stopped: r.stopped_at !== null,
  }));
}
export type ExportedMedication = Awaited<ReturnType<typeof exportStayMedications>>[number];
