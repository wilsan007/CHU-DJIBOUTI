import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError } from "../../errors.ts";
import { appendEvent } from "../../events/outbox.ts";
import {
  patientSummaries,
  relatedPatientIds,
  requireActivePatient,
  type PatientSummary,
} from "./interface.ts";
import { normalizeName } from "./normalize.ts";

/**
 * Dossier d'un enfant né dans l'établissement, dans la transaction de l'accouchement. Le nom est provisoire (« Bébé de … »)
 * jusqu'à la déclaration du prénom ; le téléphone de la mère sert de contact. Sexe non déterminé : dossier provisoire.
 */
export async function createNewbornIn(
  tx: Tx,
  ctx: RequestContext,
  input: {
    motherId: string;
    sex: "female" | "male" | null;
    birthDate: string;
    /** Rang de naissance pour distinguer des jumeaux ; null pour un enfant seul. */
    rank: number | null;
  },
): Promise<{ id: string; identifier: string }> {
  const mother = await requireActivePatient(tx, input.motherId);
  const given = input.rank === null ? "Bébé" : `Bébé ${input.rank}`;
  const family = `de ${mother.name}`;
  const regular = input.sex !== null;
  const number = regular
    ? "lpad(nextval('identity.patient_number_seq')::text, 6, '0')"
    : "'U-' || lpad(nextval('identity.provisional_number_seq')::text, 6, '0')";
  const res = await tx.query<{ id: string; identifier: string }>(
    `insert into identity.patients
       (identifier, kind, given_name, family_name, sex, birth_date, phone, phone_digits, name_norm, name_provisional, created_by)
     select ${number}, $2, $3, $4, $5, $6, m.phone, m.phone_digits, $7, true, $8
       from identity.patients m where m.id = $1 returning id, identifier`,
    [
      mother.id,
      regular ? "regular" : "provisional",
      given,
      family,
      input.sex,
      input.birthDate,
      normalizeName(given, family),
      ctx.user.id,
    ],
  );
  const child = res.rows[0] as { id: string; identifier: string };
  await insertMother(tx, ctx, child.id, mother.id);
  await writeAudit(tx, ctx, {
    action: "patient.create-newborn",
    entityType: "patient",
    entityId: child.id,
    patientId: child.id,
    detail: { identifier: child.identifier, motherId: mother.id },
  });
  await appendEvent(tx, ctx, {
    type: "PatientCreated",
    patientId: child.id,
    payload: {
      fhirResource: `Patient/${child.id}`,
      identifier: child.identifier,
      kind: regular ? "regular" : "provisional",
    },
  });
  return child;
}

const insertMother = (tx: Tx, ctx: RequestContext, childId: string, motherId: string) =>
  tx.query(
    `insert into identity.relations (patient_id, related_id, kind, created_by) values ($1, $2, 'mother', $3)
       on conflict do nothing`,
    [childId, motherId, ctx.user.id],
  );

/** Rattache un enfant né ailleurs à sa mère. Un lien déjà posé ne change pas : l'erreur se corrige avec l'administration. */
export async function linkMother(
  db: Db,
  ctx: RequestContext,
  childId: string,
  motherId: string,
): Promise<void> {
  await withTransaction(db, async (tx) => {
    const child = await requireActivePatient(tx, childId);
    const mother = await requireActivePatient(tx, motherId);
    if (
      child.id === mother.id ||
      mother.sex !== "female" ||
      !mother.birthDate ||
      !child.birthDate ||
      mother.birthDate >= child.birthDate
    )
      throw new DomainError(
        "invalid_mother",
        "Ce dossier ne peut pas être celui de la mère : vérifiez le sexe et les dates de naissance.",
        409,
      );
    if (await motherOf(tx, child.id))
      throw new DomainError("mother_known", "La mère de cet enfant est déjà enregistrée.", 409);
    await insertMother(tx, ctx, child.id, mother.id);
    await writeAudit(tx, ctx, {
      action: "patient.link-mother",
      entityType: "patient",
      entityId: child.id,
      patientId: child.id,
      detail: { motherId: mother.id },
    });
  });
}

export async function motherOf(tx: Tx | Db, childId: string): Promise<PatientSummary | null> {
  const res = await tx.query<{ related_id: string }>(
    "select related_id from identity.relations where patient_id = any($1::uuid[]) and kind = 'mother' order by created_at limit 1",
    [await relatedPatientIds(tx, childId)],
  );
  const id = res.rows[0]?.related_id;
  if (!id) return null;
  const [root] = await relatedPatientIds(tx, id);
  return (await patientSummaries(tx, [root ?? id])).get(root ?? id) ?? null;
}

/** Déclaration du prénom et du nom d'un nouveau-né enregistré « Bébé de … ». Possible une seule fois. */
export async function nameNewborn(
  db: Db,
  ctx: RequestContext,
  id: string,
  name: { givenName: string; familyName: string },
): Promise<void> {
  await withTransaction(db, async (tx) => {
    await requireActivePatient(tx, id);
    const res = await tx.query(
      `update identity.patients set given_name = $2, family_name = $3, name_norm = $4, name_provisional = false,
              updated_at = now() where id = $1 and name_provisional`,
      [id, name.givenName, name.familyName, normalizeName(name.givenName, name.familyName)],
    );
    if (!res.rowCount)
      throw new DomainError("name_known", "Le nom de ce patient est déjà enregistré.", 409);
    await writeAudit(tx, ctx, {
      action: "patient.name-newborn",
      entityType: "patient",
      entityId: id,
      patientId: id,
    });
  });
}

export async function hasProvisionalName(tx: Tx | Db, id: string): Promise<boolean> {
  const res = await tx.query<{ name_provisional: boolean }>(
    "select name_provisional from identity.patients where id = $1",
    [id],
  );
  return res.rows[0]?.name_provisional ?? false;
}
