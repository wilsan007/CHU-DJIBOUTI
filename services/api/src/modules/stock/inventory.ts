import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { nextNumber } from "../../common/numbering.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import {
  assertCanManage,
  checkThreshold,
  managedKinds,
  move,
  requireDepot,
  usableTotal,
  type ItemKind,
} from "./service.ts";

/* ------------------------------------------------------------------ inventaire (F6-5) */

const lastMovement = async (tx: Tx | Db): Promise<number> =>
  Number(
    (await tx.query<{ id: string }>("select coalesce(max(id), 0)::text as id from stock.movements"))
      .rows[0]?.id ?? 0,
  );

/**
 * Feuille de comptage : les lots du dépôt SANS leur quantité, qui influencerait la personne qui compte. `mark` est le dernier
 * mouvement connu : il permet de dire, au moment des écarts, quels lots ont bougé pendant le comptage.
 */
export async function inventorySheet(db: Db, ctx: RequestContext, depot: string) {
  const d = await db.query<{ name: string }>(
    "select name from stock.depots where code = $1 and active",
    [depot],
  );
  const found = d.rows[0];
  if (!found) throw new DomainError("unknown_depot", "Dépôt inconnu ou inactif.", 400);
  const mark = await lastMovement(db);
  const lots = await db.query<{
    id: string;
    item_code: string;
    label_fr: string;
    label_ar: string | null;
    unit: string;
    lot_number: string;
    expires_on: string;
  }>(
    `select l.id, l.item_code, i.label_fr, i.label_ar, i.unit, l.lot_number, l.expires_on::text as expires_on
       from stock.stock_levels s join stock.lots l on l.id = s.lot_id join stock.items i on i.code = l.item_code
      where s.depot_code = $1 and s.quantity > 0 and i.kind = any($2::text[])
      order by i.label_fr, l.expires_on, l.lot_number`,
    [depot, managedKinds(ctx.user.roles)],
  );
  return {
    depot,
    depotName: found.name,
    mark,
    lots: lots.rows.map((l) => ({
      lotId: l.id,
      itemCode: l.item_code,
      labelFr: l.label_fr,
      labelAr: l.label_ar,
      unit: l.unit,
      lotNumber: l.lot_number,
      expiresOn: l.expires_on,
    })),
  };
}

export interface InventoryInput {
  depot: string;
  /** `expected` : quantité vue par la personne au moment des écarts ; si elle a changé depuis, rien n'est appliqué. */
  counts: {
    lotId: string;
    counted: number;
    expected?: number | undefined;
    /** Dernier mouvement connu quand CE lot a été compté (recompté), sinon celui de la feuille. */
    mark?: number | undefined;
  }[];
  reason?: string | undefined;
  mark?: number | undefined;
  /** Faux : calcule les écarts sans rien modifier. */
  apply: boolean;
}

export async function inventory(db: Db, ctx: RequestContext, input: InventoryInput) {
  return withTransaction(db, async (tx) => {
    await requireDepot(tx, input.depot);
    const reason = input.reason?.trim() ?? "";
    if (input.apply && reason.length < 5)
      throw new DomainError(
        "reason_required",
        "Un motif écrit est obligatoire pour ajuster le stock.",
        400,
      );
    const ids = input.counts.map((c) => c.lotId);
    if (new Set(ids).size !== ids.length)
      throw new DomainError("duplicate_lot", "Un lot figure deux fois dans le comptage.", 400);
    // Verrouillés ensemble et dans le même ordre : une sortie simultanée attend la fin de l'inventaire.
    const levels = await tx.query<{ lot_id: string; quantity: number }>(
      `select lot_id, quantity from stock.stock_levels where depot_code = $1 and lot_id = any($2::uuid[])
        order by lot_id for update`,
      [input.depot, ids],
    );
    const inStock = new Map(levels.rows.map((r) => [r.lot_id, r.quantity]));
    const lots = await tx.query<{
      id: string;
      item_code: string;
      lot_number: string;
      kind: ItemKind;
      moved: boolean;
    }>(
      `select l.id, l.item_code, l.lot_number, i.kind,
              exists (select 1 from stock.movements m
                       where m.lot_id = l.id and m.depot_code = $1 and m.id > c.mark) as moved
         from unnest($2::uuid[], $3::bigint[]) as c (lot_id, mark)
         join stock.lots l on l.id = c.lot_id join stock.items i on i.code = l.item_code`,
      [input.depot, ids, input.counts.map((c) => c.mark ?? input.mark ?? Number.MAX_SAFE_INTEGER)],
    );
    const known = new Map(lots.rows.map((r) => [r.id, r]));
    const gaps = input.counts.map((c) => {
      const r = known.get(c.lotId);
      if (!r) throw notFound("Lot");
      assertCanManage(ctx, r.kind);
      const expected = inStock.get(c.lotId) ?? 0;
      if (input.apply && c.expected !== undefined && c.expected !== expected)
        throw new DomainError(
          "stock_moved",
          `Le stock du lot ${r.lot_number} a changé depuis le calcul des écarts : recomptez ce lot.`,
          409,
        );
      return {
        lotId: c.lotId,
        itemCode: r.item_code,
        lotNumber: r.lot_number,
        expected,
        counted: c.counted,
        gap: c.counted - expected,
        moved: r.moved,
      };
    });
    if (!input.apply) return { applied: false, number: null, mark: await lastMovement(tx), gaps };

    const changed = gaps.filter((g) => g.gap !== 0);
    const number = await nextNumber(tx, "stock", "inventory", "INV");
    const before = new Map<string, number>();
    for (const g of changed)
      if (!before.has(g.itemCode)) before.set(g.itemCode, await usableTotal(tx, g.itemCode));
    for (const g of changed)
      await move(tx, ctx, {
        depot: input.depot,
        lotId: g.lotId,
        quantity: g.gap,
        kind: "adjustment",
        reason,
        refType: "inventory",
        refId: number,
      });
    const lines = changed.map(({ itemCode, lotNumber, expected, counted, gap }) => ({
      itemCode,
      lotNumber,
      expected,
      counted,
      gap,
    }));
    await tx.query(
      `insert into stock.inventories (number, depot_code, reason, counted, gaps, created_by, created_by_name)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [number, input.depot, reason, gaps.length, JSON.stringify(lines), ctx.user.id, ctx.user.name],
    );
    await writeAudit(tx, ctx, {
      action: "stock.adjust",
      entityType: "depot",
      entityId: input.depot,
      detail: { number, reason, gaps: lines },
    });
    for (const [itemCode, was] of before) await checkThreshold(tx, ctx, itemCode, was);
    return { applied: true, number, gaps };
  });
}

export async function listInventories(db: Db) {
  const res = await db.query<{
    number: string;
    depot_name: string;
    reason: string;
    counted: number;
    gaps: {
      itemCode: string;
      lotNumber: string;
      expected: number;
      counted: number;
      gap: number;
    }[];
    created_by_name: string | null;
    created_at: Date;
  }>(
    `select v.number, d.name as depot_name, v.reason, v.counted, v.gaps, v.created_by_name, v.created_at
       from stock.inventories v join stock.depots d on d.code = v.depot_code
      order by v.created_at desc, v.number desc limit 30`,
  );
  return res.rows.map((r) => ({
    number: r.number,
    depotName: r.depot_name,
    reason: r.reason,
    counted: r.counted,
    gaps: r.gaps,
    by: r.created_by_name,
    at: r.created_at.toISOString(),
  }));
}
