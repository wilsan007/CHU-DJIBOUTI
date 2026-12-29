import type { Tx } from "../../db.ts";

/** Passage de chacune de ces demandes de prestations. */
export async function orderEncounters(
  tx: Tx,
  orderIds: readonly string[],
): Promise<Map<string, string>> {
  const res = await tx.query<{ id: string; encounter_id: string }>(
    "select id, encounter_id from orders.service_orders where id = any($1::uuid[])",
    [orderIds],
  );
  return new Map(res.rows.map((r) => [r.id, r.encounter_id]));
}
