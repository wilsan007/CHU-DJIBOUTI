import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { nextNumber } from "../../common/numbering.ts";
import { localDate } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";

/* ------------------------------------------------------------------ plateaux */

export type TrayStatus = "dirty" | "in_cycle" | "sterile" | "in_use" | "retired";
interface TrayRow {
  code: string;
  label_fr: string;
  label_ar: string;
  status: TrayStatus;
  cycle_id: string | null;
  cycle_number: string | null;
  sterile_until: string | null;
}
const toTray = (r: TrayRow) => ({
  code: r.code,
  labelFr: r.label_fr,
  labelAr: r.label_ar,
  status: r.status,
  cycleId: r.cycle_id,
  cycleNumber: r.cycle_number,
  sterileUntil: r.sterile_until,
  /** Stérile mais date dépassée : à repasser en stérilisation avant tout usage. */
  expired:
    r.status === "sterile" && r.sterile_until !== null && r.sterile_until < localDate(new Date()),
});
const TRAY = `select t.code, t.label_fr, t.label_ar, t.status, t.cycle_id, c.number as cycle_number,
    t.sterile_until::text as sterile_until
  from sterilization.trays t left join sterilization.cycles c on c.id = t.cycle_id`;

export async function listTrays(tx: Tx | Db) {
  const res = await tx.query<TrayRow>(`${TRAY} order by t.status = 'retired', t.code`);
  return res.rows.map(toTray);
}

export async function createTray(
  db: Db,
  ctx: RequestContext,
  input: { code: string; labelFr: string; labelAr: string },
) {
  return withTransaction(db, async (tx) => {
    const res = await tx.query(
      `insert into sterilization.trays (code, label_fr, label_ar, created_by) values ($1, $2, $3, $4)
       on conflict do nothing`,
      [input.code, input.labelFr, input.labelAr, ctx.user.id],
    );
    if (!res.rowCount) throw new DomainError("tray_exists", "Ce plateau existe déjà.", 409);
    await writeAudit(tx, ctx, {
      action: "sterilization.tray-create",
      entityType: "tray",
      entityId: input.code,
    });
    return oneTray(tx, input.code);
  });
}
async function oneTray(tx: Tx | Db, code: string) {
  const row = (await tx.query<TrayRow>(`${TRAY} where t.code = $1`, [code])).rows[0];
  if (!row) throw notFound(`Plateau ${code}`);
  return toTray(row);
}

/** Plateau ouvert ou abîmé : il repart à la stérilisation. Plateau hors service : il ne sert plus. */
export async function setTray(
  db: Db,
  ctx: RequestContext,
  code: string,
  status: "dirty" | "retired",
  reason: string,
) {
  return withTransaction(db, async (tx) => {
    const [tray] = await lockTrays(tx, [code]);
    if (tray?.status === "in_cycle" || tray?.status === "in_use")
      throw new DomainError("tray_busy", "Ce plateau est en cours de cycle ou d'utilisation.", 409);
    await tx.query(
      "update sterilization.trays set status = $2, sterile_until = null, cycle_id = null where code = $1",
      [code, status],
    );
    await writeAudit(tx, ctx, {
      action: "sterilization.tray-status",
      entityType: "tray",
      entityId: code,
      detail: { status, reason },
    });
    return oneTray(tx, code);
  });
}

async function lockTrays(tx: Tx, codes: readonly string[]): Promise<TrayRow[]> {
  const res = await tx.query<TrayRow>(
    `select code, label_fr, label_ar, status, cycle_id, null as cycle_number, sterile_until::text as sterile_until
       from sterilization.trays where code = any($1::text[]) order by code for update`,
    [codes],
  );
  const missing = codes.filter((c) => !res.rows.some((r) => r.code === c));
  if (missing.length > 0) throw notFound(`Plateau ${missing.join(", ")}`);
  return res.rows;
}

/* ------------------------------------------------------------------ cycles */

interface CycleRow {
  id: string;
  number: string;
  machine: string;
  program: string;
  status: "running" | "released" | "rejected";
  started_by_name: string | null;
  started_at: Date;
  physical_ok: boolean | null;
  chemical_ok: boolean | null;
  biological: "ok" | "failed" | "not_done" | null;
  note: string | null;
  finished_by_name: string | null;
  finished_at: Date | null;
  trays: string[];
}
const toCycle = (r: CycleRow) => ({
  id: r.id,
  number: r.number,
  machine: r.machine,
  program: r.program,
  status: r.status,
  startedBy: r.started_by_name,
  startedAt: r.started_at.toISOString(),
  physicalOk: r.physical_ok,
  chemicalOk: r.chemical_ok,
  biological: r.biological,
  note: r.note,
  finishedBy: r.finished_by_name,
  finishedAt: r.finished_at?.toISOString() ?? null,
  trays: r.trays,
});
const CYCLE = `select c.*, coalesce((select array_agg(ct.tray_code order by ct.tray_code)
    from sterilization.cycle_trays ct where ct.cycle_id = c.id), '{}') as trays from sterilization.cycles c`;

