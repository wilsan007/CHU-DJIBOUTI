import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { groupBy } from "../../common/group.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { activeUsersWith } from "../admin/service.ts";
import { setting } from "./service.ts";

/* ------------------------------------------------------------------ réglages des alertes critiques */

/** Réglages, avec les personnes qui peuvent recevoir l'escalade. Un destinataire désactivé est signalé, jamais ignoré. */
export async function readSettings(db: Db | Tx) {
  const candidates = await activeUsersWith(db, "lab:read");
  const escalationUser = await setting(db, "escalation_user");
  return {
    criticalAckMinutes: Number(await setting(db, "critical_ack_minutes")),
    escalationUser,
    escalationReady: candidates.some((c) => c.id === escalationUser),
    candidates,
  };
}

export async function updateSettings(
  db: Db,
  ctx: RequestContext,
  input: { criticalAckMinutes?: number | undefined; escalationUser?: string | undefined },
) {
  return withTransaction(db, async (tx) => {
    if (input.escalationUser) {
      const candidates = await activeUsersWith(tx, "lab:read");
      if (!candidates.some((c) => c.id === input.escalationUser))
        throw new DomainError(
          "bad_escalation_user",
          "Cette personne ne peut pas recevoir les alertes du laboratoire : compte inconnu, désactivé, ou sans accès aux résultats.",
          400,
        );
    }
    const put = (key: string, value: string) =>
      tx.query(
        "insert into lab.settings (key, value, updated_by) values ($1, $2, $3) on conflict (key) do update set value = $2, updated_by = $3, updated_at = now()",
        [key, value, ctx.user.id],
      );
    if (input.criticalAckMinutes !== undefined)
      await put("critical_ack_minutes", String(input.criticalAckMinutes));
    if (input.escalationUser !== undefined) await put("escalation_user", input.escalationUser);
    await writeAudit(tx, ctx, {
      action: "lab.settings",
      entityType: "lab_settings",
      detail: input,
    });
    return readSettings(tx);
  });
}

/* ------------------------------------------------------------------ contrôle qualité (F7-8) */

export async function listQcTargets(db: Db) {
  const res = await db.query<{
    test_code: string;
    label_fr: string;
    label_ar: string;
    unit: string | null;
    level: string;
    mean: string;
    sd: string;
    lot: string | null;
    active: boolean;
    set_on: string;
  }>(
    `select q.test_code, t.label_fr, t.label_ar, t.unit, q.level, q.mean, q.sd, q.lot, q.active, q.set_on::text
       from lab.qc_targets q join lab.tests t on t.code = q.test_code order by q.active desc, q.test_code, q.level`,
  );
  return res.rows.map((r) => ({
    testCode: r.test_code,
    labelFr: r.label_fr,
    labelAr: r.label_ar,
    unit: r.unit,
    level: r.level,
    mean: Number(r.mean),
    sd: Number(r.sd),
    lot: r.lot,
    active: r.active,
    setOn: r.set_on,
  }));
}

export async function setQcTarget(
  db: Db,
  ctx: RequestContext,
  input: {
    testCode: string;
    level: string;
    mean: number;
    sd: number;
    setOn: string;
    lot?: string | undefined;
    active: boolean;
  },
) {
  return withTransaction(db, async (tx) => {
    const t = await tx.query<{ value_kind: string }>(
      "select value_kind from lab.tests where code = $1",
      [input.testCode],
    );
    if (!t.rows[0]) throw notFound("Analyse");
    if (t.rows[0].value_kind !== "numeric")
      throw new DomainError(
        "not_numeric",
        "Cette analyse rend un texte : une moyenne et un écart type n'ont pas de sens pour elle.",
        400,
      );
    await tx.query(
      `insert into lab.qc_targets (test_code, level, mean, sd, set_by, set_on, lot, active) values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (test_code, level) do update set mean = $3, sd = $4, set_by = $5, set_on = $6, lot = $7, active = $8`,
      [
        input.testCode,
        input.level,
        input.mean,
        input.sd,
        ctx.user.id,
        input.setOn,
        input.lot || null,
        input.active,
      ],
    );
    await writeAudit(tx, ctx, {
      action: "lab.qc.target",
      entityType: "lab_test",
      entityId: input.testCode,
      detail: input,
    });
    return input;
  });
}

