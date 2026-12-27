import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { parseCsv, separatorOf, toCsv } from "../../common/csv.ts";
import { nextNumber } from "../../common/numbering.ts";
import { addDays, isCalendarDate, localDate } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { listDepartments, requireDepartment } from "../catalog/service.ts";
import type { AssetFilter, AssetInput, CompleteInput, PlanInput, ReportInput } from "./schemas.ts";

/**
 * Matériel biomédical (P5-04). Tout agent signale une panne ; le service biomédical tient l'inventaire, répare et planifie la
 * maintenance. Un appareil inutilisable passe « hors service » dès le signalement, et les services qui l'emploient le voient.
 */

export type AssetStatus = "in_service" | "out_of_service" | "retired";
type InterventionStatus = "open" | "in_progress" | "waiting" | "done" | "cancelled";
const OPEN = "('open', 'in_progress', 'waiting')";

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
const by = (name: string | null, id: string): string => name ?? id;

const audit = (
  tx: Tx,
  ctx: RequestContext,
  action: string,
  entityType: string,
  entityId: string,
  detail: Record<string, unknown>,
) => writeAudit(tx, ctx, { action: `biomedical.${action}`, entityType, entityId, detail });

/* ------------------------------------------------------------------ inventaire */

interface AssetRow {
  id: string;
  number: string;
  name: string;
  department_code: string;
  location: string | null;
  brand: string | null;
  model: string | null;
  serial_number: string | null;
  supplier: string | null;
  commissioned_on: string | null;
  warranty_until: string | null;
  note: string | null;
  status: AssetStatus;
}
const ASSET = `id, number, name, department_code, location, brand, model, serial_number, supplier, commissioned_on,
  warranty_until, note, status`;
const toAsset = (r: AssetRow) => ({
  id: r.id,
  number: r.number,
  name: r.name,
  departmentCode: r.department_code,
  location: r.location,
  brand: r.brand,
  model: r.model,
  serialNumber: r.serial_number,
  supplier: r.supplier,
  commissionedOn: r.commissioned_on,
  warrantyUntil: r.warranty_until,
  note: r.note,
  status: r.status,
});
const values = (a: AssetInput) => [
  a.name,
  a.departmentCode,
  a.location ?? null,
  a.brand ?? null,
  a.model ?? null,
  a.serialNumber ?? null,
  a.supplier ?? null,
  a.commissionedOn ?? null,
  a.warrantyUntil ?? null,
  a.note ?? null,
];

async function lockAsset(tx: Tx, id: string): Promise<AssetRow> {
  const res = await tx.query<AssetRow>(
    `select ${ASSET} from biomedical.assets where id = $1 for update`,
    [id],
  );
  const row = res.rows[0];
  if (!row) throw notFound("Appareil");
  return row;
}

async function setState(
  tx: Tx,
  ctx: RequestContext,
  asset: AssetRow,
  status: AssetStatus,
  why: { reason?: string | null; interventionId?: string } = {},
): Promise<void> {
  if (asset.status === status) return;
  await tx.query("update biomedical.assets set status = $2 where id = $1", [asset.id, status]);
  await tx.query(
    `insert into biomedical.asset_states (asset_id, status, reason, intervention_id, changed_by, changed_by_name)
     values ($1, $2, $3, $4, $5, $6)`,
    [asset.id, status, why.reason ?? null, why.interventionId ?? null, ctx.user.id, ctx.user.name],
  );
}

/** Deux appareils de même marque ne portent pas le même numéro de série. */
async function assertSerialFree(tx: Tx, a: AssetInput, exceptId: string | null): Promise<void> {
  if (!a.serialNumber) return;
  const res = await tx.query<{ number: string }>(
    `select number from biomedical.assets
      where lower(serial_number) = lower($1) and lower(coalesce(brand, '')) = lower($2) and ($3::uuid is null or id <> $3)`,
    [a.serialNumber, a.brand ?? "", exceptId],
  );
  if (res.rows[0])
    throw new DomainError(
      "serial_exists",
      `Ce numéro de série est déjà celui de l'appareil ${res.rows[0].number}.`,
      409,
      { number: res.rows[0].number },
    );
}

async function insertAsset(tx: Tx, ctx: RequestContext, input: AssetInput): Promise<AssetRow> {
  // Le compteur est verrouillé d'abord : deux ajouts simultanés du même numéro de série s'attendent.
  const number = await nextNumber(tx, "biomedical", "asset", "EQ");
  await assertSerialFree(tx, input, null);
  const res = await tx.query<AssetRow>(
    `insert into biomedical.assets (name, department_code, location, brand, model, serial_number, supplier, commissioned_on,
       warranty_until, note, number, created_by, created_by_name)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning ${ASSET}`,
    [...values(input), number, ctx.user.id, ctx.user.name],
  );
  const row = res.rows[0] as AssetRow;
  await tx.query(
    `insert into biomedical.asset_states (asset_id, status, changed_by, changed_by_name) values ($1, 'in_service', $2, $3)`,
    [row.id, ctx.user.id, ctx.user.name],
  );
  return row;
}

