import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { nextNumber } from "../../common/numbering.ts";
import { localDate } from "../../common/time.ts";
import type { Tx } from "../../db.ts";
import { DomainError } from "../../errors.ts";
import { appendEvent } from "../../events/outbox.ts";
import { requireDiagnosis } from "../catalog/clinical.ts";
import { closeStayByDeathIn, openStayIn } from "../hospitalization/service.ts";
import {
  markDeceasedIn,
  relatedPatientIds,
  requirePatientFile,
  type PatientSummary,
} from "../identity/interface.ts";
import type { DeathPlace } from "./schemas.ts";

/**
 * Interface du registre des décès pour les autres modules : la seule porte d'entrée pour déclarer un décès. Ce fichier ne
 * dépend pas des urgences, qui l'appellent.
 */

export type EventKind =
  "declared" | "corrected" | "authorized" | "received" | "moved" | "released" | "voided";

/** Trace dans le registre. `before` peut contenir la cause : il n'est rendu qu'aux médecins. */
export async function logEvent(
  tx: Tx,
  ctx: RequestContext,
  deathId: string,
  kind: EventKind,
  extra: { note?: string | null; before?: Record<string, unknown> } = {},
): Promise<void> {
  await tx.query(
    `insert into mortuary.death_events (death_id, kind, note, before, recorded_by, recorded_by_name)
     values ($1, $2, $3, $4, $5, $6)`,
    [
      deathId,
      kind,
      extra.note ?? null,
      extra.before ? JSON.stringify(extra.before) : null,
      ctx.user.id,
      ctx.user.name,
    ],
  );
}

const alreadyDeclared = () =>
  new DomainError("already_declared", "Ce décès est déjà déclaré.", 409);

/** Le jour du décès ne précède ni la naissance ni l'entrée au lit. L'heure d'entrée, saisie après coup, ne bloque pas. */
export function checkDates(
  diedAt: Date,
  patient: Pick<PatientSummary, "birthDate" | "ageEstimated">,
  admittedAt: Date | null,
): void {
  const day = localDate(diedAt);
  if (patient.birthDate && !patient.ageEstimated && day < patient.birthDate)
    throw new DomainError("before_birth", "La date du décès précède la naissance du patient.", 400);
  if (admittedAt && day < localDate(admittedAt))
    throw new DomainError(
      "before_admission",
      "La date du décès précède l'entrée du patient dans son lit.",
      400,
    );
}

interface DeathFacts {
  diedAt: Date;
  timeKnown?: boolean;
  place: DeathPlace;
  causeCodes?: readonly string[];
  medicoLegal: boolean | null;
}
export interface PatientDeathInput extends DeathFacts {
  patientId: string;
  /** Passage aux urgences terminé par ce décès. */
  encounterId?: string | null;
}

export async function checkCauses(tx: Tx, codes: readonly string[]): Promise<string[]> {
  const unique = [...new Set(codes)];
  for (const code of unique) await requireDiagnosis(tx, code);
  return unique;
}

/** Ligne du registre. Deux déclarations en même temps : la seconde ne s'écrit pas et reçoit un refus clair. */
export async function insertDeath(
  tx: Tx,
  ctx: RequestContext,
  subject: {
    patientId?: string;
    newborn?: { id: string; motherId: string };
    stayId?: string | null;
    encounterId?: string | null;
  },
  facts: DeathFacts,
): Promise<{ id: string; number: string }> {
  const causes = await checkCauses(tx, facts.causeCodes ?? []);
  const number = await nextNumber(tx, "mortuary", "death", "DC");
  const res = await tx.query<{ id: string }>(
    `insert into mortuary.deaths (number, kind, patient_id, newborn_id, mother_id, stay_id, encounter_id, died_at, time_known,
                                  place, cause_codes, medico_legal, certified_by, certified_by_name)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) on conflict do nothing returning id`,
    [
      number,
      subject.newborn ? "stillbirth" : "death",
      subject.patientId ?? null,
      subject.newborn?.id ?? null,
      subject.newborn?.motherId ?? null,
      subject.stayId ?? null,
      subject.encounterId ?? null,
      facts.diedAt,
      facts.timeKnown ?? true,
      facts.place,
      causes,
      facts.medicoLegal,
      ctx.user.id,
      ctx.user.name,
    ],
  );
  const id = res.rows[0]?.id;
  if (!id) throw alreadyDeclared();
  await logEvent(tx, ctx, id, "declared");
  await writeAudit(tx, ctx, {
    action: "death.declare",
    entityType: "death",
    entityId: id,
    patientId: subject.patientId ?? subject.newborn?.motherId ?? null,
    detail: { number, kind: subject.newborn ? "stillbirth" : "death" },
  });
  return { id, number };
}

/**
 * Décès d'un patient qui a un dossier, dans la transaction de l'appelant : le registre, le dossier marqué, le séjour terminé et
 * le lit libre. Rendez-vous, opérations, ordonnances et portail suivent l'événement `PatientDied`.
 */
export async function recordDeathIn(
  tx: Tx,
  ctx: RequestContext,
  input: PatientDeathInput,
): Promise<{ id: string; number: string }> {
  await requirePatientFile(tx, input.patientId); // dossier inconnu ou fusionné : refus clair avant tout verrou
  const family = await relatedPatientIds(tx, input.patientId);
  // Le séjour d'abord, puis le dossier : le même ordre que les autres écritures d'un séjour.
  await openStayIn(tx, family);
  const patient = await markDeceasedIn(tx, input.patientId, input.diedAt);
  const stays = await openStayIn(tx, family);
  const inBed = stays.find((s) => s.admittedAt);
  checkDates(input.diedAt, patient, inBed?.admittedAt ?? null);
  const death = await insertDeath(
    tx,
    ctx,
    {
      patientId: patient.id,
      stayId: (inBed ?? stays[0])?.id ?? null,
      encounterId: input.encounterId ?? null,
    },
    input,
  );
  for (const stay of stays)
    await closeStayByDeathIn(tx, ctx, stay.id, { id: death.id, diedAt: input.diedAt });
  await appendEvent(tx, ctx, {
    type: "PatientDied",
    patientId: patient.id,
    payload: { deathId: death.id, diedAt: input.diedAt.toISOString() },
  });
  return death;
}
