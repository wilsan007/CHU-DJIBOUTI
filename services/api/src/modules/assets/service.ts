import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { parseCsv } from "../../common/csv.ts";
import { nextNumber } from "../../common/numbering.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { listDepartments, requireDepartment } from "../catalog/service.ts";
import {
  AMBULANCE_ELSEWHERE,
  AssetCode,
  AssetFields,
  isAmbulance,
  type AssetInput,
  type CATEGORIES,
} from "./schemas.ts";

/** Biens durables ordinaires (les appareils médicaux sont dans le module biomédical) : où ils sont, combien, et ce qui est en panne. */

type Category = (typeof CATEGORIES)[number];
const LIST_LIMIT = 300;

interface AssetRow {
  code: string;
  label: string;
  category: Category;
  department_code: string | null;
  floor: number | null;
  room: string | null;
  quantity: number;
  brand: string | null;
  serial_number: string | null;
  acquired_on: string | null;
  note: string | null;
  retired_at: Date | null;
  down: number;
  faulty: number;
}

const toAsset = (r: AssetRow) => ({
  code: r.code,
  label: r.label,
  category: r.category,
  departmentCode: r.department_code,
  floor: r.floor,
  room: r.room,
  quantity: r.quantity,
  brand: r.brand,
  serialNumber: r.serial_number,
  acquiredOn: r.acquired_on,
  note: r.note,
  retired: r.retired_at !== null,
  down: r.down,
  faulty: r.faulty,
});

/**
 * Un bien avec son état. Un même bien peut avoir un défaut puis tomber en panne : il compte alors une seule fois, hors
 * service.
 */
const WITH_STATE = `
  select a.code, a.label, a.category, a.department_code, a.floor, a.room, a.quantity, a.brand, a.serial_number,
         a.acquired_on::text as acquired_on, a.note, a.retired_at,
         least(a.quantity, f.blocking)::int as down,
         least(a.quantity - least(a.quantity, f.blocking), f.minor)::int as faulty
    from assets.items a
   cross join lateral (
     select coalesce(sum(quantity) filter (where blocking), 0) as blocking,
            coalesce(sum(quantity) filter (where not blocking), 0) as minor
       from assets.faults where asset_code = a.code and status <> 'closed') f`;

export async function listAssets(
  db: Db,
  filter: {
    department?: string | undefined;
    category?: string | undefined;
    state?: string | undefined;
    q?: string | undefined;
  },
) {
  const res = await db.query<AssetRow>(
    `select * from (${WITH_STATE}) s
      where retired_at is null
        and ($1::text is null or coalesce(department_code, '-') = $1)
        and ($2::text is null or category = $2)
        and ($3::text is null or ($3 = 'down' and down > 0) or ($3 = 'faulty' and faulty > 0)
             or ($3 = 'ok' and down = 0 and faulty = 0))
        and ($4::text is null or strpos(unaccent(lower(concat_ws(' ', code, label, brand, serial_number, room))), unaccent(lower($4))) > 0)
      order by label, code limit $5`,
    [
      filter.department ?? null,
      filter.category ?? null,
      filter.state ?? null,
      filter.q || null,
      LIST_LIMIT + 1,
    ],
  );
  return {
    assets: res.rows.slice(0, LIST_LIMIT).map(toAsset),
    /** Vrai : la liste est coupée, il faut préciser la recherche. */
    more: res.rows.length > LIST_LIMIT,
  };
}

/** Nombres par service, sans aucun nom : pour l'écran des biens et pour la direction. */
export async function assetSummary(db: Db) {
  const [res, departments, open] = await Promise.all([
    db.query<{ department_code: string | null; total: number; down: number; faulty: number }>(
      `select department_code, sum(quantity)::int as total, sum(down)::int as down, sum(faulty)::int as faulty
         from (${WITH_STATE}) s where retired_at is null group by department_code`,
    ),
    listDepartments(db),
    db.query<{ n: number }>(
      "select count(*)::int as n from assets.faults where status <> 'closed'",
    ),
  ]);
  const names = new Map(departments.map((d) => [d.code, d]));
  const rows = res.rows.map((r) => {
    const d = r.department_code === null ? undefined : names.get(r.department_code);
    return {
      code: r.department_code,
      nameFr: d?.nameFr ?? null,
      nameAr: d?.nameAr ?? null,
      total: r.total,
      down: r.down,
      faulty: r.faulty,
    };
  });
  const sum = (key: "total" | "down" | "faulty"): number => rows.reduce((n, r) => n + r[key], 0);
  return {
    total: sum("total"),
    down: sum("down"),
    faulty: sum("faulty"),
    openFaults: open.rows[0]?.n ?? 0,
    departments: rows,
  };
}

