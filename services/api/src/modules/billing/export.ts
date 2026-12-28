import { scopeArgs, type ExportScope } from "../../common/export.ts";
import type { Tx } from "../../db.ts";

/** Passages du patient, sans payeur ni montant. */
export async function exportEncounters(tx: Tx, scope: ExportScope) {
  const res = await tx.query<{
    id: string;
    patient_id: string;
    department_code: string;
    status: "open" | "closed";
    opened_at: Date;
    closed_at: Date | null;
  }>(
    `select id, patient_id, department_code, status, opened_at, closed_at from billing.encounters
      where ($1::uuid[] is null or patient_id = any($1)) and ($2::uuid is null or id = $2)`,
    scopeArgs(scope),
  );
  return res.rows.map((r) => ({
    id: r.id,
    patientId: r.patient_id,
    departmentCode: r.department_code,
    status: r.status,
    openedAt: r.opened_at.toISOString(),
    closedAt: r.closed_at?.toISOString() ?? null,
  }));
}

/** Service de chacun de ces passages. */
export async function encounterDepartments(
  tx: Tx,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const res = await tx.query<{ id: string; department_code: string }>(
    "select id, department_code from billing.encounters where id = any($1::uuid[])",
    [ids],
  );
  return new Map(res.rows.map((r) => [r.id, r.department_code]));
}
