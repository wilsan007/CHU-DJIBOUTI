import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { withTransaction, type Db } from "../../db.ts";
import { DomainError } from "../../errors.ts";

/** Automates : correspondance entre leurs codes et nos analyses, et journal de ce qu'ils envoient. */

export async function listAnalyzers(db: Db) {
  const res = await db.query<{
    analyzer: string;
    mappings: number;
    last_at: Date | null;
    refused: number;
  }>(
    `with names as (select analyzer from lab.analyzer_mappings union select analyzer from lab.analyzer_messages)
     select n.analyzer,
            (select count(*)::int from lab.analyzer_mappings m where m.analyzer = n.analyzer) as mappings,
            (select max(received_at) from lab.analyzer_messages j where j.analyzer = n.analyzer) as last_at,
            (select coalesce(sum(jsonb_array_length(rejected)), 0)::int from lab.analyzer_messages j
              where j.analyzer = n.analyzer and j.received_at > now() - interval '7 days') as refused
       from names n order by n.analyzer`,
  );
  return res.rows.map((r) => ({
    analyzer: r.analyzer,
    mappings: r.mappings,
    lastMessageAt: r.last_at?.toISOString() ?? null,
    refusedThisWeek: r.refused,
  }));
}

export async function analyzerMessages(db: Db, analyzer: string) {
  const res = await db.query<{
    id: string;
    specimen_number: string | null;
    accepted: number;
    rejected: { code: string; reason: string }[];
    received_at: Date;
  }>(
    `select id, specimen_number, accepted, rejected, received_at from lab.analyzer_messages
      where analyzer = $1 order by received_at desc, id desc limit 50`,
    [analyzer],
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    specimen: r.specimen_number,
    accepted: r.accepted,
    rejected: r.rejected,
    receivedAt: r.received_at.toISOString(),
  }));
}

export async function analyzerMappings(db: Db, analyzer: string) {
  const res = await db.query<{ analyzer_code: string; test_code: string }>(
    "select analyzer_code, test_code from lab.analyzer_mappings where analyzer = $1 order by analyzer_code",
    [analyzer],
  );
  return res.rows.map((r) => ({ analyzerCode: r.analyzer_code, testCode: r.test_code }));
}

export async function setAnalyzerMappings(
  db: Db,
  ctx: RequestContext,
  analyzer: string,
  mappings: { analyzerCode: string; testCode: string }[],
) {
  const codes = mappings.map((m) => m.analyzerCode);
  const twice = codes.find((c, i) => codes.indexOf(c) !== i);
  if (twice)
    throw new DomainError(
      "duplicate_code",
      `Le code « ${twice} » est relié deux fois : un code ne désigne qu'une analyse.`,
      400,
    );
  return withTransaction(db, async (tx) => {
    for (const m of mappings) {
      const t = await tx.query("select 1 from lab.tests where code = $1", [m.testCode]);
      if (!t.rowCount)
        throw new DomainError("unknown_test", `Analyse inconnue : ${m.testCode}`, 400);
    }
    await tx.query("delete from lab.analyzer_mappings where analyzer = $1", [analyzer]);
    for (const m of mappings)
      await tx.query(
        "insert into lab.analyzer_mappings (analyzer, analyzer_code, test_code) values ($1, $2, $3)",
        [analyzer, m.analyzerCode, m.testCode],
      );
    await writeAudit(tx, ctx, {
      action: "lab.analyzer.mappings",
      entityType: "analyzer",
      entityId: analyzer,
      detail: { mappings },
    });
    return { analyzer, mappings: mappings.length };
  });
}
