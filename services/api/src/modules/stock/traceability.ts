import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { can } from "../../auth/permissions.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { patientSummaries } from "../identity/interface.ts";
import {
  assertCanManage,
  checkThreshold,
  managedKinds,
  move,
  stockStatus,
  usableTotal,
  type ItemKind,
} from "./service.ts";

/* ------------------------------------------------------------------ traçabilité (F6-6) */

interface LotRow {
  id: string;
  item_code: string;
  label_fr: string;
  label_ar: string | null;
  kind: ItemKind;
  unit: string;
  lot_number: string;
  expires_on: string;
}
const LOT = `select l.id, l.item_code, i.label_fr, i.label_ar, i.kind, i.unit, l.lot_number, l.expires_on::text as expires_on
  from stock.lots l join stock.items i on i.code = l.item_code`;
const toLot = (ctx: RequestContext, r: LotRow) => ({
  lotId: r.id,
  itemCode: r.item_code,
  labelFr: r.label_fr,
  labelAr: r.label_ar,
  unit: r.unit,
  lotNumber: r.lot_number,
  expiresOn: r.expires_on,
  status: stockStatus(r.expires_on),
  /** Ce rôle gère cette famille d'articles : il peut compter ou retirer ce lot. */
  manageable: managedKinds(ctx.user.roles).includes(r.kind),
});

/** Recherche d'un lot par son numéro ou son article, même épuisé : un rappel arrive souvent après la fin du lot. */
export async function searchLots(db: Db, ctx: RequestContext, q: string) {
  const needle = q.replace(/[\\%_]/g, "\\$&");
  const res = await db.query<LotRow>(
    `${LOT} where l.lot_number ilike '%' || $1 || '%' or l.item_code ilike $1 || '%'
        or unaccent(lower(i.label_fr)) like '%' || unaccent(lower($1)) || '%' or i.label_ar like '%' || $1 || '%'
      order by l.created_at desc, l.lot_number limit 50`,
    [needle],
  );
  return res.rows.map((r) => toLot(ctx, r));
}

async function remainingOf(tx: Tx, lotId: string, lock = false) {
  const res = await tx.query<{ depot_code: string; name: string; quantity: number }>(
    `select s.depot_code, d.name, s.quantity from stock.stock_levels s join stock.depots d on d.code = s.depot_code
      where s.lot_id = $1 and s.quantity > 0 order by s.depot_code${lock ? " for update of s" : ""}`,
    [lotId],
  );
  return res.rows.map((r) => ({ depot: r.depot_code, depotName: r.name, quantity: r.quantity }));
}

/**
 * Patients concernés par un lot (rappel de lot) : délivrances sur ordonnance et consommations pour un patient.
 * Les noms ne vont qu'à qui a le droit de lire des patients ; les autres ont le nombre. Chaque consultation est tracée.
 */
export async function lotTrace(db: Db, ctx: RequestContext, lotId: string) {
  return withTransaction(db, async (tx) => {
    const lot = await tx.query<LotRow>(`${LOT} where l.id = $1`, [lotId]);
    const l = lot.rows[0];
    if (!l) throw notFound("Lot");
    const res = await tx.query<{
      patient_id: string | null;
      created_at: Date;
      quantity: number;
      kind: string;
      ref_type: string | null;
      ref_id: string | null;
      depot_code: string;
    }>(
      `select patient_id, created_at, -quantity as quantity, kind, ref_type, ref_id, depot_code
         from stock.movements where lot_id = $1 and kind in ('dispense', 'consume')
        order by created_at, id`,
      [lotId],
    );
    const named = res.rows.filter((r) => r.patient_id !== null);
    const ids = [...new Set(named.map((r) => r.patient_id as string))];
    const namesShown = can(ctx.user.roles, "patient:read");
    const people = namesShown ? await patientSummaries(tx, ids) : new Map();
    await writeAudit(tx, ctx, {
      action: "stock.lot-trace",
      entityType: "lot",
      entityId: lotId,
      detail: {
        itemCode: l.item_code,
        lotNumber: l.lot_number,
        patients: ids.length,
        namesShown,
      },
    });
    return {
      lot: { id: lotId, ...toLot(ctx, l) },
      remaining: await remainingOf(tx, lotId),
      patientCount: ids.length,
      namesShown,
      /** Unités sorties sans patient indiqué : la liste des patients ne les couvre pas. */
      withoutPatient: res.rows
        .filter((r) => r.patient_id === null)
        .reduce((n, r) => n + r.quantity, 0),
      uses: namesShown
        ? named.map((r) => ({
            at: r.created_at.toISOString(),
            kind: r.kind,
            quantity: r.quantity,
            refType: r.ref_type,
            refId: r.ref_id,
            depot: r.depot_code,
            patient: people.get(r.patient_id as string) ?? null,
          }))
        : [],
    };
  });
}

/** Retire de tous les dépôts ce qui reste d'un lot rappelé, abîmé ou périmé : il ne peut plus être délivré. */
export async function withdrawLot(db: Db, ctx: RequestContext, lotId: string, reason: string) {
  return withTransaction(db, async (tx) => {
    const lot = await tx.query<LotRow>(`${LOT} where l.id = $1`, [lotId]);
    const l = lot.rows[0];
    if (!l) throw notFound("Lot");
    assertCanManage(ctx, l.kind);
    const left = await remainingOf(tx, lotId, true);
    if (left.length === 0)
      throw new DomainError("lot_empty", "Il ne reste rien de ce lot en stock.", 409);
    const before = await usableTotal(tx, l.item_code);
    for (const d of left)
      await move(tx, ctx, {
        depot: d.depot,
        lotId,
        quantity: -d.quantity,
        kind: "adjustment",
        reason,
        refType: "withdrawal",
      });
    await writeAudit(tx, ctx, {
      action: "stock.withdraw",
      entityType: "lot",
      entityId: lotId,
      detail: { itemCode: l.item_code, lotNumber: l.lot_number, reason, depots: left },
    });
    await checkThreshold(tx, ctx, l.item_code, before);
    return { lotId, withdrawn: left.reduce((n, d) => n + d.quantity, 0) };
  });
}