export async function createAsset(db: Db, ctx: RequestContext, input: AssetInput) {
  return withTransaction(db, async (tx) => {
    await requireDepartment(tx, input.departmentCode);
    const row = await insertAsset(tx, ctx, input);
    await audit(tx, ctx, "asset.create", "asset", row.id, {
      number: row.number,
      departmentCode: row.department_code,
    });
    return toAsset(row);
  });
}

export async function updateAsset(db: Db, ctx: RequestContext, id: string, input: AssetInput) {
  return withTransaction(db, async (tx) => {
    // Même verrou que l'ajout : deux saisies simultanées du même numéro de série s'attendent.
    await tx.query("select 1 from biomedical.counters where name = 'asset' for update");
    const before = await lockAsset(tx, id);
    if (before.department_code !== input.departmentCode)
      await requireDepartment(tx, input.departmentCode);
    await assertSerialFree(tx, input, id);
    const res = await tx.query<AssetRow>(
      `update biomedical.assets set name = $1, department_code = $2, location = $3, brand = $4, model = $5, serial_number = $6,
         supplier = $7, commissioned_on = $8, warranty_until = $9, note = $10 where id = $11 returning ${ASSET}`,
      [...values(input), id],
    );
    const after = res.rows[0] as AssetRow;
    const changed = (Object.keys(after) as (keyof AssetRow)[]).filter(
      (k) => after[k] !== before[k],
    );
    await audit(tx, ctx, "asset.update", "asset", id, {
      number: after.number,
      before: Object.fromEntries(changed.map((k) => [k, before[k]])),
      after: Object.fromEntries(changed.map((k) => [k, after[k]])),
    });
    return toAsset(after);
  });
}

/** Changement d'état hors intervention : réforme, retrait préventif, remise en service. */
export async function changeStatus(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: { status: AssetStatus; reason: string },
) {
  return withTransaction(db, async (tx) => {
    const asset = await lockAsset(tx, id);
    if (asset.status === input.status)
      throw new DomainError("same_status", "L'appareil est déjà dans cet état.", 409);
    if (input.status === "in_service") await assertNoOtherFault(tx, id, null);
    if (input.status === "retired") {
      const open = await tx.query<{ number: string }>(
        `select number from biomedical.interventions where asset_id = $1 and status in ${OPEN} order by number`,
        [id],
      );
      if (open.rowCount)
        throw new DomainError(
          "open_interventions",
          "Terminez ou annulez d'abord les interventions en cours sur cet appareil.",
          409,
          { numbers: open.rows.map((r) => r.number) },
        );
    }
    await setState(tx, ctx, asset, input.status, { reason: input.reason });
    await audit(tx, ctx, "asset.status", "asset", id, {
      number: asset.number,
      from: asset.status,
      to: input.status,
      reason: input.reason,
    });
    return toAsset({ ...asset, status: input.status });
  });
}

/** Un appareil ne revient pas en service tant qu'une autre intervention le dit inutilisable. */
async function assertNoOtherFault(tx: Tx, assetId: string, exceptId: string | null): Promise<void> {
  const res = await tx.query<{ number: string }>(
    `select number from biomedical.interventions
      where asset_id = $1 and unusable and status in ${OPEN} and ($2::uuid is null or id <> $2) order by number`,
    [assetId, exceptId],
  );
  if (res.rows[0])
    throw new DomainError(
      "still_down",
      `L'intervention ${res.rows[0].number}, encore ouverte, déclare cet appareil inutilisable.`,
      409,
      { number: res.rows[0].number },
    );
}

export async function listAssets(db: Db, filter: AssetFilter) {
  const q = filter.q ?? "";
  const res = await db.query<
    AssetRow & { open: number; next_due_on: string | null; total: number }
  >(
    `select a.*, o.n as open, p.next_due_on, count(*) over ()::int as total
       from (select ${ASSET} from biomedical.assets) a
       cross join lateral (select count(*)::int as n from biomedical.interventions i
                            where i.asset_id = a.id and i.status in ${OPEN}) o
       cross join lateral (select min(next_due_on) as next_due_on from biomedical.maintenance_plans m
                            where m.asset_id = a.id and m.active) p
      where ($1 = '' or strpos(lower(concat_ws(' ', a.number, a.name, a.brand, a.model, a.serial_number, a.location)), lower($1)) > 0)
        and ($2::text is null or a.department_code = $2)
        and (case when $3::text is null then a.status <> 'retired' else a.status = $3 end)
      order by (a.status = 'out_of_service') desc, a.name, a.number limit $4`,
    [q, filter.department ?? null, filter.status ?? null, filter.limit],
  );
  return {
    total: res.rows[0]?.total ?? 0,
    assets: res.rows.map((r) => ({
      ...toAsset(r),
      openInterventions: r.open,
      nextDueOn: r.status === "retired" ? null : r.next_due_on,
    })),
  };
}

