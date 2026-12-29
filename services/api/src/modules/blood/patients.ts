import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import {
  relatedPatientIds,
  requireActivePatient,
  survivingPatient,
} from "../identity/interface.ts";
import { requireOn } from "./common.ts";
import type { BloodGroup } from "./groups.ts";
import { requestRows } from "./requests.ts";
import type { GroupInput } from "./schemas.ts";
import { transfusionsOf } from "./units.ts";

/** Groupe sanguin d'un patient (deux déterminations, deux personnes, deux prélèvements) et dossier transfusionnel. */

export interface PatientGroup {
  status: "none" | "partial" | "discordant" | "confirmed";
  bloodGroup: BloodGroup | null;
}
export async function patientGroup(tx: Tx | Db, patientId: string): Promise<PatientGroup> {
  const res = await tx.query<{ status: PatientGroup["status"]; blood_group: BloodGroup | null }>(
    "select status, blood_group from blood.patient_group($1)",
    [patientId],
  );
  return {
    status: res.rows[0]?.status ?? "none",
    bloodGroup: res.rows[0]?.blood_group ?? null,
  };
}

export async function addGroup(db: Db, ctx: RequestContext, patientId: string, input: GroupInput) {
  return withTransaction(db, async (tx) => {
    await requireOn(tx);
    const patient = await requireActivePatient(tx, patientId);
    const res = await tx.query<{ id: string }>(
      `insert into blood.patient_groups (patient_id, blood_group, sample_ref, determined_by, determined_by_name)
       values ($1, $2, $3, $4, $5) returning id`,
      [patient.id, input.bloodGroup, input.sampleRef, ctx.user.id, ctx.user.name],
    );
    const id = (res.rows[0] as { id: string }).id;
    await writeAudit(tx, ctx, {
      action: "blood.group.add",
      entityType: "blood_group",
      entityId: id,
      patientId: patient.id,
    });
    return { id, ...(await patientGroup(tx, patient.id)) };
  });
}

/** Détermination fausse (tube ou patient confondu) : annulée par le biologiste, elle reste lisible. */
export async function voidGroup(db: Db, ctx: RequestContext, id: string, reason: string) {
  return withTransaction(db, async (tx) => {
    const row = (
      await tx.query<{ patient_id: string; voided_at: Date | null }>(
        "select patient_id, voided_at from blood.patient_groups where id = $1 for update",
        [id],
      )
    ).rows[0];
    if (!row) throw notFound("Détermination");
    if (row.voided_at)
      throw new DomainError("already_voided", "Cette détermination est déjà annulée.", 409);
    await tx.query(
      `update blood.patient_groups set voided_at = now(), voided_by = $2, voided_by_name = $3, void_reason = $4 where id = $1`,
      [id, ctx.user.id, ctx.user.name, reason],
    );
    await writeAudit(tx, ctx, {
      action: "blood.group.void",
      entityType: "blood_group",
      entityId: id,
      patientId: row.patient_id,
    });
    return patientGroup(tx, row.patient_id);
  });
}

/** Du patient à ses poches : groupe, demandes, transfusions et réactions, dossiers fusionnés compris. Lecture tracée. */
export async function patientRecord(db: Db, ctx: RequestContext, patientId: string) {
  const patient = await survivingPatient(db, patientId);
  const ids = await relatedPatientIds(db, patient.id);
  const group = await patientGroup(db, patient.id);
  const rows = await db.query<{
    id: string;
    blood_group: BloodGroup;
    sample_ref: string;
    determined_by_name: string | null;
    determined_at: Date;
    void_reason: string | null;
  }>(
    "select * from blood.patient_groups where patient_id = any($1::uuid[]) order by determined_at",
    [ids],
  );
  await writeAudit(db, ctx, {
    action: "blood.patient.read",
    entityType: "patient",
    entityId: patient.id,
    patientId: patient.id,
  });
  return {
    patient,
    group,
    determinations: rows.rows.map((r) => ({
      id: r.id,
      // Une seule détermination : sa valeur reste cachée, la seconde personne ne doit pas la connaître.
      bloodGroup: group.status === "partial" && !r.void_reason ? null : r.blood_group,
      sampleRef: r.sample_ref,
      by: r.determined_by_name,
      at: r.determined_at.toISOString(),
      voidReason: r.void_reason,
    })),
    requests: await requestRows(db, { patientIds: ids }),
    transfusions: await transfusionsOf(db, "patient_id", ids),
  };
}
