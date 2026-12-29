import { scopeArgs, type ExportScope } from "../../common/export.ts";
import type { Tx } from "../../db.ts";
import type { Flag } from "./service.ts";

const num = (v: string | null): number | null => (v === null ? null : Number(v));

/**
 * Résultats VALIDÉS par un biologiste, et eux seuls. La règle d'accès aux analyses (D-18, `access.ts`) vise des soignants : un
 * compte d'échange n'est ni prescripteur ni en charge du patient. L'export ne les demande donc que si le CHU l'a autorisé.
 */
export async function exportValidatedResults(tx: Tx, scope: ExportScope) {
  const res = await tx.query<{
    id: string;
    patient_id: string;
    order_id: string;
    test_code: string;
    loinc: string;
    label_fr: string;
    value_numeric: string | null;
    value_text: string | null;
    unit: string | null;
    flag: Flag;
    ref_low: string | null;
    ref_high: string | null;
    collected_at: Date;
    bio_at: Date;
  }>(
    `select r.id, q.patient_id, q.order_id, r.test_code, t.loinc, t.label_fr, r.value_numeric, r.value_text, r.unit, r.flag,
            r.ref_low, r.ref_high, s.collected_at, r.bio_at
       from lab.results r join lab.specimens s on s.id = r.specimen_id
       join lab.requests q on q.id = s.request_id join lab.tests t on t.code = r.test_code
      where r.status = 'validated' and ($1::uuid[] is null or q.patient_id = any($1)) and ($2::bigint is null or r.id = $2)`,
    scopeArgs(scope),
  );
  return res.rows.map((r) => ({
    id: r.id,
    patientId: r.patient_id,
    orderId: r.order_id,
    testCode: r.test_code,
    loinc: r.loinc,
    label: r.label_fr,
    value: r.value_numeric === null ? (r.value_text as string) : Number(r.value_numeric),
    unit: r.unit,
    flag: r.flag,
    refLow: num(r.ref_low),
    refHigh: num(r.ref_high),
    collectedAt: r.collected_at.toISOString(),
    validatedAt: r.bio_at.toISOString(),
  }));
}
export type ExportedResult = Awaited<ReturnType<typeof exportValidatedResults>>[number];

/** Demandes d'analyses ayant au moins un résultat validé, avec les identifiants de ces seuls résultats. */
export async function exportLabReports(tx: Tx, scope: ExportScope) {
  const res = await tx.query<{
    id: string;
    number: string;
    patient_id: string;
    order_id: string;
    status: string;
    created_at: Date;
    result_ids: string[];
    issued_at: Date;
  }>(
    `select q.id, q.number, q.patient_id, q.order_id, q.status, q.created_at,
            array_agg(r.id::text order by r.id) as result_ids, max(r.bio_at) as issued_at
       from lab.requests q join lab.specimens s on s.request_id = q.id
       join lab.results r on r.specimen_id = s.id and r.status = 'validated'
      where ($1::uuid[] is null or q.patient_id = any($1)) and ($2::uuid is null or q.id = $2)
      group by q.id`,
    scopeArgs(scope),
  );
  return res.rows.map((r) => ({
    id: r.id,
    number: r.number,
    patientId: r.patient_id,
    orderId: r.order_id,
    complete: r.status === "completed",
    createdAt: r.created_at.toISOString(),
    issuedAt: r.issued_at.toISOString(),
    resultIds: r.result_ids,
  }));
}
export type ExportedLabReport = Awaited<ReturnType<typeof exportLabReports>>[number];