/** Services où ranger un bien : l'agent qui gère les biens n'a pas forcément accès au catalogue. */
export async function assetDepartments(db: Db) {
  return (await listDepartments(db))
    .filter((d) => d.active)
    .map((d) => ({ code: d.code, nameFr: d.nameFr, nameAr: d.nameAr }));
}

/* ------------------------------------------------------------------ pannes : lecture */

interface FaultRow {
  id: string;
  number: string;
  asset_code: string;
  label: string;
  department_code: string | null;
  room: string | null;
  floor: number | null;
  quantity: number;
  blocking: boolean;
  description: string;
  status: "open" | "in_progress" | "closed";
  reported_by_name: string | null;
  reported_at: Date;
  started_by_name: string | null;
  started_at: Date | null;
  outcome: string | null;
  closing_note: string | null;
  closed_by_name: string | null;
  closed_at: Date | null;
}
const FAULTS = `
  select f.id, f.number, f.asset_code, a.label, a.department_code, a.room, a.floor, f.quantity, f.blocking, f.description,
         f.status, f.reported_by_name, f.reported_at, f.started_by_name, f.started_at, f.outcome, f.closing_note,
         f.closed_by_name, f.closed_at
    from assets.faults f join assets.items a on a.code = f.asset_code`;

const toFault = (r: FaultRow) => ({
  id: r.id,
  number: r.number,
  assetCode: r.asset_code,
  label: r.label,
  departmentCode: r.department_code,
  room: r.room,
  floor: r.floor,
  quantity: r.quantity,
  blocking: r.blocking,
  description: r.description,
  status: r.status,
  reportedByName: r.reported_by_name,
  reportedAt: r.reported_at.toISOString(),
  startedByName: r.started_by_name,
  startedAt: r.started_at?.toISOString() ?? null,
  outcome: r.outcome,
  closingNote: r.closing_note,
  closedByName: r.closed_by_name,
  closedAt: r.closed_at?.toISOString() ?? null,
});

/** Les pannes en cours, celles qui bloquent d'abord ; ou les dernières closes. */
export async function listFaults(db: Db, closed: boolean) {
  const res = await db.query<FaultRow>(
    closed
      ? `${FAULTS} where f.status = 'closed' order by f.closed_at desc limit 100`
      : `${FAULTS} where f.status <> 'closed' order by f.blocking desc, f.reported_at limit 300`,
  );
  return res.rows.map(toFault);
}

export async function getAsset(db: Tx | Db, code: string) {
  const res = await db.query<AssetRow>(`${WITH_STATE} where a.code = $1`, [code]);
  const row = res.rows[0];
  if (!row) throw notFound(`Bien ${code}`);
  const faults = await db.query<FaultRow>(
    `${FAULTS} where f.asset_code = $1 order by (f.status = 'closed'), f.reported_at desc limit 50`,
    [code],
  );
  const removals = await db.query<{
    quantity: number;
    reason: string;
    removed_by_name: string | null;
    removed_at: Date;
  }>(
    "select quantity, reason, removed_by_name, removed_at from assets.removals where asset_code = $1 order by id desc limit 50",
    [code],
  );
  return {
    ...toAsset(row),
    faults: faults.rows.map(toFault),
    removals: removals.rows.map((r) => ({
      quantity: r.quantity,
      reason: r.reason,
      removedByName: r.removed_by_name,
      removedAt: r.removed_at.toISOString(),
    })),
  };
}

/* ------------------------------------------------------------------ écritures */

interface Locked {
  code: string;
  quantity: number;
  department_code: string | null;
}

/** Toute écriture commence ici : le bien est verrouillé, donc ses pannes et son nombre ne bougent pas entre-temps. */
async function lock(tx: Tx, code: string): Promise<Locked> {
  const res = await tx.query<Locked & { retired_at: Date | null }>(
    "select code, quantity, department_code, retired_at from assets.items where code = $1 for update",
    [code],
  );
  const row = res.rows[0];
  if (!row) throw notFound(`Bien ${code}`);
  if (row.retired_at)
    throw new DomainError("asset_retired", "Ce bien est sorti de l'inventaire.", 409);
  return row;
}

/** Unités déjà signalées, par gravité. */
async function openUnits(tx: Tx, code: string): Promise<{ blocking: number; minor: number }> {
  const res = await tx.query<{ blocking: number; minor: number }>(
    `select coalesce(sum(quantity) filter (where blocking), 0)::int as blocking,
            coalesce(sum(quantity) filter (where not blocking), 0)::int as minor
       from assets.faults where asset_code = $1 and status <> 'closed'`,
    [code],
  );
  return res.rows[0] as { blocking: number; minor: number };
}

