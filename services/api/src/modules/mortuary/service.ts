import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { can } from "../../auth/permissions.ts";
import { localDate, localDays } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { requireDiagnosis } from "../catalog/clinical.ts";
import { closeByDeathIn, reopenAfterDeathIn as reopenVisitIn } from "../emergency/service.ts";
import {
  reopenAfterDeathIn as reopenStayIn,
  stayPlaces,
  stayRef,
} from "../hospitalization/service.ts";
import { patientSummaries, setDeceasedIn, type PatientSummary } from "../identity/interface.ts";
import { createProvisionalIn } from "../identity/service.ts";
import { stillbirths, type Stillbirth } from "../maternity/interface.ts";
import { checkCauses, checkDates, insertDeath, logEvent, recordDeathIn } from "./interface.ts";
import { renderCertificate } from "./print.ts";
import type {
  AuthorizationInput,
  CertificateInput,
  CorrectInput,
  CustodyInput,
  DeathPlace,
  DeclareInput,
  LabelInput,
  ListInput,
  MoveInput,
  ReleaseInput,
  VoidDeathInput,
} from "./schemas.ts";

interface DeathRow {
  id: string;
  number: string;
  kind: "death" | "stillbirth";
  patient_id: string | null;
  newborn_id: string | null;
  mother_id: string | null;
  stay_id: string | null;
  encounter_id: string | null;
  died_at: Date;
  time_known: boolean;
  place: DeathPlace;
  cause_codes: string[];
  medico_legal: boolean | null;
  authorization_reference: string | null;
  authorization_authority: string | null;
  authorized_on: string | null;
  authorization_by_name: string | null;
  certified_by_name: string | null;
  certified_at: Date;
  version: number;
  voided_at: Date | null;
  voided_by_name: string | null;
  void_reason: string | null;
}
interface CustodyRow {
  death_id: string;
  location: string | null;
  received_by_name: string | null;
  received_at: Date;
  belongings: string | null;
  released_to: string | null;
  released_to_link: string | null;
  released_document: string | null;
  released_checks: string[];
  released_by_name: string | null;
  released_at: Date | null;
  ended_at: Date | null;
}
const COLS = `id, number, kind, patient_id, newborn_id, mother_id, stay_id, encounter_id, died_at, time_known, place, cause_codes,
  medico_legal, authorization_reference, authorization_authority, authorized_on::text as authorized_on, authorization_by_name,
  certified_by_name, certified_at, version, voided_at, voided_by_name, void_reason`;

/** Verrouille la déclaration : tout ce qui la concerne (garde, remise, correction, annulation) se suit, jamais ensemble. */
async function lockDeath(tx: Tx, id: string): Promise<DeathRow> {
  const res = await tx.query<DeathRow>(
    `select ${COLS} from mortuary.deaths where id = $1 for update`,
    [id],
  );
  const row = res.rows[0];
  if (!row) throw notFound("Déclaration de décès");
  if (row.voided_at)
    throw new DomainError("death_voided", "Cette déclaration de décès est annulée.", 409);
  return row;
}
const custodyOf = async (tx: Tx | Db, id: string): Promise<CustodyRow | undefined> =>
  (await tx.query<CustodyRow>("select * from mortuary.custody where death_id = $1", [id])).rows[0];

const audit = (tx: Tx, ctx: RequestContext, action: string, d: DeathRow, detail = {}) =>
  writeAudit(tx, ctx, {
    action,
    entityType: "death",
    entityId: d.id,
    patientId: d.patient_id ?? d.mother_id,
    detail: { number: d.number, ...detail },
  });

/* ------------------------------------------------------------------ déclaration */

export async function declare(db: Db, ctx: RequestContext, input: DeclareInput) {
  return withTransaction(db, async (tx) => {
    const facts = {
      timeKnown: input.timeKnown,
      place: input.place,
      causeCodes: input.causeCodes,
      medicoLegal: input.medicoLegal,
    };
    if (input.newbornId) {
      const born = (await stillbirths(tx, [input.newbornId])).get(input.newbornId);
      if (!born)
        throw new DomainError(
          "not_stillborn",
          "Cet enfant n'est pas inscrit comme mort-né dans l'accouchement : déclarez le décès dans son propre dossier.",
          409,
        );
      return insertDeath(
        tx,
        ctx,
        { newborn: { id: born.id, motherId: born.motherId } },
        { ...facts, diedAt: born.bornAt },
      );
    }
    const diedAt = new Date(input.diedAt as string);
    const patientId =
      input.patientId ?? (await createProvisionalIn(tx, ctx, input.unknown ?? {})).id;
    const encounterId = await closeByDeathIn(tx, ctx, patientId, diedAt);
    return recordDeathIn(tx, ctx, { ...facts, patientId, diedAt, encounterId });
  });
}

