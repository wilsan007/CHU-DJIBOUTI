import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { nextNumber } from "../../common/numbering.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import {
  assertCanManage,
  move,
  requireDepot,
  requireItem,
  today,
  type ItemKind,
} from "./service.ts";

/* ------------------------------------------------------------------ commandes et réceptions (F6-4) */

export interface OrderInput {
  supplier: string;
  note?: string | undefined;
  lines: { itemCode: string; quantity: number }[];
}

export async function createPurchaseOrder(db: Db, ctx: RequestContext, input: OrderInput) {
  return withTransaction(db, async (tx) => {
    const codes = input.lines.map((l) => l.itemCode);
    if (new Set(codes).size !== codes.length)
      throw new DomainError("duplicate_drug", "Un article figure deux fois dans la commande.", 400);
    for (const l of input.lines) assertCanManage(ctx, (await requireItem(tx, l.itemCode)).kind);
    const number = await nextNumber(tx, "stock", "purchase_order", "CMD");
    const order = await tx.query<{ id: string }>(
      `insert into stock.purchase_orders (number, supplier, created_by, created_by_name, note)
       values ($1, $2, $3, $4, $5) returning id`,
      [number, input.supplier, ctx.user.id, ctx.user.name, input.note || null],
    );
    const id = order.rows[0]?.id as string;
    for (const l of input.lines) {
      await tx.query(
        "insert into stock.purchase_order_lines (order_id, item_code, ordered) values ($1, $2, $3)",
        [id, l.itemCode, l.quantity],
      );
    }
    await writeAudit(tx, ctx, {
      action: "stock.order",
      entityType: "purchase_order",
      entityId: id,
      detail: { number, supplier: input.supplier, lines: input.lines.length },
    });
    return getPurchaseOrder(tx, id);
  });
}

interface OrderRow {
  id: string;
  number: string;
  supplier: string;
  status: string;
  note: string | null;
  created_by: string;
  created_by_name: string | null;
  created_at: Date;
  cancelled_at: Date | null;
  cancelled_by_name: string | null;
  cancel_reason: string | null;
}

/** Commandes et leurs lignes, en deux requêtes quel que soit leur nombre. */
async function readOrders(tx: Tx | Db, where: string, params: unknown[]) {
  const orders = await tx.query<OrderRow>(
    `select id, number, supplier, status, note, created_by, created_by_name, created_at,
            cancelled_at, cancelled_by_name, cancel_reason
       from stock.purchase_orders where ${where} order by created_at desc, number desc limit 100`,
    params,
  );
  const lines = await tx.query<{
    id: string;
    order_id: string;
    item_code: string;
    ordered: number;
    received: number;
    label_fr: string;
    label_ar: string | null;
    kind: ItemKind;
    unit: string;
  }>(
    `select pl.id, pl.order_id, pl.item_code, pl.ordered, pl.received, i.label_fr, i.label_ar, i.kind, i.unit
       from stock.purchase_order_lines pl join stock.items i on i.code = pl.item_code
      where pl.order_id = any($1::uuid[]) order by pl.id`,
    [orders.rows.map((o) => o.id)],
  );
  return orders.rows.map((row) => ({
    id: row.id,
    number: row.number,
    supplier: row.supplier,
    status: row.status,
    note: row.note,
    createdBy: row.created_by,
    createdByName: row.created_by_name,
    createdAt: row.created_at.toISOString(),
    cancelled: row.cancelled_at
      ? {
          at: row.cancelled_at.toISOString(),
          by: row.cancelled_by_name,
          reason: row.cancel_reason,
        }
      : null,
    lines: lines.rows
      .filter((l) => l.order_id === row.id)
      .map((l) => ({
        lineId: l.id,
        itemCode: l.item_code,
        labelFr: l.label_fr,
        labelAr: l.label_ar,
        kind: l.kind,
        unit: l.unit,
        ordered: l.ordered,
        received: l.received,
      })),
  }));
}

export async function getPurchaseOrder(tx: Tx | Db, id: string) {
  const order = (await readOrders(tx, "id = $1", [id]))[0];
  if (!order) throw notFound("Commande");
  return order;
}

export async function listPurchaseOrders(db: Db, status?: string) {
  return readOrders(
    db,
    status === "open"
      ? "status in ('ordered', 'partially_received')"
      : "($1::text is null or status = $1)",
    status === "open" ? [] : [status ?? null],
  );
}