async function assertCovers(tx: Tx, code: string, quantity: number): Promise<void> {
  const open = await openUnits(tx, code);
  if (quantity < Math.max(open.blocking, open.minor))
    throw new DomainError(
      "asset_faults_open",
      "Il resterait moins de biens que de pannes ouvertes : closez d'abord ces pannes.",
      409,
    );
}

function refuseAmbulance(a: AssetInput): void {
  if (isAmbulance(a))
    throw new DomainError("asset_ambulance", `Pas ici : ${AMBULANCE_ELSEWHERE}.`, 409);
}

const values = (a: AssetInput) => [
  a.label,
  a.category,
  a.departmentCode,
  a.floor,
  a.room,
  a.quantity,
  a.brand,
  a.serialNumber,
  a.acquiredOn,
  a.note,
];

/** Une seule requête, quel que soit le nombre de biens : la base peut être distante. */
async function insertAssets(
  tx: Tx,
  ctx: RequestContext,
  list: readonly (AssetInput & { code: string })[],
): Promise<void> {
  const res = await tx.query(
    `insert into assets.items (code, label, category, department_code, floor, room, quantity, brand, serial_number,
                               acquired_on, note, created_by, created_by_name)
     select code, label, category, "departmentCode", floor, room, quantity, brand, "serialNumber", "acquiredOn", note, $2, $3
       from jsonb_to_recordset($1::jsonb) as x(code text, label text, category text, "departmentCode" text, floor int,
            room text, quantity int, brand text, "serialNumber" text, "acquiredOn" date, note text)
     on conflict (code) do nothing`,
    [JSON.stringify(list), ctx.user.id, ctx.user.name],
  );
  if (res.rowCount !== list.length)
    throw new DomainError("asset_exists", "Ce code est déjà utilisé par un autre bien.", 409);
}

export async function createAsset(
  db: Db,
  ctx: RequestContext,
  input: AssetInput & { code?: string | undefined },
) {
  refuseAmbulance(input);
  return withTransaction(db, async (tx) => {
    if (input.departmentCode) await requireDepartment(tx, input.departmentCode);
    const code = input.code ?? (await nextNumber(tx, "assets", "item", "BIEN"));
    await insertAssets(tx, ctx, [{ ...input, code }]);
    await writeAudit(tx, ctx, {
      action: "asset.create",
      entityType: "asset",
      entityId: code,
      detail: { department: input.departmentCode, quantity: input.quantity },
    });
    return getAsset(tx, code);
  });
}

/** Correction ou déplacement. Moins de biens qu'avant : c'est une sortie, qui demande un motif. */
export async function updateAsset(db: Db, ctx: RequestContext, code: string, input: AssetInput) {
  refuseAmbulance(input);
  return withTransaction(db, async (tx) => {
    const old = await lock(tx, code);
    if (input.departmentCode && input.departmentCode !== old.department_code)
      await requireDepartment(tx, input.departmentCode);
    if (input.quantity < old.quantity)
      throw new DomainError(
        "asset_removal_needed",
        "Pour diminuer le nombre, utilisez « Sortir de l'inventaire » avec un motif.",
        409,
      );
    await tx.query(
      `update assets.items set label = $2, category = $3, department_code = $4, floor = $5, room = $6, quantity = $7,
              brand = $8, serial_number = $9, acquired_on = $10, note = $11 where code = $1`,
      [code, ...values(input)],
    );
    await writeAudit(tx, ctx, {
      action: "asset.update",
      entityType: "asset",
      entityId: code,
      detail: {
        department: input.departmentCode,
        previousDepartment: old.department_code,
        quantity: input.quantity,
        previousQuantity: old.quantity,
      },
    });
    return getAsset(tx, code);
  });
}

async function remove(
  tx: Tx,
  ctx: RequestContext,
  asset: Locked,
  out: { quantity: number; reason: string; faultId?: string },
): Promise<void> {
  if (out.quantity > asset.quantity)
    throw new DomainError(
      "asset_quantity",
      `Il n'y a que ${asset.quantity} bien(s) sur cette ligne.`,
      409,
    );
  const left = asset.quantity - out.quantity;
  await assertCovers(tx, asset.code, left);
  await tx.query(
    "update assets.items set quantity = $2, retired_at = case when $2 = 0 then now() end where code = $1",
    [asset.code, left],
  );
  await tx.query(
    `insert into assets.removals (asset_code, quantity, reason, fault_id, removed_by, removed_by_name)
     values ($1, $2, $3, $4, $5, $6)`,
    [asset.code, out.quantity, out.reason, out.faultId ?? null, ctx.user.id, ctx.user.name],
  );
}