/** Correction par un médecin, avec son motif ; les valeurs d'avant restent dans le registre. */
export async function correct(db: Db, ctx: RequestContext, id: string, input: CorrectInput) {
  await withTransaction(db, async (tx) => {
    const d = await lockDeath(tx, id);
    if (d.version !== input.version)
      throw new DomainError(
        "version_conflict",
        "Cette déclaration vient d'être modifiée : rechargez-la avant de la corriger.",
        409,
      );
    if (d.medico_legal !== input.medicoLegal && (await custodyOf(tx, id))?.released_at)
      throw new DomainError(
        "already_released",
        "Le corps est déjà remis : le caractère médico-légal ne change plus.",
        409,
      );
    const diedAt = d.kind === "stillbirth" ? d.died_at : new Date(input.diedAt);
    if (d.patient_id) {
      const patient = (await patientSummaries(tx, [d.patient_id])).get(d.patient_id);
      const admittedAt = d.stay_id ? (await stayRef(tx, d.stay_id)).admittedAt : null;
      if (patient) checkDates(diedAt, patient, admittedAt);
    }
    const causes = await checkCauses(tx, input.causeCodes);
    await tx.query(
      `update mortuary.deaths set died_at = $2, time_known = $3, place = $4, cause_codes = $5, medico_legal = $6,
              version = version + 1 where id = $1`,
      [id, diedAt, input.timeKnown, input.place, causes, input.medicoLegal],
    );
    if (d.patient_id && diedAt.getTime() !== d.died_at.getTime())
      await setDeceasedIn(tx, d.patient_id, diedAt);
    await logEvent(tx, ctx, id, "corrected", {
      note: input.reason,
      before: {
        diedAt: d.died_at.toISOString(),
        timeKnown: d.time_known,
        place: d.place,
        causeCodes: d.cause_codes,
        medicoLegal: d.medico_legal,
      },
    });
    await audit(tx, ctx, "death.correct", d);
  });
}

/**
 * Déclaration faite par erreur : annulée avec son motif, jamais effacée. Le dossier redevient celui d'un patient vivant, le
 * séjour et le passage aux urgences reprennent. Rendez-vous, ordonnances et traitements arrêtés ne reviennent pas seuls.
 */
export async function voidDeath(db: Db, ctx: RequestContext, id: string, input: VoidDeathInput) {
  return withTransaction(db, async (tx) => {
    const d = await lockDeath(tx, id);
    await tx.query(
      `update mortuary.deaths set voided_at = now(), voided_by = $2, voided_by_name = $3, void_reason = $4,
              version = version + 1 where id = $1`,
      [id, ctx.user.id, ctx.user.name, input.reason],
    );
    // Un corps déjà remis l'est resté : seule une garde en cours s'arrête et libère sa place.
    await tx.query(
      "update mortuary.custody set ended_at = now() where death_id = $1 and released_at is null",
      [id],
    );
    if (d.patient_id) await setDeceasedIn(tx, d.patient_id, null);
    if (d.stay_id) await reopenStayIn(tx, ctx, d.stay_id, d.id, input.bedCode);
    if (d.encounter_id) await reopenVisitIn(tx, ctx, d.encounter_id, input.reason);
    await logEvent(tx, ctx, id, "voided", { note: input.reason });
    await audit(tx, ctx, "death.void", d, { reason: input.reason });
    return { id };
  });
}

/* ------------------------------------------------------------------ morgue */

export async function authorize(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: AuthorizationInput,
) {
  await withTransaction(db, async (tx) => {
    const d = await lockDeath(tx, id);
    if (d.medico_legal !== true)
      throw new DomainError(
        "not_medico_legal",
        "Ce décès n'est pas déclaré médico-légal : aucune autorisation n'est attendue.",
        409,
      );
    if (d.authorization_reference)
      throw new DomainError("already_authorized", "L'autorisation est déjà enregistrée.", 409);
    if (input.authorizedOn < localDate(d.died_at))
      throw new DomainError("before_death", "L'autorisation précède le décès.", 400);
    await tx.query(
      `update mortuary.deaths set authorization_reference = $2, authorization_authority = $3, authorized_on = $4,
              authorization_by = $5, authorization_by_name = $6, authorization_at = now(), version = version + 1 where id = $1`,
      [id, input.reference, input.authority, input.authorizedOn, ctx.user.id, ctx.user.name],
    );
    await logEvent(tx, ctx, id, "authorized", { note: `${input.reference} — ${input.authority}` });
    await audit(tx, ctx, "death.authorize", d, { reference: input.reference });
  });
}

