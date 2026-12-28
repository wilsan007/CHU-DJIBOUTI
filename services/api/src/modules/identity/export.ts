import type { Tx } from "../../db.ts";
import { relatedPatientIds, requirePatientFile, type PatientSummary } from "./interface.ts";

export interface ExportedPatient {
  patient: PatientSummary;
  /** Dossiers fusionnés dans celui-ci. */
  merged: { id: string; identifier: string }[];
}

/** Dossier conservé et ceux qu'il remplace, quel que soit celui des deux qu'on demande. 404 si inconnu. */
export async function exportPatient(tx: Tx, id: string): Promise<ExportedPatient> {
  const [root, ...others] = await relatedPatientIds(tx, id);
  const patient = await requirePatientFile(tx, root ?? id);
  const merged = await tx.query<{ id: string; identifier: string }>(
    "select id, identifier from identity.patients where id = any($1::uuid[]) order by identifier",
    [others],
  );
  return { patient, merged: merged.rows };
}
