import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { insertRecord, toJson } from "../../common/rows.ts";
import { localDate } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import {
  patientSummaries,
  relatedPatientIds,
  requireActivePatient,
  survivingPatient,
} from "../identity/interface.ts";
import { consumeLotIn, requireItem, usableLots } from "../stock/service.ts";
import { dueDoses, type DueDose, type ScheduleRow } from "./due.ts";
import type { DoseInput, ReactionInput, ScheduleInput, VaccineInput } from "./schemas.ts";

export interface Vaccine {
  code: string;
  labelFr: string;
  labelAr: string;
  itemCode: string | null;
  active: boolean;
}

async function readVaccine(tx: Tx | Db, code: string): Promise<Vaccine> {
  const res = await tx.query<Record<string, unknown>>(
    "select * from vaccination.vaccines where code = $1",
    [code],
  );
  if (!res.rows[0]) throw notFound(`Vaccin ${code}`);
  return toJson(res.rows[0]) as unknown as Vaccine;
}

async function readSchedule(tx: Tx | Db, code: string | null = null) {
  const res = await tx.query<Record<string, unknown>>(
    `select * from vaccination.schedule where ($1::text is null or vaccine_code = $1) order by vaccine_code, dose_no`,
    [code],
  );
  return res.rows.map(
    (r) => toJson(r) as unknown as ScheduleRow & { validatedBy: string; validatedOn: string },
  );
}

export async function listVaccines(db: Tx | Db) {
  const res = await db.query<Record<string, unknown>>(
    "select * from vaccination.vaccines order by code",
  );
  return {
    vaccines: res.rows.map((r) => toJson(r) as unknown as Vaccine),
    schedule: await readSchedule(db),
  };
}

export async function saveVaccine(
  db: Db,
  ctx: RequestContext,
  code: string,
  input: VaccineInput,
): Promise<Vaccine> {
  return withTransaction(db, async (tx) => {
    if (input.itemCode) await requireItem(tx, input.itemCode);
    await tx.query(
      `insert into vaccination.vaccines (code, label_fr, label_ar, item_code, active) values ($1, $2, $3, $4, $5)
         on conflict (code) do update set label_fr = $2, label_ar = $3, item_code = $4, active = $5`,
      [code, input.labelFr, input.labelAr, input.itemCode, input.active],
    );
    await writeAudit(tx, ctx, {
      action: "vaccination.vaccine",
      entityType: "vaccine",
      entityId: code,
      detail: { itemCode: input.itemCode, active: input.active },
    });
    return readVaccine(tx, code);
  });
}

