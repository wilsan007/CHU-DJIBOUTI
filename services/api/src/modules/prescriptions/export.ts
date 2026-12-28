import { scopeArgs, type ExportScope } from "../../common/export.ts";
import type { Tx } from "../../db.ts";
import type { Prescription, Route } from "./service.ts";

/** Lignes d'ordonnances signées, sans justification d'alerte ni motif d'annulation. */
export async function exportPrescriptionLines(tx: Tx, scope: ExportScope) {
  const res = await tx.query<{
    prescription_id: string;
    line_no: number;
    number: string;
    patient_id: string;
    consultation_id: string;
    status: Prescription["status"];
    signed_at: Date;
    drug_code: string;
    dci: string;
    form: string;
    strength: string;
    dose: string;
    per_day: number;
    days: number;
    route: Route;
    quantity: number;
  }>(
    `select l.prescription_id, l.line_no, p.number, p.patient_id, p.consultation_id, p.status, p.signed_at,
            l.drug_code, l.dci, l.form, l.strength, l.dose, l.per_day, l.days, l.route, l.quantity
       from prescriptions.lines l join prescriptions.prescriptions p on p.id = l.prescription_id
      where ($1::uuid[] is null or p.patient_id = any($1)) and ($2::uuid is null or p.id = $2)`,
    scopeArgs(scope),
  );
  return res.rows.map((r) => ({
    prescriptionId: r.prescription_id,
    lineNo: r.line_no,
    number: r.number,
    patientId: r.patient_id,
    consultationId: r.consultation_id,
    status: r.status,
    signedAt: r.signed_at.toISOString(),
    drugCode: r.drug_code,
    dci: r.dci,
    form: r.form,
    strength: r.strength,
    dose: Number(r.dose),
    perDay: r.per_day,
    days: r.days,
    route: r.route,
    quantity: r.quantity,
  }));
}
export type ExportedLine = Awaited<ReturnType<typeof exportPrescriptionLines>>[number];