const STATUS_FR: Record<AssetStatus, string> = {
  in_service: "en service",
  out_of_service: "hors service",
  retired: "réformé",
};

export async function exportAssets(db: Db, filter: Omit<AssetFilter, "limit">): Promise<string> {
  const { assets } = await listAssets(db, { ...filter, limit: 1_000_000 });
  return toCsv([
    ["numero", ...IMPORT_COLUMNS, "etat", "prochaine_maintenance"],
    ...assets.map((a) => [
      a.number,
      a.name,
      a.departmentCode,
      a.location ?? "",
      a.brand ?? "",
      a.model ?? "",
      a.serialNumber ?? "",
      a.supplier ?? "",
      a.commissionedOn ?? "",
      a.warrantyUntil ?? "",
      STATUS_FR[a.status],
      a.nextDueOn ?? "",
    ]),
  ]);
}

const IMPORT_COLUMNS = [
  "nom",
  "service",
  "emplacement",
  "marque",
  "modele",
  "numero_serie",
  "fournisseur",
  "mise_en_service",
  "fin_garantie",
];
export const IMPORT_HEADER = IMPORT_COLUMNS.join(",");

/**
 * Reprise d'un inventaire existant. Les lignes correctes entrent ; les autres reviennent avec le code de leur défaut, traduit à l'écran. Le même fichier envoyé deux fois
 * n'ajoute rien : un numéro de série connu, ou le même nom au même endroit sans numéro de série, est refusé.
 */
export async function importAssets(db: Db, ctx: RequestContext, csv: string) {
  const rows = parseCsv(csv, separatorOf(csv));
  const header = (rows.shift() ?? []).map((c) => c.trim()).join(",");
  if (header !== IMPORT_HEADER)
    throw new DomainError("bad_header", `En-tête attendu : ${IMPORT_HEADER}`, 400);
  return withTransaction(db, async (tx) => {
    // Une reprise à la fois : le contrôle des doublons porte sur ce que la précédente a écrit.
    await tx.query("select 1 from biomedical.counters where name = 'asset' for update");
    const known = new Set((await listDepartments(tx)).filter((d) => d.active).map((d) => d.code));
    const key = (...parts: (string | null | undefined)[]): string =>
      parts.map((p) => (p ?? "").toLowerCase()).join("|");
    const present = new Set<string>();
    const existing = await tx.query<AssetRow>(
      `select ${ASSET} from biomedical.assets where status <> 'retired' or serial_number is not null`,
    );
    const identity = (a: {
      name: string;
      department: string;
      location?: string | null | undefined;
      brand?: string | null | undefined;
      serial?: string | null | undefined;
    }): string =>
      a.serial ? key("s", a.brand, a.serial) : key("n", a.name, a.department, a.location);
    for (const r of existing.rows)
      present.add(
        identity({
          name: r.name,
          department: r.department_code,
          location: r.location,
          brand: r.brand,
          serial: r.serial_number,
        }),
      );
    const rejected: { line: number; name: string; errors: string[] }[] = [];
    let imported = 0;
    for (const [index, cells] of rows.entries()) {
      const [name, department, location, brand, model, serial, supplier, start, warranty] =
        cells.map((c) => c.trim());
      const errors: string[] = [];
      if (!name) errors.push("name");
      if (!department || !known.has(department)) errors.push("department");
      if (cells.some((c) => c.trim().length > 120)) errors.push("tooLong");
      if (start && !isCalendarDate(start)) errors.push("commissioned");
      if (warranty && !isCalendarDate(warranty)) errors.push("warranty");
      if (start && warranty && !errors.length && warranty < start) errors.push("warrantyOrder");
      const id = identity({
        name: name ?? "",
        department: department ?? "",
        location,
        brand,
        serial,
      });
      if (!errors.length && present.has(id)) errors.push("known");
      if (errors.length || !name || !department) {
        rejected.push({ line: index + 2, name: name ?? "", errors });
        continue;
      }
      present.add(id);
      await insertAsset(tx, ctx, {
        name,
        departmentCode: department,
        location: location || null,
        brand: brand || null,
        model: model || null,
        serialNumber: serial || null,
        supplier: supplier || null,
        commissionedOn: start || null,
        warrantyUntil: warranty || null,
      });
      imported += 1;
    }
    await writeAudit(tx, ctx, {
      action: "biomedical.asset.import",
      entityType: "asset",
      detail: { total: rows.length, imported, rejected: rejected.length },
    });
    return { total: rows.length, imported, rejected };
  });
}

