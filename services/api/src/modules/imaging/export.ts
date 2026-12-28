import { scopeArgs, type ExportScope } from "../../common/export.ts";
import type { Tx } from "../../db.ts";

/** Examens d'imagerie rendus, avec la dernière version du compte rendu ; jamais les images. */
export async function exportImagingReports(tx: Tx, scope: ExportScope) {
  const res = await tx.query<{
    id: string;
    number: string;
    patient_id: string;
    order_id: string;
    act_code: string;
    label_fr: string;
    created_at: Date;
    performed_at: Date | null;
    version: number;
    findings: string;
    conclusion: string;
    reported_at: Date;
  }>(
    `select distinct on (q.id) q.id, q.number, q.patient_id, q.order_id, q.act_code, q.label_fr, q.created_at, q.performed_at,
            r.version, r.findings, r.conclusion, r.reported_at
       from imaging.requests q join imaging.reports r on r.request_id = q.id
      where q.status = 'reported' and ($1::uuid[] is null or q.patient_id = any($1)) and ($2::uuid is null or q.id = $2)
      order by q.id, r.version desc`,
    scopeArgs(scope),
  );
  return res.rows.map((r) => ({
    id: r.id,
    number: r.number,
    patientId: r.patient_id,
    orderId: r.order_id,
    actCode: r.act_code,
    label: r.label_fr,
    createdAt: r.created_at.toISOString(),
    performedAt: r.performed_at?.toISOString() ?? null,
    version: r.version,
    findings: r.findings,
    conclusion: r.conclusion,
    reportedAt: r.reported_at.toISOString(),
  }));
}
export type ExportedImagingReport = Awaited<ReturnType<typeof exportImagingReports>>[number];
