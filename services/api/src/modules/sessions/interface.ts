import type { Db, Tx } from "../../db.ts";

/** Ce que les tickets et les stocks lisent des séances (P5-03). Ce fichier n'importe aucun autre module. */

/** Unités d'actes déjà utilisées par des séances, clé « ticket acte ». `done` : seulement les séances terminées. */
export async function usedUnits(
  tx: Tx | Db,
  ticketIds: readonly string[],
  done = false,
): Promise<Map<string, number>> {
  if (ticketIds.length === 0) return new Map();
  const res = await tx.query<{ ticket_id: string; act_code: string; n: number }>(
    `select ticket_id, act_code, count(*)::int as n from sessions.sessions
      where ticket_id = any($1::uuid[]) and ($2 = false or status = 'done') group by ticket_id, act_code`,
    [[...new Set(ticketIds)], done],
  );
  return new Map(res.rows.map((r) => [`${r.ticket_id} ${r.act_code}`, r.n]));
}

/**
 * Séances payées sur ce ticket qui restent à faire : en cours, ou à venir tant que le programme du patient continue. Zéro
 * quand l'acte n'est suivi par aucun programme : le ticket se termine alors à la main, comme avant.
 */
export async function unfinishedSessions(
  tx: Tx | Db,
  patientIds: readonly string[],
  ticketId: string,
  items: readonly { actCode: string; quantity: number }[],
): Promise<number> {
  const res = await tx.query<{ act_code: string }>(
    `select act_code from sessions.programmes
      where patient_id = any($1::uuid[]) and act_code = any($2::text[]) and status = 'active'
     union select act_code from sessions.sessions where ticket_id = $3 and status = 'in_progress'`,
    [patientIds, items.map((i) => i.actCode), ticketId],
  );
  const followed = new Set(res.rows.map((r) => r.act_code));
  const done = await usedUnits(tx, [ticketId], true);
  return items
    .filter((i) => followed.has(i.actCode))
    .reduce(
      (sum, i) => sum + Math.max(0, i.quantity - (done.get(`${ticketId} ${i.actCode}`) ?? 0)),
      0,
    );
}