/** Fiche d'un appareil : états, maintenances et interventions. */
export async function getAsset(db: Db, id: string) {
  const found = await db.query<AssetRow>(`select ${ASSET} from biomedical.assets where id = $1`, [
    id,
  ]);
  const row = found.rows[0];
  if (!row) throw notFound("Appareil");
  const [states, plans, interventions] = await Promise.all([
    db.query<{
      status: AssetStatus;
      reason: string | null;
      changed_by: string;
      changed_by_name: string | null;
      changed_at: Date;
    }>(
      `select status, reason, changed_by, changed_by_name, changed_at from biomedical.asset_states
        where asset_id = $1 order by id desc limit 50`,
      [id],
    ),
    db.query<PlanRow>(
      `${PLANS} where p.asset_id = $1 order by p.active desc, p.next_due_on, p.label`,
      [id],
    ),
    interventionsWhere(db, "i.asset_id = $1", [id], 100),
  ]);
  return {
    ...toAsset(row),
    states: states.rows.map((s) => ({
      status: s.status,
      reason: s.reason,
      by: by(s.changed_by_name, s.changed_by),
      at: s.changed_at.toISOString(),
    })),
    plans: plans.rows.map(toPlan),
    interventions,
  };
}

/* ------------------------------------------------------------------ maintenance à échéance */

interface PlanRow {
  id: string;
  asset_id: string;
  label: string;
  every: number;
  unit: "day" | "month";
  next_due_on: string;
  active: boolean;
  asset_number: string;
  asset_name: string;
  department_code: string;
  open_number: string | null;
}
const PLANS = `select p.id, p.asset_id, p.label, p.every, p.unit, p.next_due_on, p.active,
    a.number as asset_number, a.name as asset_name, a.department_code,
    (select i.number from biomedical.interventions i where i.plan_id = p.id and i.status in ${OPEN}) as open_number
  from biomedical.maintenance_plans p join biomedical.assets a on a.id = p.asset_id`;
const toPlan = (r: PlanRow) => ({
  id: r.id,
  assetId: r.asset_id,
  assetNumber: r.asset_number,
  assetName: r.asset_name,
  departmentCode: r.department_code,
  label: r.label,
  every: r.every,
  unit: r.unit,
  nextDueOn: r.next_due_on,
  active: r.active,
  /** Intervention déjà lancée pour cette échéance. */
  openNumber: r.open_number,
});
const planById = async (tx: Tx, id: string) =>
  toPlan((await tx.query<PlanRow>(`${PLANS} where p.id = $1`, [id])).rows[0] as PlanRow);