export async function listCycles(db: Db) {
  const res = await db.query<CycleRow>(
    `${CYCLE} order by c.status = 'running' desc, c.started_at desc limit 200`,
  );
  return res.rows.map(toCycle);
}
export async function getCycle(tx: Tx | Db, id: string) {
  const row = (await tx.query<CycleRow>(`${CYCLE} where c.id = $1`, [id])).rows[0];
  if (!row) throw notFound("Cycle");
  return toCycle(row);
}

export async function startCycle(
  db: Db,
  ctx: RequestContext,
  input: { machine: string; program: string; trays: string[] },
) {
  try {
    return await withTransaction(db, async (tx) => {
      const codes = [...new Set(input.trays)];
      const busy = (await lockTrays(tx, codes)).filter(
        (t) => t.status !== "dirty" && !toTray(t).expired,
      );
      if (busy.length > 0)
        throw new DomainError(
          "tray_not_ready",
          `Seul un plateau à stériliser ou périmé entre dans un cycle : ${busy.map((t) => t.code).join(", ")}.`,
          409,
        );
      const number = await nextNumber(tx, "sterilization", "cycle", "CY");
      const res = await tx.query<{ id: string }>(
        `insert into sterilization.cycles (number, machine, program, started_by, started_by_name)
         values ($1, $2, $3, $4, $5) returning id`,
        [number, input.machine, input.program, ctx.user.id, ctx.user.name],
      );
      const id = res.rows[0]?.id as string;
      await tx.query(
        "insert into sterilization.cycle_trays (cycle_id, tray_code) select $1, unnest($2::text[])",
        [id, codes],
      );
      await tx.query(
        `update sterilization.trays set status = 'in_cycle', cycle_id = $1, sterile_until = null
          where code = any($2::text[])`,
        [id, codes],
      );
      await writeAudit(tx, ctx, {
        action: "sterilization.cycle-start",
        entityType: "cycle",
        entityId: id,
        detail: { number, trays: codes },
      });
      return getCycle(tx, id);
    });
  } catch (error) {
    if ((error as { constraint?: string }).constraint === "cycles_one_running_per_machine")
      throw new DomainError("machine_busy", "Un cycle est déjà en cours sur cet appareil.", 409);
    throw error;
  }
}

async function lockCycle(tx: Tx, id: string): Promise<CycleRow["status"]> {
  const res = await tx.query<{ status: CycleRow["status"] }>(
    "select status from sterilization.cycles where id = $1 for update",
    [id],
  );
  if (!res.rows[0]) throw notFound("Cycle");
  return res.rows[0].status;
}

/** Fin de cycle : les plateaux ne deviennent stériles que si tous les contrôles sont conformes. */
export async function finishCycle(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: {
    physicalOk: boolean;
    chemicalOk: boolean;
    biological: "ok" | "failed" | "not_done";
    sterileUntil?: string | undefined;
    note?: string | undefined;
  },
) {
  return withTransaction(db, async (tx) => {
    if ((await lockCycle(tx, id)) !== "running")
      throw new DomainError("cycle_finished", "Ce cycle est déjà terminé.", 409);
    const ok = input.physicalOk && input.chemicalOk && input.biological !== "failed";
    if (ok && (!input.sterileUntil || input.sterileUntil < localDate(new Date())))
      throw new DomainError(
        "sterile_until_required",
        "Indiquez la date limite d'utilisation des plateaux, selon la procédure du service.",
        400,
      );
    if (!ok && !input.note)
      throw new DomainError("note_required", "Cycle non conforme : écrivez ce qui a échoué.", 400);
    await tx.query(
      `update sterilization.cycles set status = $2, physical_ok = $3, chemical_ok = $4, biological = $5, note = $6,
              finished_by = $7, finished_by_name = $8, finished_at = now() where id = $1`,
      [
        id,
        ok ? "released" : "rejected",
        input.physicalOk,
        input.chemicalOk,
        input.biological,
        input.note ?? null,
        ctx.user.id,
        ctx.user.name,
      ],
    );
    await tx.query(
      `update sterilization.trays set status = $2, sterile_until = $3, cycle_id = case when $2 = 'sterile' then cycle_id end
        where cycle_id = $1 and status = 'in_cycle'`,
      [id, ok ? "sterile" : "dirty", ok ? input.sterileUntil : null],
    );
    await writeAudit(tx, ctx, {
      action: ok ? "sterilization.cycle-release" : "sterilization.cycle-reject",
      entityType: "cycle",
      entityId: id,
    });
    return getCycle(tx, id);
  });
}

/**
 * Contrôle non conforme connu après la libération (le test biologique se lit plus tard) : tous les plateaux du cycle encore
 * stériles sont retirés. La liste des interventions déjà faites avec eux reste dans le cycle.
 */
