import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { withTransaction, type Db } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { normalizeName, phoneDigits } from "./normalize.ts";
import type { CorrectPatientInput } from "./schemas.ts";
import { fetchByRef } from "./service.ts";
import { PATIENT_COLUMNS, toPatient, type Patient, type PatientRow } from "./types.ts";

/**
 * Corrige une identité mal saisie ou un téléphone changé. L'ancienne valeur est gardée. Un dossier provisoire ne se
 * corrige pas ainsi : on le rattache au vrai dossier.
 */
export async function correctPatient(
  db: Db,
  ctx: RequestContext,
  ref: string,
  input: CorrectPatientInput,
): Promise<Patient> {
  return withTransaction(db, async (tx) => {
    const row = await fetchByRef(tx, ref, true);
    if (!row) throw notFound("Patient");
    if (row.status === "merged")
      throw new DomainError("patient_merged", "Ce dossier a été fusionné.", 409, {
        survivorId: row.merged_into,
      });
    if (row.kind !== "regular")
      throw new DomainError(
        "provisional_patient",
        "Un dossier provisoire se rattache au vrai dossier : il ne se corrige pas.",
        409,
      );
    const digits = input.phone === null ? null : phoneDigits(input.phone);
    if (digits !== null && digits.length < 3)
      throw new DomainError("validation_error", "Numéro de téléphone invalide.", 400);
    const next = {
      given_name: input.givenName,
      family_name: input.familyName,
      sex: input.sex,
      birth_date: input.birthDate,
      age_estimated: input.ageEstimated,
      phone: input.phone,
    };
    const before = Object.fromEntries(
      (Object.keys(next) as (keyof typeof next)[])
        .filter((k) => next[k] !== row[k])
        .map((k) => [k, row[k]]),
    );
    const fields = Object.keys(before);
    if (fields.length === 0)
      throw new DomainError("nothing_changed", "Rien n'a changé dans l'identité.", 409);
    const renamed = "given_name" in before || "family_name" in before;
    const res = await tx.query<PatientRow>(
      `update identity.patients set given_name = $2, family_name = $3, sex = $4, birth_date = $5, age_estimated = $6,
              phone = $7, phone_digits = $8, name_norm = $9, name_provisional = name_provisional and not $10,
              updated_at = now()
        where id = $1 returning ${PATIENT_COLUMNS}`,
      [
        row.id,
        next.given_name,
        next.family_name,
        next.sex,
        next.birth_date,
        next.age_estimated,
        next.phone,
        digits,
        normalizeName(next.given_name, next.family_name),
        renamed,
      ],
    );
    await tx.query(
      `insert into identity.corrections (patient_id, before, reason, created_by, created_by_name)
       values ($1, $2, $3, $4, $5)`,
      [row.id, JSON.stringify(before), input.reason, ctx.user.id, ctx.user.name],
    );
    // Le journal dit quels champs ont changé ; les anciennes valeurs restent dans le module identité.
    await writeAudit(tx, ctx, {
      action: "patient.correct",
      entityType: "patient",
      entityId: row.id,
      patientId: row.id,
      detail: { fields },
    });
    return toPatient(res.rows[0] as PatientRow);
  });
}

export async function listCorrections(db: Db, ref: string) {
  const row = await fetchByRef(db, ref);
  if (!row) throw notFound("Patient");
  const res = await db.query<{
    before: Record<string, string | boolean | null>;
    reason: string;
    created_by_name: string | null;
    created_at: Date;
  }>(
    `select before, reason, created_by_name, created_at from identity.corrections
      where patient_id = $1 order by id desc limit 50`,
    [row.id],
  );
  return res.rows.map((r) => ({
    before: r.before,
    reason: r.reason,
    byName: r.created_by_name,
    at: r.created_at.toISOString(),
  }));
}