export async function saveSchedule(
  db: Db,
  ctx: RequestContext,
  code: string,
  input: ScheduleInput,
) {
  return withTransaction(db, async (tx) => {
    await readVaccine(tx, code);
    await tx.query("delete from vaccination.schedule where vaccine_code = $1", [code]);
    for (const [i, d] of input.doses.entries())
      await tx.query(
        `insert into vaccination.schedule
           (vaccine_code, dose_no, min_age_days, max_age_days, min_interval_days, validated_by, validated_on)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [
          code,
          i + 1,
          d.minAgeDays,
          d.maxAgeDays ?? null,
          d.minIntervalDays ?? null,
          input.validatedBy,
          input.validatedOn,
        ],
      );
    await writeAudit(tx, ctx, {
      action: "vaccination.schedule",
      entityType: "vaccine",
      entityId: code,
      detail: { doses: input.doses, validatedBy: input.validatedBy },
    });
    return { schedule: await readSchedule(tx, code) };
  });
}

/** Lots en stock d'un vaccin. `tracked: false` : le vaccin n'est relié à aucun article, le numéro de lot se tape. */
export async function vaccineLots(db: Db, code: string) {
  const vaccine = await readVaccine(db, code);
  return {
    tracked: vaccine.itemCode !== null,
    lots: vaccine.itemCode ? await usableLots(db, vaccine.itemCode) : [],
  };
}

export interface Dose {
  id: string;
  vaccineCode: string;
  doseNo: number;
  givenOn: string;
  source: "here" | "declared";
  lotNumber: string | null;
  recordedByName: string | null;
  voidedAt: string | null;
  [key: string]: unknown;
}
export interface Reaction {
  id: string;
  doseId: string;
  startedOn: string;
  kinds: string[];
  severity: "mild" | "moderate" | "severe";
  outcome: string;
  voidedAt: string | null;
  [key: string]: unknown;
}

async function readCard(tx: Tx | Db, ids: readonly string[]) {
  const doses = await tx.query<Record<string, unknown>>(
    "select * from vaccination.doses where patient_id = any($1::uuid[]) order by given_on, vaccine_code, dose_no",
    [ids],
  );
  const reactions = await tx.query<Record<string, unknown>>(
    "select * from vaccination.reactions where patient_id = any($1::uuid[]) order by started_on, recorded_at",
    [ids],
  );
  return {
    doses: doses.rows.map((r) => toJson(r) as unknown as Dose),
    reactions: reactions.rows.map((r) => toJson(r) as unknown as Reaction),
  };
}

/** Carnet de vaccination, pour un autre module (carnet imprimable de l'enfant). N'écrit pas dans l'audit. */
export async function vaccinationCard(tx: Tx | Db, patientId: string) {
  const patient = await survivingPatient(tx, patientId);
  const card = await readCard(tx, await relatedPatientIds(tx, patient.id));
  const { vaccines, schedule } = await listVaccines(tx);
  const active = new Set(vaccines.filter((v) => v.active).map((v) => v.code));
  const due: DueDose[] = patient.birthDate
    ? dueDoses(
        schedule.filter((s) => active.has(s.vaccineCode)),
        card.doses.filter((d) => !d.voidedAt),
        patient.birthDate,
        localDate(new Date()),
      )
    : [];
  return { patient, vaccines, scheduled: schedule.length > 0, due, ...card };
}

export async function patientVaccinations(db: Db, ctx: RequestContext, patientId: string) {
  return withTransaction(db, async (tx) => {
    const card = await vaccinationCard(tx, patientId);
    await writeAudit(tx, ctx, {
      action: "vaccination.read",
      entityType: "patient",
      entityId: card.patient.id,
      patientId: card.patient.id,
    });
    return card;
  });
}

type Warning = DoseInput["confirm"][number];

export async function recordDose(
  db: Db,
  ctx: RequestContext,
  patientId: string,
  input: DoseInput,
): Promise<{ id: string }> {
  return withTransaction(db, async (tx) => {
    const patient = await requireActivePatient(tx, patientId);
    // Un seul enregistrement à la fois par patient : l'index unique ne voit pas les dossiers fusionnés.
    await tx.query("select pg_advisory_xact_lock(hashtextextended('vaccination:' || $1, 0))", [
      patientId,
    ]);
    const vaccine = await readVaccine(tx, input.vaccineCode);
    if (!vaccine.active)
      throw new DomainError("vaccine_inactive", "Ce vaccin n'est plus proposé.", 409);
    if (patient.birthDate && input.givenOn < patient.birthDate)
      throw new DomainError("before_birth", "La date précède la naissance du patient.", 400);

    const card = await readCard(tx, await relatedPatientIds(tx, patientId));
    const given = card.doses.filter((d) => !d.voidedAt && d.vaccineCode === vaccine.code);
    if (given.some((d) => d.doseNo === input.doseNo))
      throw new DomainError("dose_exists", "Cette dose est déjà dans le carnet.", 409);
    if (given.some((d) => d.givenOn === input.givenOn))
      throw new DomainError("dose_same_day", "Ce vaccin a déjà été noté à cette date.", 409);

    const warnings = new Set<Warning>();
    if (given.some((d) => d.doseNo < input.doseNo === d.givenOn > input.givenOn))
      warnings.add("order");
    if (input.source === "here") {
      if (input.doseNo > 1 && !given.some((d) => d.doseNo === input.doseNo - 1))
        warnings.add("order");
      const ids = new Set(given.map((d) => d.id));
      if (card.reactions.some((r) => !r.voidedAt && r.severity === "severe" && ids.has(r.doseId)))
        warnings.add("severe_reaction");
      const next =
        patient.birthDate &&
        dueDoses(
          await readSchedule(tx, vaccine.code),
          given,
          patient.birthDate,
          input.givenOn,
        ).find((d) => d.doseNo === input.doseNo);
      if (next && next.from > input.givenOn) warnings.add("too_early");
      if (next && next.status === "late") warnings.add("too_late");
    }
    const unread = [...warnings].filter((w) => !input.confirm.includes(w));
    if (unread.length > 0)
      throw new DomainError(
        "dose_needs_confirmation",
        "Vérifiez les avertissements avant d'enregistrer cette dose.",
        409,
        { warnings: unread },
      );

    let lot = { lotNumber: input.lotNumber, lotExpiresOn: input.lotExpiresOn };
    if (input.source === "here") {
      if (vaccine.itemCode) {
        if (!input.stockLot)
          throw new DomainError("lot_required", "Choisissez le lot utilisé.", 400);
        const used = await consumeLotIn(tx, ctx, {
          itemCode: vaccine.itemCode,
          ...input.stockLot,
          patientId,
          refType: "vaccination",
        });
        lot = { lotNumber: used.lotNumber, lotExpiresOn: used.expiresOn };
      }
      if (!lot.lotNumber || !lot.lotExpiresOn)
        throw new DomainError(
          "lot_required",
          "Le numéro de lot et sa date de péremption sont obligatoires.",
          400,
        );
      if (lot.lotExpiresOn < input.givenOn)
        throw new DomainError("lot_expired", `Le lot ${lot.lotNumber} est périmé.`, 409);
    }
    const id = await insertRecord(tx, ctx, "vaccination.doses", {
      patientId,
      vaccineCode: vaccine.code,
      doseNo: input.doseNo,
      givenOn: input.givenOn,
      source: input.source,
      ...lot,
      stockLotId: input.source === "here" && vaccine.itemCode ? input.stockLot?.lotId : undefined,
      route: input.route,
      site: input.site,
      observations: input.observations,
    });
    await writeAudit(tx, ctx, {
      action: "vaccination.dose",
      entityType: "dose",
      entityId: id,
      patientId,
      detail: { vaccine: vaccine.code, doseNo: input.doseNo, confirmed: [...warnings] },
    });
    return { id };
  });
}

/** Annule une dose saisie par erreur. Le vaccin déjà sorti du stock n'y revient pas : l'inventaire le corrige. */
export async function voidDose(
  db: Db,
  ctx: RequestContext,
  id: string,
  reason: string,
): Promise<void> {
  await withTransaction(db, async (tx) => {
    // Une réaction décrit la dose : tant qu'elle est valable, la dose doit rester.
    const linked = await tx.query(
      "select 1 from vaccination.reactions where dose_id = $1 and voided_at is null",
      [id],
    );
    if (linked.rowCount)
      throw new DomainError(
        "dose_has_reaction",
        "Une réaction est notée pour cette dose : annulez d'abord la réaction.",
        409,
      );
    await voidRow(tx, ctx, "vaccination.doses", "dose", id, reason);
  });
}

async function voidRow(
  tx: Tx,
  ctx: RequestContext,
  table: "vaccination.doses" | "vaccination.reactions",
  entity: "dose" | "reaction",
  id: string,
  reason: string,
): Promise<void> {
  const res = await tx.query<{ patient_id: string }>(
    `update ${table} set voided_at = now(), voided_by = $2, void_reason = $3
      where id = $1 and voided_at is null returning patient_id`,
    [id, ctx.user.name ?? ctx.user.id, reason],
  );
  if (!res.rows[0]) throw notFound(entity === "dose" ? "Dose" : "Réaction");
  await writeAudit(tx, ctx, {
    action: `vaccination.${entity}.void`,
    entityType: entity,
    entityId: id,
    patientId: res.rows[0].patient_id,
  });
}

export async function recordReaction(
  db: Db,
  ctx: RequestContext,
  doseId: string,
  input: ReactionInput,
): Promise<{ id: string }> {
  return withTransaction(db, async (tx) => {
    const res = await tx.query<{ patient_id: string; given_on: string }>(
      "select patient_id, given_on from vaccination.doses where id = $1 and voided_at is null for key share",
      [doseId],
    );
    const dose = res.rows[0];
    if (!dose) throw notFound("Dose");
    if (input.startedOn < dose.given_on)
      throw new DomainError("before_dose", "La réaction précède le vaccin.", 400);
    const id = await insertRecord(tx, ctx, "vaccination.reactions", {
      ...input,
      doseId,
      patientId: dose.patient_id,
    });
    await writeAudit(tx, ctx, {
      action: "vaccination.reaction",
      entityType: "reaction",
      entityId: id,
      patientId: dose.patient_id,
      detail: { doseId },
    });
    return { id };
  });
}

export async function updateReaction(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: { outcome: string; reportedOn: string | null },
): Promise<void> {
  await withTransaction(db, async (tx) => {
    const res = await tx.query<{ patient_id: string }>(
      `update vaccination.reactions set outcome = $2, reported_on = coalesce($3::date, reported_on)
        where id = $1 and voided_at is null and ($3::date is null or $3::date >= started_on) returning patient_id`,
      [id, input.outcome, input.reportedOn],
    );
    if (!res.rows[0]) throw notFound("Réaction");
    await writeAudit(tx, ctx, {
      action: "vaccination.reaction.follow-up",
      entityType: "reaction",
      entityId: id,
      patientId: res.rows[0].patient_id,
      detail: { reported: input.reportedOn !== null },
    });
  });
}

export const voidReaction = (db: Db, ctx: RequestContext, id: string, reason: string) =>
  withTransaction(db, (tx) => voidRow(tx, ctx, "vaccination.reactions", "reaction", id, reason));

/** Réactions graves pas encore déclarées à l'autorité sanitaire, ou dont la suite n'est pas connue. */
export async function openReactions(db: Db) {
  const res = await db.query<Record<string, unknown> & { patient_id: string }>(
    `select r.id, r.patient_id, r.started_on, r.severity, r.outcome, r.reported_on, d.vaccine_code
       from vaccination.reactions r join vaccination.doses d on d.id = r.dose_id
      where r.voided_at is null and r.severity = 'severe' and (r.reported_on is null or r.outcome = 'ongoing')
      order by r.started_on desc limit 100`,
  );
  const names = await patientSummaries(
    db,
    res.rows.map((r) => r.patient_id),
  );
  return res.rows.map((r) => ({ ...toJson(r), patient: names.get(r.patient_id) ?? null }));
}
