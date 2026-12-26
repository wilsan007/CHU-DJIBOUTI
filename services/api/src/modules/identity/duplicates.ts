import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { withTransaction, type Db } from "../../db.ts";
import { requireActivePatient } from "./interface.ts";
import { PATIENT_COLUMNS, toPatient, type Patient, type PatientRow } from "./types.ts";

export interface DuplicatePair {
  score: number;
  patients: [Patient, Patient];
}

const CANDIDATE = (p: "a" | "b"): string =>
  `${p}.status = 'active' and ${p}.kind = 'regular' and not ${p}.name_provisional and ${p}.name_norm <> ''`;

/**
 * Dossiers actifs qui se ressemblent assez pour être la même personne : même sexe, noms proches, naissances à deux ans près,
 * et au moins un point commun exact (téléphone, date de naissance connue, ou nom complet). Ce point commun borne la
 * recherche : comparer chaque nom à tous les autres serait trop long (200 000 fiches fictives : environ une seconde).
 * Les noms provisoires (« Bébé de … ») et les paires déjà déclarées différentes sont écartés.
 */
export async function listDuplicates(
  db: Db,
  limit: number,
): Promise<{ pairs: DuplicatePair[]; more: boolean }> {
  const res = await db.query<{ a: string; b: string; score: number }>(
    `with near as (
       select a.id as a, b.id as b, similarity(a.name_norm, b.name_norm) as score
         from identity.patients a join identity.patients b
           on b.phone_digits = a.phone_digits and b.sex = a.sex and b.id > a.id
        where ${CANDIDATE("a")} and ${CANDIDATE("b")} and abs(a.birth_date - b.birth_date) <= 731
       union all
       select a.id, b.id, similarity(a.name_norm, b.name_norm)
         from identity.patients a join identity.patients b
           on b.birth_date = a.birth_date and b.sex = a.sex and b.id > a.id
        where ${CANDIDATE("a")} and ${CANDIDATE("b")} and not a.age_estimated and not b.age_estimated
       union all
       select a.id, b.id, 1
         from identity.patients a join identity.patients b
           on b.name_norm = a.name_norm and b.sex = a.sex and b.id > a.id
        where ${CANDIDATE("a")} and ${CANDIDATE("b")} and abs(a.birth_date - b.birth_date) <= 731
     )
     select a, b, max(score) as score from near n
      where score >= 0.6
        and not exists (select 1 from identity.distinct_pairs d where d.first_id = n.a and d.second_id = n.b)
      group by a, b
      -- D'abord les paires qui ont le plus de points communs (téléphone, naissance, nom).
      order by count(*) desc, score desc, a, b limit $1`,
    [limit + 1],
  );
  const rows = res.rows.slice(0, limit);
  const found = await db.query<PatientRow>(
    `select ${PATIENT_COLUMNS} from identity.patients where id = any($1::uuid[])`,
    [[...new Set(rows.flatMap((r) => [r.a, r.b]))]],
  );
  const byId = new Map(found.rows.map((r) => [r.id, toPatient(r)]));
  const pairs: DuplicatePair[] = [];
  for (const r of rows) {
    const a = byId.get(r.a);
    const b = byId.get(r.b);
    if (a && b) pairs.push({ score: Number(r.score), patients: [a, b] });
  }
  return { pairs, more: res.rows.length > limit };
}

/** « Ce ne sont pas les mêmes personnes » : la paire n'est plus proposée. La fusion reste possible par la recherche. */
export async function markDistinct(
  db: Db,
  ctx: RequestContext,
  ids: readonly [string, string],
): Promise<void> {
  await withTransaction(db, async (tx) => {
    const [first, second] = [...ids].sort() as [string, string];
    const a = await requireActivePatient(tx, first);
    const b = await requireActivePatient(tx, second);
    const res = await tx.query(
      `insert into identity.distinct_pairs (first_id, second_id, created_by, created_by_name)
       values ($1, $2, $3, $4) on conflict do nothing`,
      [a.id, b.id, ctx.user.id, ctx.user.name],
    );
    if (!res.rowCount) return;
    await writeAudit(tx, ctx, {
      action: "patient.distinct",
      entityType: "patient",
      entityId: a.id,
      patientId: a.id,
      detail: { otherId: b.id, otherIdentifier: b.identifier },
    });
  });
}