export async function createPlan(db: Db, ctx: RequestContext, assetId: string, input: PlanInput) {
  return withTransaction(db, async (tx) => {
    const asset = await lockAsset(tx, assetId);
    if (asset.status === "retired") throw retired(asset);
    const res = await tx.query<{ id: string }>(
      `insert into biomedical.maintenance_plans (asset_id, label, every, unit, next_due_on, active, created_by, created_by_name)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [
        assetId,
        input.label,
        input.every,
        input.unit,
        input.nextDueOn,
        input.active,
        ctx.user.id,
        ctx.user.name,
      ],
    );
    const id = (res.rows[0] as { id: string }).id;
    await audit(tx, ctx, "plan.create", "maintenance_plan", id, {
      number: asset.number,
      ...input,
    });
    return planById(tx, id);
  });
}

export async function updatePlan(db: Db, ctx: RequestContext, id: string, input: PlanInput) {
  return withTransaction(db, async (tx) => {
    const found = await tx.query<Record<string, unknown>>(
      `select label, every, unit, next_due_on as "nextDueOn", active from biomedical.maintenance_plans where id = $1 for update`,
      [id],
    );
    if (!found.rows[0]) throw notFound("Maintenance");
    await tx.query(
      `update biomedical.maintenance_plans set label = $2, every = $3, unit = $4, next_due_on = $5, active = $6 where id = $1`,
      [id, input.label, input.every, input.unit, input.nextDueOn, input.active],
    );
    await audit(tx, ctx, "plan.update", "maintenance_plan", id, {
      before: found.rows[0],
      after: input,
    });
    return planById(tx, id);
  });
}

/** Maintenances en retard ou à faire dans les `days` prochains jours, appareils réformés exclus. */
export async function duePlans(db: Db, days: number) {
  const today = localDate(new Date());
  const res = await db.query<PlanRow>(
    `${PLANS} where p.active and a.status <> 'retired' and p.next_due_on <= $1 order by p.next_due_on, a.name`,
    [addDays(today, days)],
  );
  return { today, plans: res.rows.map((r) => ({ ...toPlan(r), late: r.next_due_on < today })) };
}

export async function startPlan(db: Db, ctx: RequestContext, planId: string) {
  return withTransaction(db, async (tx) => {
    const found = await tx.query<{ asset_id: string; label: string; active: boolean }>(
      "select asset_id, label, active from biomedical.maintenance_plans where id = $1",
      [planId],
    );
    const plan = found.rows[0];
    if (!plan) throw notFound("Maintenance");
    // Le verrou de l'appareil fait attendre un second lancement simultané, qui voit alors le premier.
    const asset = await lockAsset(tx, plan.asset_id);
    if (asset.status === "retired") throw retired(asset);
    if (!plan.active) throw new DomainError("plan_inactive", "Cette maintenance est arrêtée.", 409);
    const open = await tx.query<{ number: string }>(
      `select number from biomedical.interventions where plan_id = $1 and status in ${OPEN}`,
      [planId],
    );
    if (open.rows[0])
      throw new DomainError(
        "already_started",
        `Cette maintenance est déjà en cours : ${open.rows[0].number}.`,
        409,
        { number: open.rows[0].number },
      );
    const number = await nextNumber(tx, "biomedical", "intervention", "IB");
    const res = await tx.query<{ id: string }>(
      `insert into biomedical.interventions (number, kind, asset_id, department_code, plan_id, description, status, started_at,
         reported_by, reported_by_name)
       values ($1, 'maintenance', $2, $3, $4, $5, 'in_progress', now(), $6, $7) returning id`,
      [number, asset.id, asset.department_code, planId, plan.label, ctx.user.id, ctx.user.name],
    );
    const id = (res.rows[0] as { id: string }).id;
    await audit(tx, ctx, "intervention.start", "intervention", id, {
      number,
      asset: asset.number,
    });
    return getIntervention(tx, id);
  });
}

/* ------------------------------------------------------------------ interventions */

interface InterventionRow {
  id: string;
  number: string;
  kind: "breakdown" | "maintenance";
  asset_id: string | null;
  asset_number: string | null;
  asset_name: string | null;
  asset_status: AssetStatus | null;
  location: string | null;
  equipment: string | null;
  department_code: string;
  plan_id: string | null;
  description: string;
  unusable: boolean;
  status: InterventionStatus;
  reported_by: string;
  reported_by_name: string | null;
  reported_at: Date;
  started_at: Date | null;
  closed_by: string | null;
  closed_by_name: string | null;
  closed_at: Date | null;
  work_done: string | null;
  provider: string | null;
  cost: number | null;
  cancel_reason: string | null;
}
const INTERVENTIONS = `select i.*, a.number as asset_number, a.name as asset_name, a.status as asset_status, a.location
  from biomedical.interventions i left join biomedical.assets a on a.id = i.asset_id`;
const toIntervention = (r: InterventionRow) => ({
  id: r.id,
  number: r.number,
  kind: r.kind,
  asset:
    r.asset_id && r.asset_number && r.asset_name
      ? {
          id: r.asset_id,
          number: r.asset_number,
          name: r.asset_name,
          location: r.location,
          status: r.asset_status,
        }
      : null,
  equipment: r.asset_name ?? r.equipment ?? "",
  departmentCode: r.department_code,
  description: r.description,
  unusable: r.unusable,
  status: r.status,
  reportedBy: by(r.reported_by_name, r.reported_by),
  reportedAt: r.reported_at.toISOString(),
  startedAt: iso(r.started_at),
  closedBy: r.closed_by ? by(r.closed_by_name, r.closed_by) : null,
  closedAt: iso(r.closed_at),
  workDone: r.work_done,
  provider: r.provider,
  cost: r.cost,
  cancelReason: r.cancel_reason,
});

async function interventionsWhere(
  db: Db | Tx,
  where: string,
  params: readonly unknown[],
  limit: number,
) {
  const res = await db.query<InterventionRow>(
    `${INTERVENTIONS} where ${where} order by i.reported_at desc, i.number desc limit ${limit}`,
    [...params],
  );
  return res.rows.map(toIntervention);
}

export async function listInterventions(
  db: Db,
  filter: { state: "open" | "closed"; department?: string | undefined; limit: number },
) {
  // En cours : l'appareil inutilisable d'abord, puis le plus ancien. Terminées : la plus récente d'abord.
  const res = await db.query<InterventionRow>(
    `${INTERVENTIONS} where (i.status in ${OPEN}) = $1 and ($2::text is null or i.department_code = $2)
      order by ${filter.state === "open" ? "i.unusable desc, i.reported_at" : "i.closed_at desc"}, i.number limit $3`,
    [filter.state === "open", filter.department ?? null, filter.limit],
  );
  return res.rows.map(toIntervention);
}

export async function getIntervention(db: Db | Tx, id: string) {
  const res = await db.query<InterventionRow>(`${INTERVENTIONS} where i.id = $1`, [id]);
  const row = res.rows[0];
  if (!row) throw notFound("Intervention");
  const notes = await db.query<{
    note: string;
    author: string;
    author_name: string | null;
    written_at: Date;
  }>(
    "select note, author, author_name, written_at from biomedical.intervention_notes where intervention_id = $1 order by id",
    [id],
  );
  return {
    ...toIntervention(row),
    notes: notes.rows.map((n) => ({
      note: n.note,
      by: by(n.author_name, n.author),
      at: n.written_at.toISOString(),
    })),
  };
}

const retired = (asset: AssetRow): DomainError =>
  new DomainError("asset_retired", `L'appareil ${asset.number} est réformé.`, 409);

async function addNoteIn(tx: Tx, ctx: RequestContext, id: string, note: string): Promise<void> {
  await tx.query(
    "insert into biomedical.intervention_notes (intervention_id, note, author, author_name) values ($1, $2, $3, $4)",
    [id, note, ctx.user.id, ctx.user.name],
  );
}

/**
 * Signalement d'une panne. Si l'appareil en a déjà une ouverte, le texte s'y ajoute au lieu d'en ouvrir une seconde ; un
 * appareil d'abord gênant puis inutilisable passe hors service à ce moment-là.
 */
export async function reportFault(db: Db, ctx: RequestContext, input: ReportInput) {
  return withTransaction(db, async (tx) => {
    const asset = input.assetId ? await lockAsset(tx, input.assetId) : null;
    if (asset?.status === "retired") throw retired(asset);
    if (!asset) await requireDepartment(tx, input.departmentCode as string);
    const open = asset
      ? (
          await tx.query<{ id: string; number: string; unusable: boolean }>(
            `select id, number, unusable from biomedical.interventions
              where asset_id = $1 and kind = 'breakdown' and status in ${OPEN} for update`,
            [asset.id],
          )
        ).rows[0]
      : undefined;
    let id: string;
    let number: string;
    if (open) {
      ({ id, number } = open);
      await addNoteIn(tx, ctx, id, input.description);
      if (input.unusable && !open.unusable)
        await tx.query("update biomedical.interventions set unusable = true where id = $1", [id]);
    } else {
      number = await nextNumber(tx, "biomedical", "intervention", "IB");
      const res = await tx.query<{ id: string }>(
        `insert into biomedical.interventions (number, kind, asset_id, equipment, department_code, description, unusable,
           reported_by, reported_by_name)
         values ($1, 'breakdown', $2, $3, $4, $5, $6, $7, $8) returning id`,
        [
          number,
          asset?.id ?? null,
          asset ? null : input.equipment,
          asset?.department_code ?? input.departmentCode,
          input.description,
          input.unusable,
          ctx.user.id,
          ctx.user.name,
        ],
      );
      id = (res.rows[0] as { id: string }).id;
    }
    if (asset && input.unusable)
      await setState(tx, ctx, asset, "out_of_service", { interventionId: id });
    await audit(tx, ctx, "fault.report", "intervention", id, {
      number,
      asset: asset?.number ?? null,
      unusable: input.unusable,
      joined: open !== undefined,
    });
    return { number, joined: open !== undefined };
  });
}

/**
 * Verrouille l'appareil PUIS l'intervention, toujours dans cet ordre (celui du signalement) : pas d'interblocage. Refuse une
 * intervention déjà close.
 */
async function lockOpen(tx: Tx, id: string) {
  const ref = await tx.query<{ asset_id: string | null }>(
    "select asset_id from biomedical.interventions where id = $1",
    [id],
  );
  if (!ref.rows[0]) throw notFound("Intervention");
  const asset = ref.rows[0].asset_id ? await lockAsset(tx, ref.rows[0].asset_id) : null;
  const res = await tx.query<{
    number: string;
    kind: string;
    status: InterventionStatus;
    asset_id: string | null;
    unusable: boolean;
    plan_id: string | null;
  }>(
    "select number, kind, status, asset_id, unusable, plan_id from biomedical.interventions where id = $1 for update",
    [id],
  );
  const row = res.rows[0];
  if (!row) throw notFound("Intervention");
  if (row.status === "done" || row.status === "cancelled")
    throw new DomainError("intervention_closed", "Cette intervention est déjà close.", 409);
  if (row.asset_id !== (asset?.id ?? null))
    throw new DomainError(
      "changed_meanwhile",
      "L'intervention vient de changer : relisez-la.",
      409,
    );
  return { row, asset };
}

export async function addNote(db: Db, ctx: RequestContext, id: string, note: string) {
  return withTransaction(db, async (tx) => {
    const { row } = await lockOpen(tx, id);
    await addNoteIn(tx, ctx, id, note);
    await audit(tx, ctx, "intervention.note", "intervention", id, { number: row.number });
    return getIntervention(tx, id);
  });
}

export async function progress(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: { status: "in_progress" | "waiting"; note?: string | undefined },
) {
  return withTransaction(db, async (tx) => {
    const { row } = await lockOpen(tx, id);
    if (row.status === input.status)
      throw new DomainError("same_status", "L'intervention est déjà dans cet état.", 409);
    await tx.query(
      "update biomedical.interventions set status = $2, started_at = coalesce(started_at, now()) where id = $1",
      [id, input.status],
    );
    if (input.note) await addNoteIn(tx, ctx, id, input.note);
    await audit(tx, ctx, "intervention.progress", "intervention", id, {
      number: row.number,
      from: row.status,
      to: input.status,
    });
    return getIntervention(tx, id);
  });
}

/** Rattache à l'inventaire un appareil signalé par son seul nom. */
export async function attachAsset(db: Db, ctx: RequestContext, id: string, assetId: string) {
  return withTransaction(db, async (tx) => {
    const asset = await lockAsset(tx, assetId);
    if (asset.status === "retired") throw retired(asset);
    const { row } = await lockOpen(tx, id);
    if (row.asset_id)
      throw new DomainError("already_attached", "Un appareil est déjà rattaché.", 409);
    const other = await tx.query<{ number: string }>(
      `select number from biomedical.interventions where asset_id = $1 and kind = 'breakdown' and status in ${OPEN}`,
      [assetId],
    );
    if (other.rows[0])
      throw new DomainError(
        "already_reported",
        `Cet appareil a déjà une panne ouverte : ${other.rows[0].number}. Annulez ce signalement en double.`,
        409,
        { number: other.rows[0].number },
      );
    await tx.query(
      "update biomedical.interventions set asset_id = $2, department_code = $3 where id = $1",
      [id, assetId, asset.department_code],
    );
    if (row.unusable) await setState(tx, ctx, asset, "out_of_service", { interventionId: id });
    await audit(tx, ctx, "intervention.attach", "intervention", id, {
      number: row.number,
      asset: asset.number,
    });
    return getIntervention(tx, id);
  });
}

export async function complete(db: Db, ctx: RequestContext, id: string, input: CompleteInput) {
  return withTransaction(db, async (tx) => {
    const { row, asset } = await lockOpen(tx, id);
    if (asset && input.backInService) await assertNoOtherFault(tx, asset.id, id);
    await tx.query(
      `update biomedical.interventions set status = 'done', started_at = coalesce(started_at, now()), closed_at = now(),
         closed_by = $2, closed_by_name = $3, work_done = $4, provider = $5, cost = $6 where id = $1`,
      [id, ctx.user.id, ctx.user.name, input.workDone, input.provider ?? null, input.cost ?? null],
    );
    if (asset && asset.status !== "retired")
      await setState(tx, ctx, asset, input.backInService ? "in_service" : "out_of_service", {
        interventionId: id,
      });
    // L'échéance suivante se compte depuis le jour où la maintenance est faite, même en retard.
    if (row.plan_id)
      await tx.query(
        `update biomedical.maintenance_plans
            set next_due_on = ($2::date + case unit when 'day' then make_interval(days => every)
                                                    else make_interval(months => every) end)::date
          where id = $1`,
        [row.plan_id, localDate(new Date())],
      );
    await audit(tx, ctx, "intervention.complete", "intervention", id, {
      number: row.number,
      asset: asset?.number ?? null,
      backInService: input.backInService,
      cost: input.cost ?? null,
    });
    return getIntervention(tx, id);
  });
}

/** Signalement fait par erreur ou en double. L'appareil que lui seul avait mis hors service y revient. */
export async function cancel(db: Db, ctx: RequestContext, id: string, reason: string) {
  return withTransaction(db, async (tx) => {
    const { row, asset } = await lockOpen(tx, id);
    await tx.query(
      `update biomedical.interventions set status = 'cancelled', closed_at = now(), closed_by = $2, closed_by_name = $3,
         cancel_reason = $4 where id = $1`,
      [id, ctx.user.id, ctx.user.name, reason],
    );
    if (asset?.status === "out_of_service") {
      const last = await tx.query<{ intervention_id: string | null }>(
        "select intervention_id from biomedical.asset_states where asset_id = $1 order by id desc limit 1",
        [asset.id],
      );
      if (last.rows[0]?.intervention_id === id)
        await setState(tx, ctx, asset, "in_service", { reason, interventionId: id });
    }
    await audit(tx, ctx, "intervention.cancel", "intervention", id, {
      number: row.number,
      reason,
    });
    return getIntervention(tx, id);
  });
}

/* ------------------------------------------------------------------ pour tous les agents */

/** Services ouverts : laboratoire et imagerie signalent aussi, sans lire le reste du catalogue. */
export const openDepartments = async (db: Db) =>
  (await listDepartments(db))
    .filter((d) => d.active)
    .map(({ code, nameFr, nameAr }) => ({ code, nameFr, nameAr }));

/** Appareils que l'on peut signaler dans un service. */
export async function departmentEquipment(db: Db, department: string) {
  const res = await db.query<{
    id: string;
    number: string;
    name: string;
    location: string | null;
    status: AssetStatus;
    reported: boolean;
  }>(
    `select a.id, a.number, a.name, a.location, a.status,
            exists (select 1 from biomedical.interventions i
                     where i.asset_id = a.id and i.kind = 'breakdown' and i.status in ${OPEN}) as reported
       from biomedical.assets a where a.department_code = $1 and a.status <> 'retired' order by a.name, a.number`,
    [department],
  );
  return res.rows;
}

/** Signalements de cet agent, ceux qu'il a complétés compris : où en est la réparation. */
export async function myReports(db: Db, ctx: RequestContext) {
  const mine = await interventionsWhere(
    db,
    `i.kind = 'breakdown' and (i.reported_by = $1 or exists (
       select 1 from biomedical.intervention_notes n where n.intervention_id = i.id and n.author = $1))`,
    [ctx.user.id],
    20,
  );
  return mine.map((i) => ({
    number: i.number,
    equipment: i.equipment,
    departmentCode: i.departmentCode,
    unusable: i.unusable,
    status: i.status,
    reportedAt: i.reportedAt,
    closedAt: i.closedAt,
    answer: i.workDone ?? i.cancelReason,
  }));
}

/** Appareils inutilisables d'un service, y compris ceux signalés par leur seul nom. */
export async function unusableEquipment(db: Db, department: string) {
  const res = await db.query<{
    number: string | null;
    name: string;
    location: string | null;
    since: Date;
    waiting: boolean;
  }>(
    `select a.number, a.name, a.location,
            (select s.changed_at from biomedical.asset_states s where s.asset_id = a.id order by s.id desc limit 1) as since,
            exists (select 1 from biomedical.interventions i where i.asset_id = a.id and i.status = 'waiting') as waiting
       from biomedical.assets a where a.department_code = $1 and a.status = 'out_of_service'
     union all
     select null, i.equipment, null, i.reported_at, i.status = 'waiting'
       from biomedical.interventions i
      where i.asset_id is null and i.department_code = $1 and i.unusable and i.status in ${OPEN}
     order by since`,
    [department],
  );
  return res.rows.map((r) => ({ ...r, since: r.since.toISOString() }));
}

/** Pour la direction et le service biomédical : des nombres. */
export async function summary(db: Db) {
  const today = localDate(new Date());
  const [counts, down] = await Promise.all([
    db.query<{
      in_service: number;
      out_of_service: number;
      open: number;
      waiting: number;
      late: number;
      cost: string;
    }>(
      `select
         (select count(*) from biomedical.assets where status = 'in_service')::int as in_service,
         (select count(*) from biomedical.assets where status = 'out_of_service')::int as out_of_service,
         (select count(*) from biomedical.interventions where kind = 'breakdown' and status in ${OPEN})::int as open,
         (select count(*) from biomedical.interventions where status = 'waiting')::int as waiting,
         (select count(*) from biomedical.maintenance_plans p join biomedical.assets a on a.id = p.asset_id
           where p.active and a.status <> 'retired' and p.next_due_on < $1)::int as late,
         (select coalesce(sum(cost), 0) from biomedical.interventions
           where status = 'done' and closed_at >= (date_trunc('year', $1::date::timestamp) - interval '3 hours') at time zone 'UTC') as cost`,
      [today],
    ),
    db.query<{ department_code: string; n: number }>(
      `select department_code, count(*)::int as n from biomedical.assets where status = 'out_of_service'
        group by department_code order by n desc, department_code`,
    ),
  ]);
  const c = counts.rows[0] as NonNullable<(typeof counts.rows)[0]>;
  return {
    inService: c.in_service,
    outOfService: c.out_of_service,
    openFaults: c.open,
    waiting: c.waiting,
    lateMaintenance: c.late,
    costThisYear: Number(c.cost),
    byDepartment: down.rows.map((r) => ({ departmentCode: r.department_code, count: r.n })),
  };
}
