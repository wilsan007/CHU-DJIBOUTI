import { scopeArgs, type ExportScope } from "../../common/export.ts";
import type { Tx } from "../../db.ts";

/**
 * Une consultation en brouillon peut encore changer : seules les consultations clôturées sortent. Les textes libres et les
 * examens spécialisés (dont le formulaire de psychiatrie) ne sont jamais fournis.
 */
const CLOSED = "c.status = 'closed'";

export async function exportDiagnoses(tx: Tx, scope: ExportScope) {
  const res = await tx.query<{
    consultation_id: string;
    patient_id: string;
    encounter_id: string;
    closed_at: Date;
    code: string;
    label_fr: string;
  }>(
    `select d.consultation_id, c.patient_id, c.encounter_id, c.closed_at, d.code, d.label_fr
       from clinical.consultation_diagnoses d join clinical.consultations c on c.id = d.consultation_id
      where ${CLOSED} and ($1::uuid[] is null or c.patient_id = any($1)) and ($2::uuid is null or c.id = $2)`,
    scopeArgs(scope),
  );
  return res.rows.map((r) => ({
    consultationId: r.consultation_id,
    patientId: r.patient_id,
    encounterId: r.encounter_id,
    recordedAt: r.closed_at.toISOString(),
    code: r.code,
    label: r.label_fr,
  }));
}

export async function exportConsultationVitals(tx: Tx, scope: ExportScope) {
  const res = await tx.query<{
    id: string;
    patient_id: string;
    encounter_id: string;
    kind: string;
    value: string;
    unit: string;
    measured_at: Date;
  }>(
    `select v.id, c.patient_id, c.encounter_id, v.kind, v.value, v.unit, v.measured_at
       from clinical.vitals v join clinical.consultations c on c.id = v.consultation_id
      where ${CLOSED} and ($1::uuid[] is null or c.patient_id = any($1)) and ($2::bigint is null or v.id = $2)`,
    scopeArgs(scope),
  );
  return res.rows.map((r) => ({
    id: r.id,
    patientId: r.patient_id,
    encounterId: r.encounter_id,
    kind: r.kind,
    value: Number(r.value),
    unit: r.unit,
    observedAt: r.measured_at.toISOString(),
  }));
}

/** Allergies actives ; une allergie « saisie par erreur » n'est pas fournie. */
export async function exportAllergies(tx: Tx, scope: ExportScope) {
  const res = await tx.query<{
    id: string;
    patient_id: string;
    substance_class: string;
    label: string;
    severity: "mild" | "moderate" | "severe" | "unknown";
    recorded_at: Date;
  }>(
    `select id, patient_id, substance_class, label, severity, recorded_at from clinical.allergies
      where status = 'active' and ($1::uuid[] is null or patient_id = any($1)) and ($2::uuid is null or id = $2)`,
    scopeArgs(scope),
  );
  return res.rows.map((r) => ({
    id: r.id,
    patientId: r.patient_id,
    substanceClass: r.substance_class,
    label: r.label,
    severity: r.severity,
    recordedAt: r.recorded_at.toISOString(),
  }));
}

/** Passage de chacune de ces consultations. */
export async function consultationEncounters(
  tx: Tx,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const res = await tx.query<{ id: string; encounter_id: string }>(
    "select id, encounter_id from clinical.consultations where id = any($1::uuid[])",
    [ids],
  );
  return new Map(res.rows.map((r) => [r.id, r.encounter_id]));
}
