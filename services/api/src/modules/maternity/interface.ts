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

export interface Stillbirth {
  id: string;
  motherId: string;
  bornAt: Date;
  sex: "female" | "male" | "undetermined";
  /** Rang de naissance ; `null` pour un enfant seul. */
  rank: number | null;
}

/** Enfants mort-nés : ils n'ont pas de dossier, le registre des décès les nomme par leur mère. */
export async function stillbirths(
  tx: Tx | Db,
  newbornIds: readonly string[],
): Promise<Map<string, Stillbirth>> {
  const res = await tx.query<{
    id: string;
    mother_id: string;
    born_at: Date;
    sex: Stillbirth["sex"];
    rank: number;
    several: boolean;
  }>(
    `select n.id, p.patient_id as mother_id, d.delivered_at as born_at, n.sex, n.rank,
            exists (select 1 from maternity.newborns o where o.delivery_id = n.delivery_id and o.id <> n.id) as several
       from maternity.newborns n
       join maternity.deliveries d on d.id = n.delivery_id
       join maternity.pregnancies p on p.id = d.pregnancy_id
      where n.id = any($1::uuid[]) and n.vital_status = 'stillborn'`,
    [newbornIds],
  );
  return new Map(
    res.rows.map((r) => [
      r.id,
      {
        id: r.id,
        motherId: r.mother_id,
        bornAt: r.born_at,
        sex: r.sex,
        rank: r.several ? r.rank : null,
      },
    ]),
  );
}