/** Place libre et active, verrouillée : deux corps envoyés à la même place en même temps, un seul passe. */
async function takePlace(tx: Tx, code: string): Promise<void> {
  const place = await tx.query<{ active: boolean }>(
    "select active from mortuary.places where code = $1 for update",
    [code],
  );
  if (!place.rows[0]?.active)
    throw new DomainError("unknown_place", "Place inconnue ou retirée du service.", 400);
  const taken = await tx.query(
    "select 1 from mortuary.custody where location = $1 and released_at is null and ended_at is null",
    [code],
  );
  if (taken.rowCount) throw new DomainError("place_occupied", "Cette place est déjà occupée.", 409);
}

export async function receive(db: Db, ctx: RequestContext, id: string, input: CustodyInput) {
  await withTransaction(db, async (tx) => {
    const d = await lockDeath(tx, id);
    if (await custodyOf(tx, id))
      throw new DomainError("already_received", "Ce corps est déjà reçu à la morgue.", 409);
    const at = input.receivedAt ? new Date(input.receivedAt) : new Date();
    if (at < d.died_at)
      throw new DomainError("before_death", "La réception précède l'heure du décès.", 400);
    if (input.location) await takePlace(tx, input.location);
    await tx.query(
      `insert into mortuary.custody (death_id, location, received_by, received_by_name, received_at, belongings)
       values ($1, $2, $3, $4, $5, $6)`,
      [id, input.location, ctx.user.id, ctx.user.name, at, input.belongings ?? null],
    );
    await logEvent(tx, ctx, id, "received", { note: input.location });
    await audit(tx, ctx, "death.receive", d, { location: input.location });
  });
}

async function inCustody(tx: Tx, id: string): Promise<CustodyRow> {
  const c = await custodyOf(tx, id);
  if (!c)
    throw new DomainError("not_in_custody", "Ce corps n'est pas encore reçu à la morgue.", 409);
  if (c.released_at)
    throw new DomainError("already_released", "Ce corps a déjà été remis.", 409, {
      releasedAt: c.released_at.toISOString(),
    });
  return c;
}

export async function move(db: Db, ctx: RequestContext, id: string, input: MoveInput) {
  await withTransaction(db, async (tx) => {
    const d = await lockDeath(tx, id);
    const c = await inCustody(tx, id);
    if (c.location === input.location)
      throw new DomainError("same_place", "Le corps est déjà à cette place.", 400);
    if (input.location) await takePlace(tx, input.location);
    await tx.query("update mortuary.custody set location = $2 where death_id = $1", [
      id,
      input.location,
    ]);
    await logEvent(tx, ctx, id, "moved", {
      note: `${c.location ?? "—"} → ${input.location ?? "—"} : ${input.reason}`,
    });
    await audit(tx, ctx, "death.move", d, { from: c.location, to: input.location });
  });
}

/** Ce qui empêche la remise, hors vérifications à cocher. Une facture impayée n'en fait jamais partie (D-11). */
const blockerOf = (
  d: Pick<DeathRow, "medico_legal" | "authorization_reference">,
): "medico_legal_unknown" | "authorization_required" | null =>
  d.medico_legal === null
    ? "medico_legal_unknown"
    : d.medico_legal && !d.authorization_reference
      ? "authorization_required"
      : null;