/** Annule une commande, ou solde celle dont le reste ne sera jamais livré. Ce qui est déjà reçu reste en stock. */
export async function cancelPurchaseOrder(db: Db, ctx: RequestContext, id: string, reason: string) {
  return withTransaction(db, async (tx) => {
    const locked = await tx.query("select 1 from stock.purchase_orders where id = $1 for update", [
      id,
    ]);
    if (!locked.rowCount) throw notFound("Commande");
    const order = await getPurchaseOrder(tx, id);
    for (const l of order.lines) assertCanManage(ctx, l.kind);
    if (order.status === "cancelled" || order.status === "received")
      throw new DomainError("order_closed", "Cette commande n'attend plus de livraison.", 409);
    await tx.query(
      `update stock.purchase_orders
          set status = 'cancelled', cancelled_at = now(), cancelled_by_name = $2, cancel_reason = $3 where id = $1`,
      [id, ctx.user.name, reason],
    );
    await writeAudit(tx, ctx, {
      action: "stock.order.cancel",
      entityType: "purchase_order",
      entityId: id,
      detail: { number: order.number, reason },
    });
    return getPurchaseOrder(tx, id);
  });
}

export interface ReceiptInput {
  depot: string;
  orderId?: string | undefined;
  lines: {
    itemCode: string;
    lotNumber: string;
    expiresOn: string;
    quantity: number;
  }[];
}

/**
 * Réception : numéro de lot et date de péremption obligatoires. Avec une commande, la quantité reçue ne peut pas
 * dépasser le reste à recevoir ; sans commande (don, dépannage), la réception est tracée comme telle.
 */
export async function receiveStock(db: Db, ctx: RequestContext, input: ReceiptInput) {
  return withTransaction(db, async (tx) => {
    await requireDepot(tx, input.depot);
    let order: { id: string; status: string } | null = null;
    if (input.orderId) {
      const o = await tx.query<{ id: string; status: string }>(
        "select id, status from stock.purchase_orders where id = $1 for update",
        [input.orderId],
      );
      order = o.rows[0] ?? null;
      if (!order) throw notFound("Commande");
      if (order.status === "cancelled" || order.status === "received")
        throw new DomainError("order_closed", "Cette commande n'attend plus de livraison.", 409);
    }
    const received: { itemCode: string; lotNumber: string; quantity: number }[] = [];
    for (const l of input.lines) {
      assertCanManage(ctx, (await requireItem(tx, l.itemCode)).kind);
      if (l.expiresOn < today())
        throw new DomainError(
          "already_expired",
          `Le lot ${l.lotNumber} est déjà périmé : réception refusée.`,
          400,
        );
      if (order) {
        const line = await tx.query<{ id: string; ordered: number; received: number }>(
          "select id, ordered, received from stock.purchase_order_lines where order_id = $1 and item_code = $2 for update",
          [order.id, l.itemCode],
        );
        const ol = line.rows[0];
        if (!ol)
          throw new DomainError(
            "not_ordered",
            `${l.itemCode} ne figure pas dans la commande.`,
            400,
          );
        if (ol.received + l.quantity > ol.ordered)
          throw new DomainError(
            "over_receipt",
            `Quantité reçue supérieure au reste à recevoir pour ${l.itemCode} (reste ${ol.ordered - ol.received}).`,
            409,
          );
        await tx.query(
          "update stock.purchase_order_lines set received = received + $2 where id = $1",
          [ol.id, l.quantity],
        );
      }
      await tx.query(
        `insert into stock.lots (item_code, lot_number, expires_on) values ($1, $2, $3)
           on conflict (item_code, lot_number) do nothing`,
        [l.itemCode, l.lotNumber, l.expiresOn],
      );
      const lot = await tx.query<{ id: string; expires_on: string }>(
        "select id, expires_on::text as expires_on from stock.lots where item_code = $1 and lot_number = $2",
        [l.itemCode, l.lotNumber],
      );
      const lotRow = lot.rows[0] as { id: string; expires_on: string };
      if (lotRow.expires_on !== l.expiresOn)
        throw new DomainError(
          "lot_expiry_mismatch",
          `Le lot ${l.lotNumber} existe déjà avec une autre date de péremption (${lotRow.expires_on}).`,
          409,
        );
      await move(tx, ctx, {
        depot: input.depot,
        lotId: lotRow.id,
        quantity: l.quantity,
        kind: "receipt",
        refType: order ? "purchase_order" : "direct_receipt",
        ...(order ? { refId: order.id } : {}),
      });
      received.push({ itemCode: l.itemCode, lotNumber: l.lotNumber, quantity: l.quantity });
    }
    if (order) {
      const open = await tx.query<{ n: string }>(
        "select count(*) as n from stock.purchase_order_lines where order_id = $1 and received < ordered",
        [order.id],
      );
      await tx.query("update stock.purchase_orders set status = $2 where id = $1", [
        order.id,
        Number(open.rows[0]?.n) === 0 ? "received" : "partially_received",
      ]);
    }
    await writeAudit(tx, ctx, {
      action: "stock.receive",
      entityType: order ? "purchase_order" : "depot",
      entityId: order?.id ?? input.depot,
      detail: { depot: input.depot, orderId: order?.id ?? null, lines: received },
    });
    return { received, order: order ? await getPurchaseOrder(tx, order.id) : null };
  });
}
