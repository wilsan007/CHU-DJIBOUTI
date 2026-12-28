import type { Db, Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";

/**
 * Interface du module identité pour les autres modules : ils ne lisent jamais ses tables.
 * Ces lectures n'écrivent pas dans l'audit : le module appelant trace l'action qui en découle.
 */

export interface PatientSummary {
  id: string;
  identifier: string;
  kind: "regular" | "provisional";
  name: string;
  givenName: string | null;
  familyName: string | null;
  birthDate: string | null;
  /** Âge déclaré : `birthDate` n'est alors qu'un repère de calcul, jamais une date à montrer. */
  ageEstimated: boolean;
  sex: "female" | "male" | null;
}

interface Row {
  id: string;
  identifier: string;
  kind: "regular" | "provisional";
  status: "active" | "merged";
  merged_into: string | null;
  given_name: string | null;
  family_name: string | null;
  birth_date: string | null;
  age_estimated: boolean;
  sex: "female" | "male" | null;
}

/** Naissance telle qu'on l'imprime : « 04/03/1985 », ou « ≈ 1985 » quand seul l'âge a été déclaré. */
export const birthText = (p: { birthDate: string | null; ageEstimated: boolean }): string => {
  if (!p.birthDate) return "";
  const [y, m, d] = p.birthDate.split("-");
  return p.ageEstimated ? `≈ ${y}` : `${d}/${m}/${y}`;
};

function summary(r: Row): PatientSummary {
  const name = [r.given_name, r.family_name].filter(Boolean).join(" ") || `Inconnu ${r.identifier}`;
  return {
    id: r.id,
    identifier: r.identifier,
    kind: r.kind,
    name,
    givenName: r.given_name,
    familyName: r.family_name,
    birthDate: r.birth_date,
    ageEstimated: r.age_estimated,
    sex: r.sex,
  };
}

/** Le patient existe et son dossier est actif. Un dossier fusionné est refusé : on utilise le dossier conservé. */
export async function requireActivePatient(tx: Tx | Db, id: string): Promise<PatientSummary> {
  const res = await tx.query<Row>(
    `select id, identifier, kind, status, merged_into, given_name, family_name, birth_date, age_estimated, sex
       from identity.patients where id = $1`,
    [id],
  );
  const row = res.rows[0];
  if (!row) throw notFound("Patient");
  if (row.status === "merged") {
    throw new DomainError(
      "patient_merged",
      "Ce dossier a été fusionné : utilisez le dossier conservé.",
      409,
      { survivorId: row.merged_into },
    );
  }
  return summary(row);
}

/** Identité de plusieurs patients (pour l'affichage). Les dossiers fusionnés renvoient le dossier conservé. */
export async function patientSummaries(
  tx: Tx | Db,
  ids: readonly string[],
): Promise<Map<string, PatientSummary>> {
  const out = new Map<string, PatientSummary>();
  if (ids.length === 0) return out;
  const res = await tx.query<Row>(
    `select id, identifier, kind, status, merged_into, given_name, family_name, birth_date, age_estimated, sex
       from identity.patients where id = any($1::uuid[])`,
    [[...new Set(ids)]],
  );
  const merged = res.rows.filter((r) => r.status === "merged").map((r) => r.id);
  for (const r of res.rows) out.set(r.id, summary(r));
  if (merged.length === 0) return out;
  // Patient inconnu rattaché à son vrai dossier, doublon fusionné : son nom d'aujourd'hui, pas « Inconnu U-000123 ».
  const kept = await tx.query<Row & { asked: string }>(
    `with recursive up(asked, id, merged_into) as (
       select id, id, merged_into from identity.patients where id = any($1::uuid[])
       union all
       select up.asked, p.id, p.merged_into from up join identity.patients p on p.id = up.merged_into
     )
     select up.asked, p.id, p.identifier, p.kind, p.status, p.merged_into, p.given_name, p.family_name, p.birth_date, p.age_estimated, p.sex
       from up join identity.patients p on p.id = up.id where up.merged_into is null`,
    [merged],
  );
  for (const r of kept.rows) out.set(r.asked, summary(r));
  return out;
}

/**
 * Le patient et tous les dossiers fusionnés dans le sien. Les modules qui gardent des données
 * immuables (factures, demandes) les retrouvent ainsi après une fusion, sans les réécrire.
 */
export async function relatedPatientIds(tx: Tx | Db, id: string): Promise<string[]> {
  const res = await tx.query<{ id: string }>(
    `with recursive up(id, merged_into) as (
       select id, merged_into from identity.patients where id = $1
       union all
       select p.id, p.merged_into from identity.patients p join up on p.id = up.merged_into
     ), root as (select id from up where merged_into is null limit 1),
     down(id) as (
       select id from root
       union all
       select p.id from identity.patients p join down on p.merged_into = down.id
     )
     select id from down`,
    [id],
  );
  return res.rows.length > 0 ? res.rows.map((r) => r.id) : [id];
}

/** Comme `relatedPatientIds`, pour toute une liste de travail en une seule requête. */
export async function relatedPatientIdsOf(
  tx: Tx | Db,
  ids: readonly string[],
): Promise<Map<string, string[]>> {
  const wanted = [...new Set(ids)];
  const out = new Map<string, string[]>(wanted.map((id) => [id, []]));
  if (wanted.length === 0) return out;
  const res = await tx.query<{ asked: string; id: string }>(
    `with recursive up(asked, id, merged_into) as (
       select id, id, merged_into from identity.patients where id = any($1::uuid[])
       union all
       select up.asked, p.id, p.merged_into from identity.patients p join up on p.id = up.merged_into
     ), down(asked, id) as (
       select asked, id from up where merged_into is null
       union all
       select down.asked, p.id from identity.patients p join down on p.merged_into = down.id
     )
     select asked, id from down`,
    [wanted],
  );
  for (const r of res.rows) out.get(r.asked)?.push(r.id);
  for (const [id, family] of out) if (family.length === 0) family.push(id);
  return out;
}

/**
 * Dossier actif qui remplace celui-ci : le même, ou le dossier conservé après une fusion. Pour continuer un travail déjà
 * commencé (séjour en cours, rendez-vous à reporter) quand le dossier a été fusionné entre-temps.
 */
export async function survivingPatient(tx: Tx | Db, id: string): Promise<PatientSummary> {
  const [root] = await relatedPatientIds(tx, id);
  return requireActivePatient(tx, root ?? id);
}

/**
 * Coordonnées pour un rappel : le numéro et le refus éventuel du patient. Après une fusion, ce sont celles du dossier
 * conservé : un rendez-vous pris avec l'ancien numéro respecte un refus donné depuis.
 */
export async function getReminderContact(
  tx: Tx | Db,
  id: string,
): Promise<{ phone: string | null; optOut: boolean } | null> {
  const res = await tx.query<{ phone: string | null; reminder_opt_out: boolean }>(
    "select phone, reminder_opt_out from identity.patients where id = $1",
    [(await relatedPatientIds(tx, id))[0] ?? id],
  );
  const r = res.rows[0];
  return r ? { phone: r.phone, optOut: r.reminder_opt_out } : null;
}

/**
 * Dossier actif portant ce numéro de dossier (un dossier fusionné renvoie le dossier conservé). Sert à la connexion du
 * portail patient : null si le numéro est inconnu, sans rien révéler de plus.
 */
export async function findActiveByIdentifier(
  tx: Tx | Db,
  identifier: string,
): Promise<PatientSummary | null> {
  const res = await tx.query<Row>(
    `select id, identifier, kind, status, merged_into, given_name, family_name, birth_date, age_estimated, sex
       from identity.patients where identifier = $1`,
    [identifier],
  );
  const row = res.rows[0];
  if (!row) return null;
  if (row.status === "merged" && row.merged_into) return requireActivePatient(tx, row.merged_into);
  return row.status === "active" ? summary(row) : null;
}

/** Téléphones de plusieurs patients, pour les joindre ; après une fusion, celui du dossier conservé. */
export async function patientPhones(
  tx: Tx | Db,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const res = await tx.query<{ asked: string; phone: string }>(
    `with recursive up(asked, phone, merged_into) as (
       select id, phone, merged_into from identity.patients where id = any($1::uuid[])
       union all
       select up.asked, p.phone, p.merged_into from up join identity.patients p on p.id = up.merged_into
     )
     select asked, phone from up where merged_into is null and phone is not null`,
    [[...new Set(ids)]],
  );
  return new Map(res.rows.map((r) => [r.asked, r.phone]));
}