export async function removeAsset(
  db: Db,
  ctx: RequestContext,
  code: string,
  input: { quantity: number; reason: string },
) {
  return withTransaction(db, async (tx) => {
    await remove(tx, ctx, await lock(tx, code), input);
    await writeAudit(tx, ctx, {
      action: "asset.remove",
      entityType: "asset",
      entityId: code,
      detail: input,
    });
    return getAsset(tx, code);
  });
}

export async function reportFault(
  db: Db,
  ctx: RequestContext,
  code: string,
  input: { description: string; blocking: boolean; quantity: number },
) {
  return withTransaction(db, async (tx) => {
    const asset = await lock(tx, code);
    const open = await openUnits(tx, code);
    const already = input.blocking ? open.blocking : open.minor;
    if (already + input.quantity > asset.quantity)
      throw new DomainError(
        already > 0 ? "fault_already_reported" : "asset_quantity",
        already > 0
          ? "Cette panne est déjà signalée : elle est dans la liste des pannes de ce bien."
          : `Il n'y a que ${asset.quantity} bien(s) sur cette ligne.`,
        409,
      );
    const number = await nextNumber(tx, "assets", "fault", "PAN");
    const res = await tx.query<{ id: string }>(
      `insert into assets.faults (number, asset_code, quantity, blocking, description, reported_by, reported_by_name)
       values ($1, $2, $3, $4, $5, $6, $7) returning id`,
      [number, code, input.quantity, input.blocking, input.description, ctx.user.id, ctx.user.name],
    );
    await writeAudit(tx, ctx, {
      action: "asset.fault.report",
      entityType: "asset",
      entityId: code,
      detail: { number, blocking: input.blocking, quantity: input.quantity },
    });
    return { id: res.rows[0]?.id as string, number };
  });
}

/** Le bien d'abord, la panne ensuite : le même ordre partout, donc jamais deux personnes qui s'attendent. */
async function lockFault(tx: Tx, id: string) {
  const found = await tx.query<{ asset_code: string }>(
    "select asset_code from assets.faults where id = $1",
    [id],
  );
  const code = found.rows[0]?.asset_code;
  if (!code) throw notFound("Panne");
  const asset = await lock(tx, code);
  const res = await tx.query<{ number: string; status: string; quantity: number }>(
    "select number, status, quantity from assets.faults where id = $1",
    [id],
  );
  const fault = res.rows[0] as { number: string; status: string; quantity: number };
  if (fault.status === "closed")
    throw new DomainError("fault_closed", "Cette panne est déjà close.", 409);
  return { asset, fault };
}

export async function startFault(db: Db, ctx: RequestContext, id: string) {
  return withTransaction(db, async (tx) => {
    const { asset, fault } = await lockFault(tx, id);
    if (fault.status !== "open")
      throw new DomainError("fault_started", "Cette panne est déjà prise en charge.", 409);
    await tx.query(
      "update assets.faults set status = 'in_progress', started_at = now(), started_by_name = $2 where id = $1",
      [id, ctx.user.name],
    );
    await writeAudit(tx, ctx, {
      action: "asset.fault.start",
      entityType: "asset",
      entityId: asset.code,
      detail: { number: fault.number },
    });
    return { id, status: "in_progress" as const };
  });
}

/** Réparé, sans panne constatée, ou mis au rebut : dans ce dernier cas les biens quittent l'inventaire. */
export async function closeFault(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: { outcome: "repaired" | "scrapped" | "unfounded"; note: string },
) {
  return withTransaction(db, async (tx) => {
    const { asset, fault } = await lockFault(tx, id);
    const close = `update assets.faults set status = 'closed', outcome = $2, closing_note = $3, closed_at = now(), closed_by = $4,
                          closed_by_name = $5 where status <> 'closed'`;
    const args = [input.outcome, input.note, ctx.user.id, ctx.user.name];
    await tx.query(`${close} and id = $1`, [id, ...args]);
    if (input.outcome === "scrapped") {
      // Le dernier bien de la ligne disparaît : ses autres défauts n'ont plus d'objet.
      if (fault.quantity === asset.quantity)
        await tx.query(`${close} and asset_code = $1`, [asset.code, ...args]);
      await remove(tx, ctx, asset, { quantity: fault.quantity, reason: input.note, faultId: id });
    }
    await writeAudit(tx, ctx, {
      action: "asset.fault.close",
      entityType: "asset",
      entityId: asset.code,
      detail: { number: fault.number, outcome: input.outcome, quantity: fault.quantity },
    });
    return { id, status: "closed" as const, outcome: input.outcome };
  });
}