/** Remise du corps. Le verrou sur la déclaration fait passer deux agents l'un après l'autre : le second est refusé. */
export async function release(db: Db, ctx: RequestContext, id: string, input: ReleaseInput) {
  await withTransaction(db, async (tx) => {
    const d = await lockDeath(tx, id);
    await inCustody(tx, id);
    const blocker = blockerOf(d);
    if (blocker === "medico_legal_unknown")
      throw new DomainError(
        blocker,
        "Le médecin n'a pas encore dit si ce décès est médico-légal : le corps ne peut pas être remis.",
        409,
      );
    if (blocker === "authorization_required")
      throw new DomainError(
        blocker,
        "Décès médico-légal : enregistrez d'abord l'autorisation de remise.",
        409,
      );
    const missing = (await listChecks(tx)).filter(
      (c) => c.active && !input.checks.includes(c.code),
    );
    if (missing.length > 0)
      throw new DomainError(
        "checks_missing",
        `Vérifications à faire avant la remise : ${missing.map((c) => c.labelFr).join(", ")}.`,
        409,
        { checks: missing.map((c) => c.code) },
      );
    await tx.query(
      `update mortuary.custody set released_to = $2, released_to_link = $3, released_document = $4, released_checks = $5,
              released_by = $6, released_by_name = $7, released_at = now() where death_id = $1`,
      [
        id,
        input.releasedTo,
        input.link ?? null,
        input.document,
        [...new Set(input.checks)],
        ctx.user.id,
        ctx.user.name,
      ],
    );
    await logEvent(tx, ctx, id, "released");
    await audit(tx, ctx, "death.release", d);
  });
}

/* ------------------------------------------------------------------ lecture */

/** Déclaration en vigueur d'une de ces personnes (interne : annonce après une fusion). */
export async function activeDeathOf(
  tx: Tx | Db,
  patientIds: readonly string[],
): Promise<{ id: string; diedAt: Date } | null> {
  const res = await tx.query<{ id: string; died_at: Date }>(
    "select id, died_at from mortuary.deaths where patient_id = any($1::uuid[]) and voided_at is null limit 1",
    [patientIds],
  );
  const row = res.rows[0];
  return row ? { id: row.id, diedAt: row.died_at } : null;
}

/** Le strict nécessaire pour reconnaître la personne ; un enfant mort-né est nommé par sa mère. */
function personOf(
  d: DeathRow,
  people: Map<string, PatientSummary>,
  births: Map<string, Stillbirth>,
) {
  const p = people.get((d.patient_id ?? d.mother_id) as string);
  const born = d.newborn_id ? births.get(d.newborn_id) : undefined;
  const sex = d.kind === "death" ? (p?.sex ?? null) : born?.sex;
  return {
    /** Dossier du défunt ; `null` pour un enfant mort-né. */
    patientId: d.kind === "death" ? (p?.id ?? d.patient_id) : null,
    /** Nom du défunt, ou de la mère d'un enfant mort-né. */
    name: p?.name ?? "",
    identifier: p?.identifier ?? "",
    unidentified: d.kind === "death" && p?.kind === "provisional",
    sex: sex === "undetermined" || sex === undefined ? null : sex,
    birthDate: d.kind === "death" ? (p?.birthDate ?? null) : null,
    ageEstimated: p?.ageEstimated ?? false,
    birthRank: born?.rank ?? null,
  };
}

function toLine(
  d: DeathRow,
  c: CustodyRow | undefined,
  people: Map<string, PatientSummary>,
  births: Map<string, Stillbirth>,
) {
  return {
    id: d.id,
    number: d.number,
    kind: d.kind,
    person: personOf(d, people, births),
    diedAt: d.died_at.toISOString(),
    timeKnown: d.time_known,
    place: d.place,
    medicoLegal: d.medico_legal,
    authorized: d.authorization_reference !== null,
    voided: d.voided_at !== null,
    custody: c
      ? {
          location: c.location,
          receivedAt: c.received_at.toISOString(),
          releasedAt: c.released_at?.toISOString() ?? null,
        }
      : null,
  };
}

const namesFor = async (tx: Tx | Db, rows: readonly DeathRow[]) =>
  Promise.all([
    patientSummaries(
      tx,
      rows.map((r) => (r.patient_id ?? r.mother_id) as string),
    ),
    stillbirths(
      tx,
      rows.flatMap((r) => r.newborn_id ?? []),
    ),
  ]);

export async function listDeaths(db: Db, ctx: RequestContext, q: ListInput) {
  const res = await db.query<DeathRow>(
    q.open === "true"
      ? `select ${COLS} from mortuary.deaths d where voided_at is null
            and not exists (select 1 from mortuary.custody c where c.death_id = d.id and c.released_at is not null)
          order by died_at desc limit 500`
      : `select ${COLS} from mortuary.deaths where ${localDays("died_at", "$1", "$2")} order by died_at desc limit 500`,
    q.open === "true" ? [] : [q.from, q.to],
  );
  const custody = await db.query<CustodyRow>(
    "select * from mortuary.custody where death_id = any($1::uuid[])",
    [res.rows.map((r) => r.id)],
  );
  const byDeath = new Map(custody.rows.map((c) => [c.death_id, c]));
  const [people, births] = await namesFor(db, res.rows);
  await writeAudit(db, ctx, {
    action: "death.list",
    entityType: "death",
    detail: { count: res.rows.length, open: q.open === "true" },
  });
  return { deaths: res.rows.map((d) => toLine(d, byDeath.get(d.id), people, births)) };
}

