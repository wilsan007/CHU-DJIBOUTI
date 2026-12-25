import { toJson } from "../../common/rows.ts";
import type { Db, Tx } from "../../db.ts";

/** Interface du module maternité pour les autres modules : ils ne lisent jamais ses tables. */
export interface Birth {
  patientId: string;
  bornAt: string;
  mode: string;
  weightG: number | null;
  lengthCm: number | null;
  headCm: number | null;
  apgar1: number | null;
  apgar5: number | null;
  apgar10: number | null;
  resuscitated: boolean | null;
  observations: string | null;
}

const COLUMNS = `n.patient_id, d.delivered_at as born_at, d.mode, n.weight_g, n.length_cm, n.head_cm, n.apgar1, n.apgar5,
  n.apgar10, n.resuscitated, n.observations`;
const toBirth = (r: Record<string, unknown>): Birth =>
  toJson(r, ["length_cm", "head_cm"]) as unknown as Birth;

/** Naissance d'un enfant né dans l'établissement (null : né ailleurs, ou avant ce module). */
export async function birthOf(tx: Tx | Db, patientIds: readonly string[]): Promise<Birth | null> {
  const res = await tx.query<Record<string, unknown>>(
    `select ${COLUMNS} from maternity.newborns n join maternity.deliveries d on d.id = n.delivery_id
      where n.patient_id = any($1::uuid[]) limit 1`,
    [patientIds],
  );
  return res.rows[0] ? toBirth(res.rows[0]) : null;
}

/** Enfants nés vivants depuis `days` jours. */
export async function recentBirths(tx: Tx | Db, days: number): Promise<Birth[]> {
  const res = await tx.query<Record<string, unknown>>(
    `select ${COLUMNS} from maternity.newborns n join maternity.deliveries d on d.id = n.delivery_id
      where n.patient_id is not null and d.delivered_at >= now() - make_interval(days => $1)
      order by d.delivered_at desc limit 100`,
    [days],
  );
  return res.rows.map(toBirth);
}