export async function recallCycle(db: Db, ctx: RequestContext, id: string, note: string) {
  return withTransaction(db, async (tx) => {
    if ((await lockCycle(tx, id)) !== "released")
      throw new DomainError("cycle_not_released", "Seul un cycle libéré peut être rappelé.", 409);
    await tx.query(
      "update sterilization.cycles set status = 'rejected', biological = 'failed', note = $2 where id = $1",
      [id, note],
    );
    const withdrawn = await tx.query<{ code: string }>(
      `update sterilization.trays set status = 'dirty', sterile_until = null, cycle_id = null
        where cycle_id = $1 and status = 'sterile' returning code`,
      [id],
    );
    await writeAudit(tx, ctx, {
      action: "sterilization.cycle-recall",
      entityType: "cycle",
      entityId: id,
      detail: { withdrawn: withdrawn.rows.map((r) => r.code) },
    });
    return getCycle(tx, id);
  });
}

/* ------------------------------------------------------------------ interface pour le bloc */

/** Plateaux prévus pour une intervention. `others` : interventions prévues aux mêmes heures. */
export async function assignTrays(
  tx: Tx,
  operationId: string,
  codes: readonly string[],
  others: readonly string[],
): Promise<void> {
  const trays = await lockTrays(tx, codes);
  const retired = trays.filter((t) => t.status === "retired");
  if (retired.length > 0)
    throw new DomainError(
      "tray_retired",
      `Plateau hors service : ${retired.map((t) => t.code).join(", ")}.`,
      409,
    );
  const taken = await tx.query<{ tray_code: string }>(
    `select tray_code from sterilization.operation_trays
      where tray_code = any($1::text[]) and operation_id = any($2::uuid[])`,
    [codes, others],
  );
  if (taken.rowCount)
    throw new DomainError(
      "tray_taken",
      `Plateau déjà prévu pour une autre intervention à ces heures : ${taken.rows.map((r) => r.tray_code).join(", ")}.`,
      409,
    );
  await tx.query("delete from sterilization.operation_trays where operation_id = $1", [
    operationId,
  ]);
  await tx.query(
    "insert into sterilization.operation_trays (operation_id, tray_code) select $1, unnest($2::text[])",
    [operationId, codes],
  );
}

export async function traysOf(tx: Tx | Db, operationId: string) {
  const res = await tx.query<TrayRow>(
    `select t.code, t.label_fr, t.label_ar, t.status, coalesce(ot.cycle_id, t.cycle_id) as cycle_id,
            c.number as cycle_number, t.sterile_until::text as sterile_until
       from sterilization.operation_trays ot join sterilization.trays t on t.code = ot.tray_code
       left join sterilization.cycles c on c.id = coalesce(ot.cycle_id, t.cycle_id)
      where ot.operation_id = $1 order by t.code`,
    [operationId],
  );
  return res.rows.map(toTray);
}

/** Début d'intervention : chaque plateau doit être stérile et en cours de validité. Le cycle utilisé est figé. */
export async function useTrays(tx: Tx, operationId: string): Promise<number> {
  const codes = (await traysOf(tx, operationId)).map((t) => t.code);
  const trays = await lockTrays(tx, codes);
  const bad = trays.filter((t) => t.status !== "sterile" || toTray(t).expired);
  if (bad.length > 0)
    throw new DomainError(
      "tray_not_sterile",
      `Plateau non stérile ou périmé : ${bad.map((t) => t.code).join(", ")}. Stérilisez-le ou changez de plateau.`,
      409,
      { trays: bad.map((t) => t.code) },
    );
  await tx.query(
    `update sterilization.operation_trays ot set cycle_id = t.cycle_id
       from sterilization.trays t where t.code = ot.tray_code and ot.operation_id = $1`,
    [operationId],
  );
  await tx.query("update sterilization.trays set status = 'in_use' where code = any($1::text[])", [
    codes,
  ]);
  return codes.length;
}

/** Fin d'intervention : les plateaux utilisés repartent à la stérilisation. */
export async function returnTrays(tx: Tx, operationId: string): Promise<void> {
  await tx.query(
    `update sterilization.trays t set status = 'dirty', sterile_until = null, cycle_id = null
       from sterilization.operation_trays ot
      where ot.tray_code = t.code and ot.operation_id = $1 and t.status = 'in_use'`,
    [operationId],
  );
}

export async function dropTrays(tx: Tx, operationId: string): Promise<void> {
  await tx.query("delete from sterilization.operation_trays where operation_id = $1", [
    operationId,
  ]);
}

/** Interventions faites avec les plateaux d'un cycle (traçabilité). */
export async function operationsOfCycle(tx: Tx | Db, cycleId: string) {
  const res = await tx.query<{ operation_id: string; tray_code: string }>(
    "select operation_id, tray_code from sterilization.operation_trays where cycle_id = $1",
    [cycleId],
  );
  return res.rows.map((r) => ({ operationId: r.operation_id, tray: r.tray_code }));
}