export async function getDeath(db: Db, ctx: RequestContext, id: string) {
  return withTransaction(db, async (tx) => {
    const res = await tx.query<DeathRow>(`select ${COLS} from mortuary.deaths where id = $1`, [id]);
    const d = res.rows[0];
    if (!d) throw notFound("Déclaration de décès");
    const c = await custodyOf(tx, id);
    const [people, births] = await namesFor(tx, [d]);
    const events = await tx.query<{
      kind: string;
      note: string | null;
      before: Record<string, unknown> | null;
      recorded_by_name: string | null;
      recorded_at: Date;
    }>(
      "select kind, note, before, recorded_by_name, recorded_at from mortuary.death_events where death_id = $1 order by id",
      [id],
    );
    const roles = ctx.user.roles;
    const seesCause = can(roles, "death:cause");
    const seesStay = d.stay_id !== null && can(roles, "stay:read");
    const causes = [];
    if (seesCause) for (const code of d.cause_codes) causes.push(await requireDiagnosis(tx, code));
    await audit(tx, ctx, "death.read", d);
    return {
      ...toLine(d, c, people, births),
      version: d.version,
      certifiedBy: d.certified_by_name,
      certifiedAt: d.certified_at.toISOString(),
      // Réservés aux médecins : absents (et non vides) pour les autres.
      ...(seesCause ? { causes } : {}),
      ...(seesStay && d.stay_id
        ? {
            stay: {
              id: d.stay_id,
              number: (await stayPlaces(tx, [d.stay_id])).get(d.stay_id)?.number ?? "",
            },
          }
        : {}),
      authorization: d.authorization_reference
        ? {
            reference: d.authorization_reference,
            authority: d.authorization_authority,
            authorizedOn: d.authorized_on,
            by: d.authorization_by_name,
          }
        : null,
      custody: c
        ? {
            location: c.location,
            receivedAt: c.received_at.toISOString(),
            receivedBy: c.received_by_name,
            belongings: c.belongings,
            releasedAt: c.released_at?.toISOString() ?? null,
            releasedTo: c.released_to,
            releasedToLink: c.released_to_link,
            releasedDocument: c.released_document,
            releasedBy: c.released_by_name,
          }
        : null,
      blocker: blockerOf(d),
      voidedAt: d.voided_at?.toISOString() ?? null,
      voidedBy: d.voided_by_name,
      voidReason: d.void_reason,
      events: events.rows.map((e) => ({
        kind: e.kind,
        note: e.note,
        by: e.recorded_by_name,
        at: e.recorded_at.toISOString(),
        ...(seesCause && e.before ? { before: e.before } : {}),
      })),
    };
  });
}

/** Pour la direction : des nombres, aucun nom ni numéro. */
export async function summary(db: Db, from: string, to: string) {
  const [counts, now] = await Promise.all([
    db.query<{ kind: string; place: DeathPlace; n: number }>(
      `select kind, place, count(*)::int as n from mortuary.deaths
        where voided_at is null and ${localDays("died_at", "$1", "$2")} group by kind, place`,
      [from, to],
    ),
    db.query<{ n: number; waiting: number }>(
      `select count(*)::int as n,
              (count(*) filter (where d.medico_legal is null or (d.medico_legal and d.authorization_reference is null)))::int as waiting
         from mortuary.custody c join mortuary.deaths d on d.id = c.death_id
        where c.released_at is null and c.ended_at is null`,
    ),
  ]);
  const sum = (keep: (r: { kind: string; place: DeathPlace }) => boolean) =>
    counts.rows.filter(keep).reduce((n, r) => n + r.n, 0);
  return {
    from,
    to,
    deaths: sum((r) => r.kind === "death"),
    stillbirths: sum((r) => r.kind === "stillbirth"),
    byPlace: Object.fromEntries(
      (["ward", "emergency", "theatre", "arrival", "other"] as const).map((p) => [
        p,
        sum((r) => r.kind === "death" && r.place === p),
      ]),
    ),
    inCustody: now.rows[0]?.n ?? 0,
    waitingDecision: now.rows[0]?.waiting ?? 0,
  };
}