/* ------------------------------------------------------------------ import */

const HEADER = "code,nom,famille,service,etage,chambre,nombre,marque,numero_serie,achat,remarque";
const FAMILIES: Record<string, Category> = {
  mobilier: "furniture",
  informatique: "it",
  vehicule: "vehicle",
  autre: "other",
};
const FIELD_NAMES: Record<string, string> = {
  label: "nom manquant ou trop long",
  category:
    "famille : mobilier, informatique, vehicule ou autre (un appareil médical s'ajoute dans « Biomédical »)",
  floor: "étage : un nombre entier (0 pour le rez-de-chaussée)",
  room: "chambre trop longue",
  quantity: "nombre invalide (1 seul bien par numéro de série)",
  brand: "marque trop longue",
  serialNumber: "numéro de série trop long",
  acquiredOn: "date d'achat invalide (AAAA-MM-JJ, pas dans le futur)",
  note: "remarque trop longue",
};

/** Premier inventaire : les lignes justes entrent, les autres sont rendues avec leur raison. Un code connu n'est pas écrasé. */
export async function importAssets(db: Db, ctx: RequestContext, csv: string) {
  const rows = parseCsv(csv);
  if ((rows.shift() ?? []).map((c) => c.trim()).join(",") !== HEADER)
    throw new DomainError("bad_header", `En-tête attendu : ${HEADER}`, 400);
  return withTransaction(db, async (tx) => {
    const departments = new Set(
      (await listDepartments(tx)).filter((d) => d.active).map((d) => d.code),
    );
    const taken = new Set(
      (
        await tx.query<{ code: string }>(
          "select code from assets.items where code = any($1::text[])",
          [rows.map((r) => (r[0] ?? "").trim().toUpperCase())],
        )
      ).rows.map((r) => r.code),
    );
    const rejected: { line: number; code: string; errors: string[] }[] = [];
    const accepted: (AssetInput & { code: string })[] = [];
    let unnamed = 0;
    for (const [index, cells] of rows.entries()) {
      const [code, label, family, service, floor, room, count, brand, serial, bought, note] =
        cells.map((c) => c.trim() || undefined);
      const errors: string[] = [];
      const parsedCode = code === undefined ? undefined : AssetCode.safeParse(code);
      if (parsedCode && !parsedCode.success) errors.push("code invalide");
      const finalCode = parsedCode?.data;
      if (finalCode && taken.has(finalCode)) errors.push("ce code existe déjà");
      if (service && !departments.has(service.toUpperCase()))
        errors.push(`service inconnu : ${service}`);
      const input = AssetFields.safeParse({
        label,
        category: FAMILIES[(family ?? "").toLowerCase().replace("é", "e")],
        departmentCode: service?.toUpperCase(),
        floor: floor === undefined ? undefined : Number(floor),
        room,
        quantity: count === undefined ? undefined : Number(count),
        brand,
        serialNumber: serial,
        acquiredOn: bought,
        note,
      });
      if (!input.success)
        for (const key of new Set(input.error.issues.map((i) => String(i.path[0]))))
          errors.push(FIELD_NAMES[key] ?? `${key} invalide`);
      if (input.success && isAmbulance(input.data)) errors.push(AMBULANCE_ELSEWHERE);
      if (errors.length > 0 || !input.success) {
        rejected.push({ line: index + 2, code: code ?? "", errors });
        continue;
      }
      if (finalCode) taken.add(finalCode);
      else unnamed += 1;
      accepted.push({ ...input.data, code: finalCode ?? "" });
    }
    if (unnamed > 0) {
      const last = await tx.query<{ value: string }>(
        `insert into assets.counters (name, value) values ('item', $1)
           on conflict (name) do update set value = assets.counters.value + $1 returning value`,
        [unnamed],
      );
      let next = Number(last.rows[0]?.value) - unnamed;
      for (const a of accepted)
        if (a.code === "") a.code = `BIEN-${String((next += 1)).padStart(6, "0")}`;
    }
    if (accepted.length > 0) await insertAssets(tx, ctx, accepted);
    const imported = accepted.length;
    await writeAudit(tx, ctx, {
      action: "asset.import",
      entityType: "asset",
      detail: { total: rows.length, imported, rejected: rejected.length },
    });
    return { total: rows.length, imported, rejected };
  });
}
