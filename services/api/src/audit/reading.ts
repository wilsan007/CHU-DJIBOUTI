import type { Db, Tx } from "../db.ts";

/**
 * Volume de lecture tiré du journal d'audit. Une « lecture » : une action qui ouvre, relit ou imprime le dossier d'un patient.
 * Chercher un patient dans le journal lui-même (`audit.read`) compte aussi : le journal dit qui il est et où il est suivi.
 * Ne renvoie que des nombres : ni nom, ni identifiant de patient.
 */
const READING = "action ~ '\\.(read|history|print)$'";
/** Les comptes du système et l'espace patient (chacun y lit son propre dossier) ne sont pas des agents. */
const AGENT = "actor_id not like 'patient:%' and actor_id not like 'system:%'";

export interface ReadingVolume {
  userId: string;
  lastHour: number;
  lastDay: number;
}

/** Agents qui ont ouvert au moins `hour` dossiers différents en une heure, ou `day` en 24 heures. */
export async function readingVolumes(
  db: Db | Tx,
  min: { hour: number; day: number },
): Promise<ReadingVolume[]> {
  const res = await db.query<{ actor_id: string; h: number; d: number }>(
    `select actor_id,
            (count(distinct patient_id) filter (where at > now() - interval '1 hour'))::int as h,
            count(distinct patient_id)::int as d
       from audit.log
      where at > now() - interval '24 hours' and patient_id is not null and ${READING} and ${AGENT}
      group by actor_id
     having count(distinct patient_id) filter (where at > now() - interval '1 hour') >= $1
         or count(distinct patient_id) >= $2`,
    [min.hour, min.day],
  );
  return res.rows.map((r) => ({ userId: r.actor_id, lastHour: r.h, lastDay: r.d }));
}

/** Dossiers différents ouverts par une personne depuis une date, dans la limite des dernières `hours` heures. */
export async function patientsReadBy(
  db: Db | Tx,
  userId: string,
  hours: number,
  since: Date,
): Promise<number> {
  const res = await db.query<{ n: number }>(
    `select count(distinct patient_id)::int as n from audit.log
      where actor_id = $1 and patient_id is not null and ${READING}
        and at > greatest(now() - make_interval(hours => $2), $3::timestamptz)`,
    [userId, hours, since.toISOString()],
  );
  return res.rows[0]?.n ?? 0;
}

export interface ReadingProfile {
  hours: { at: string; patients: number }[];
  actions: { action: string; count: number }[];
}

/** Ce que la personne a lu dans les 24 heures qui précèdent `until` : par heure et par type de lecture. */
export async function readingProfile(
  db: Db | Tx,
  userId: string,
  until: Date,
): Promise<ReadingProfile> {
  const scope = `from audit.log where actor_id = $1 and patient_id is not null and ${READING}
     and at > $2::timestamptz - interval '24 hours' and at <= $2::timestamptz`;
  const args = [userId, until.toISOString()];
  const hours = await db.query<{ h: Date; n: number }>(
    `select date_trunc('hour', at) as h, count(distinct patient_id)::int as n ${scope} group by 1 order by 1`,
    args,
  );
  const actions = await db.query<{ action: string; n: number }>(
    `select action, count(*)::int as n ${scope} group by 1 order by 2 desc, 1`,
    args,
  );
  return {
    hours: hours.rows.map((r) => ({ at: r.h.toISOString(), patients: r.n })),
    actions: actions.rows.map((r) => ({ action: r.action, count: r.n })),
  };
}

/** Nombre de lectures d'un type, par une personne, sur ces dossiers et pendant cette période. */
export async function countReads(
  db: Db | Tx,
  input: { userId: string; patientIds: string[]; action: string; from: string; to: string },
): Promise<number> {
  const res = await db.query<{ n: number }>(
    `select count(*)::int as n from audit.log
      where actor_id = $1 and patient_id = any($2::uuid[]) and action = $3 and at between $4 and $5`,
    [input.userId, input.patientIds, input.action, input.from, input.to],
  );
  return res.rows[0]?.n ?? 0;
}