/** Contrôle qualité : écart à la cible en nombre d'écarts types ; au-delà de 2 alerte, au-delà de 3 rejet. */
export async function recordQc(
  db: Db,
  ctx: RequestContext,
  input: { testCode: string; level: string; value: number },
) {
  return withTransaction(db, async (tx) => {
    const t = await tx.query<{ mean: string; sd: string; lot: string | null }>(
      "select mean, sd, lot from lab.qc_targets where test_code = $1 and level = $2 and active",
      [input.testCode, input.level],
    );
    const target = t.rows[0];
    if (!target)
      throw new DomainError(
        "no_qc_target",
        "Aucune cible de contrôle définie par le biologiste pour cette analyse et ce niveau.",
        409,
      );
    const z = (input.value - Number(target.mean)) / Number(target.sd);
    const status = Math.abs(z) > 3 ? "reject" : Math.abs(z) > 2 ? "warning" : "ok";
    const run = await tx.query<{ id: string }>(
      `insert into lab.qc_runs (test_code, level, value, z_score, status, run_by, run_by_name, mean, sd, lot)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
      [
        input.testCode,
        input.level,
        input.value,
        z,
        status,
        ctx.user.id,
        ctx.user.name,
        target.mean,
        target.sd,
        target.lot,
      ],
    );
    await writeAudit(tx, ctx, {
      action: "lab.qc.run",
      entityType: "lab_test",
      entityId: input.testCode,
      detail: { level: input.level, value: input.value, z, status },
    });
    return {
      id: Number((run.rows[0] as { id: string }).id),
      testCode: input.testCode,
      level: input.level,
      value: input.value,
      zScore: Math.round(z * 100) / 100,
      status,
    };
  });
}

/** Ce qui a été fait après un contrôle en alerte ou rejeté (réactif changé, étalonnage…). */
export async function addQcAction(db: Db, ctx: RequestContext, runId: number, note: string) {
  return withTransaction(db, async (tx) => {
    const run = await tx.query<{ status: string; test_code: string }>(
      "select status, test_code from lab.qc_runs where id = $1",
      [runId],
    );
    if (!run.rows[0]) throw notFound("Contrôle");
    if (run.rows[0].status === "ok")
      throw new DomainError(
        "qc_run_ok",
        "Ce contrôle est conforme : il n'appelle pas d'action corrective.",
        409,
      );
    await tx.query(
      "insert into lab.qc_actions (run_id, note, noted_by, noted_by_name) values ($1, $2, $3, $4)",
      [runId, note, ctx.user.id, ctx.user.name],
    );
    await writeAudit(tx, ctx, {
      action: "lab.qc.action",
      entityType: "lab_test",
      entityId: run.rows[0].test_code,
      detail: { runId, note },
    });
    return { runId, note };
  });
}

export async function qcSeries(db: Db, testCode: string, level: string) {
  const target = (
    await db.query<{ mean: string; sd: string; lot: string | null }>(
      "select mean, sd, lot from lab.qc_targets where test_code = $1 and level = $2",
      [testCode, level],
    )
  ).rows[0];
  if (!target) throw notFound("Cible de contrôle");
  const runs = await db.query<{
    id: string;
    value: string;
    z_score: string;
    status: string;
    lot: string | null;
    run_by: string;
    run_by_name: string | null;
    run_at: Date;
  }>(
    // Les 200 derniers points, dans l'ordre du temps : la carte de contrôle doit montrer aujourd'hui, pas l'origine.
    `select * from (select id, value, z_score, status, lot, run_by, run_by_name, run_at from lab.qc_runs
        where test_code = $1 and level = $2 order by run_at desc, id desc limit 200) last order by run_at, id`,
    [testCode, level],
  );
  const actions = groupBy(
    (
      await db.query<{
        run_id: string;
        note: string;
        noted_by: string;
        noted_by_name: string | null;
        noted_at: Date;
      }>(
        "select run_id, note, noted_by, noted_by_name, noted_at from lab.qc_actions where run_id = any($1::bigint[]) order by id",
        [runs.rows.map((r) => r.id)],
      )
    ).rows,
    (a) => a.run_id,
  );
  const mean = Number(target.mean);
  const sd = Number(target.sd);
  return {
    testCode,
    level,
    mean,
    sd,
    lot: target.lot,
    limits: {
      warningLow: mean - 2 * sd,
      warningHigh: mean + 2 * sd,
      rejectLow: mean - 3 * sd,
      rejectHigh: mean + 3 * sd,
    },
    points: runs.rows.map((r) => ({
      id: Number(r.id),
      at: r.run_at.toISOString(),
      value: Number(r.value),
      zScore: Number(r.z_score),
      status: r.status,
      lot: r.lot,
      by: r.run_by_name ?? r.run_by,
      actions: (actions.get(r.id) ?? []).map((a) => ({
        note: a.note,
        by: a.noted_by_name ?? a.noted_by,
        at: a.noted_at.toISOString(),
      })),
    })),
  };
}

/** Contrôles attendus aujourd'hui : faits, en alerte, rejetés ou manquants. Les niveaux retirés n'y figurent plus. */
export async function qcStatusToday(db: Db) {
  const res = await db.query<{
    test_code: string;
    label_fr: string;
    label_ar: string;
    unit: string | null;
    level: string;
    lot: string | null;
    last_status: string | null;
    last_value: string | null;
    last_at: Date | null;
  }>(
    `select q.test_code, t.label_fr, t.label_ar, t.unit, q.level, q.lot, r.status as last_status, r.value as last_value, r.run_at as last_at
       from lab.qc_targets q join lab.tests t on t.code = q.test_code
       left join lateral (select status, value, run_at from lab.qc_runs r where r.test_code = q.test_code and r.level = q.level
                and (r.run_at at time zone 'UTC' + interval '3 hours')::date = (now() at time zone 'UTC' + interval '3 hours')::date
              order by r.run_at desc, r.id desc limit 1) r on true
      where q.active order by q.test_code, q.level`,
  );
  return res.rows.map((r) => ({
    testCode: r.test_code,
    labelFr: r.label_fr,
    labelAr: r.label_ar,
    unit: r.unit,
    level: r.level,
    lot: r.lot,
    doneToday: r.last_status !== null,
    lastStatus: r.last_status,
    lastValue: r.last_value === null ? null : Number(r.last_value),
    lastAt: r.last_at?.toISOString() ?? null,
    ok: r.last_status === "ok" || r.last_status === "warning",
  }));
}
