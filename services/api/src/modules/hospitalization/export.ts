import { scopeArgs, type ExportScope } from "../../common/export.ts";
import { groupBy } from "../../common/group.ts";
import type { Tx } from "../../db.ts";
import type { Stay } from "./service.ts";

/** Séjours du patient, sans facture ni motif de sortie. */
export async function exportStays(tx: Tx, scope: ExportScope) {
  const res = await tx.query<{
    id: string;
    number: string;
    patient_id: string;
    encounter_id: string;
    status: Stay["status"];
    created_at: Date;
    admitted_at: Date | null;
    exited_at: Date | null;
  }>(
    `select id, number, patient_id, encounter_id, status, created_at, admitted_at, exited_at from hosp.stays
      where ($1::uuid[] is null or patient_id = any($1)) and ($2::uuid is null or id = $2)`,
    scopeArgs(scope),
  );
  return res.rows.map((r) => ({
    id: r.id,
    number: r.number,
    patientId: r.patient_id,
    encounterId: r.encounter_id,
    status: r.status,
    createdAt: r.created_at.toISOString(),
    admittedAt: r.admitted_at?.toISOString() ?? null,
    exitedAt: r.exited_at?.toISOString() ?? null,
  }));
}

/** Passage auquel se rattache chacun de ces séjours. */
export async function stayEncounters(
  tx: Tx,
  stayIds: readonly string[],
): Promise<Map<string, string>> {
  const res = await tx.query<{ id: string; encounter_id: string }>(
    "select id, encounter_id from hosp.stays where id = any($1::uuid[])",
    [stayIds],
  );
  return new Map(res.rows.map((r) => [r.id, r.encounter_id]));
}

/** Unités où le patient a eu un lit pendant ces passages, changements de lit compris. */
export async function encounterWards(
  tx: Tx,
  encounterIds: readonly string[],
): Promise<Map<string, string[]>> {
  const res = await tx.query<{ encounter_id: string; ward: string }>(
    `with mine as (select id, encounter_id, bed_code from hosp.stays where encounter_id = any($1::uuid[])),
     places(encounter_id, bed_code) as (
       select encounter_id, bed_code from mine
       union select mine.encounter_id, m.from_bed from mine join hosp.bed_moves m on m.stay_id = mine.id
       union select mine.encounter_id, m.to_bed from mine join hosp.bed_moves m on m.stay_id = mine.id)
     select distinct p.encounter_id, b.ward from places p join hosp.beds b on b.code = p.bed_code`,
    [encounterIds],
  );
  return new Map(
    [...groupBy(res.rows, (r) => r.encounter_id)].map(([id, rows]) => [
      id,
      rows.map((r) => r.ward),
    ]),
  );
}