export async function certificate(db: Db, ctx: RequestContext, id: string): Promise<string> {
  return withTransaction(db, async (tx) => {
    const res = await tx.query<DeathRow>(`select ${COLS} from mortuary.deaths where id = $1`, [id]);
    const d = res.rows[0];
    if (!d) throw notFound("Déclaration de décès");
    if (d.voided_at)
      throw new DomainError("death_voided", "Cette déclaration de décès est annulée.", 409);
    const [people, births] = await namesFor(tx, [d]);
    await audit(tx, ctx, "death.print", d);
    return renderCertificate({
      number: d.number,
      kind: d.kind,
      person: personOf(d, people, births),
      diedAt: d.died_at,
      timeKnown: d.time_known,
      place: d.place,
      certifiedBy: d.certified_by_name,
      certifiedAt: d.certified_at,
      template: await certificateSettings(tx),
    });
  });
}

/* ------------------------------------------------------------------ réglages */

type Labelled = { code: string; labelFr: string; labelAr: string; active: boolean };

const listChecks = async (tx: Tx | Db): Promise<Labelled[]> =>
  (
    await tx.query<Labelled>(
      `select code, label_fr as "labelFr", label_ar as "labelAr", active from mortuary.release_checks order by active desc, code`,
    )
  ).rows;

async function certificateSettings(tx: Tx | Db): Promise<CertificateInput> {
  const res = await tx.query<CertificateInput>(
    `select certificate_fr as "textFr", certificate_ar as "textAr", validated_by as "validatedBy",
            validated_on::text as "validatedOn" from mortuary.settings`,
  );
  return res.rows[0] as CertificateInput;
}

export async function settings(db: Db) {
  const places = await db.query<Labelled & { occupied: boolean }>(
    `select p.code, p.label_fr as "labelFr", p.label_ar as "labelAr", p.active,
            exists (select 1 from mortuary.custody c
                     where c.location = p.code and c.released_at is null and c.ended_at is null) as occupied
       from mortuary.places p order by p.active desc, p.code`,
  );
  return {
    places: places.rows,
    checks: await listChecks(db),
    certificate: await certificateSettings(db),
  };
}

export async function savePlace(db: Db, ctx: RequestContext, code: string, input: LabelInput) {
  await withTransaction(db, async (tx) => {
    await tx.query("select 1 from mortuary.places where code = $1 for update", [code]);
    if (!input.active) {
      const taken = await tx.query(
        "select 1 from mortuary.custody where location = $1 and released_at is null and ended_at is null",
        [code],
      );
      if (taken.rowCount)
        throw new DomainError(
          "place_occupied",
          "Cette place est occupée : elle ne se retire pas du service.",
          409,
        );
    }
    await saveLabel(tx, ctx, "places", code, input);
  });
}

export const saveCheck = (db: Db, ctx: RequestContext, code: string, input: LabelInput) =>
  withTransaction(db, (tx) => saveLabel(tx, ctx, "release_checks", code, input));

async function saveLabel(
  tx: Tx,
  ctx: RequestContext,
  table: "places" | "release_checks",
  code: string,
  input: LabelInput,
): Promise<void> {
  await tx.query(
    `insert into mortuary.${table} (code, label_fr, label_ar, active) values ($1, $2, $3, $4)
     on conflict (code) do update set label_fr = excluded.label_fr, label_ar = excluded.label_ar, active = excluded.active`,
    [code, input.labelFr, input.labelAr, input.active],
  );
  await writeAudit(tx, ctx, {
    action: `mortuary.${table === "places" ? "place" : "check"}-save`,
    entityType: "mortuary_setting",
    entityId: code,
    detail: { ...input },
  });
}

export async function saveCertificate(db: Db, ctx: RequestContext, input: CertificateInput) {
  await withTransaction(db, async (tx) => {
    const before = await certificateSettings(tx);
    await tx.query(
      `update mortuary.settings set certificate_fr = $1, certificate_ar = $2, validated_by = $3, validated_on = $4`,
      [input.textFr, input.textAr, input.validatedBy, input.validatedOn],
    );
    await writeAudit(tx, ctx, {
      action: "mortuary.certificate-save",
      entityType: "mortuary_setting",
      entityId: "certificate",
      detail: { before, after: input },
    });
  });
}
