import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { parseCsv } from "../../common/csv.ts";
import { insertRecord, toJson } from "../../common/rows.ts";
import { daysBetween, isCalendarDate, localDate } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import {
  patientSummaries,
  relatedPatientIds,
  requireActivePatient,
  survivingPatient,
  type PatientSummary,
} from "../identity/interface.ts";
import { hasProvisionalName, motherOf } from "../identity/relations.ts";
import { birthOf, recentBirths } from "../maternity/interface.ts";
import { vaccinationCard } from "../vaccination/service.ts";
import { renderChildCard } from "./print.ts";
import type { ItemInput, RecordKind, ResultsInput, VisitInput } from "./schemas.ts";

/** Le carnet de l'enfant se remplit jusqu'à la veille de ses 6 ans ; il se relit sans limite d'âge. */
const LAST_AGE_YEARS = 6;
const NUMERIC = ["height_cm", "head_cm", "temperature"];
const TABLES: Record<RecordKind, string> = {
  visits: "childhealth.visits",
  results: "childhealth.results",
};

export type Category = "birth" | "screening" | "physical" | "development" | "prevention";
const ANSWERS: Record<Category, readonly string[]> = {
  birth: ["normal", "abnormal", "recheck"],
  screening: ["normal", "abnormal", "recheck"],
  physical: ["normal", "abnormal", "recheck"],
  development: ["acquired", "not_yet", "recheck"],
  prevention: ["done", "refused"],
};

export interface Item {
  code: string;
  category: Category;
  labelFr: string;
  labelAr: string;
  active: boolean;
  fromDays: number | null;
  toDays: number | null;
  validatedBy: string | null;
  validatedOn: string | null;
}
export interface Visit {
  id: string;
  visitedOn: string;
  reason: string;
  weightG: number | null;
  heightCm: number | null;
  headCm: number | null;
  armMm: number | null;
  observations: string | null;
  nextVisitOn: string | null;
  recordedByName: string | null;
  voidedAt: string | null;
  [key: string]: unknown;
}
export interface Result {
  id: string;
  itemCode: string;
  doneOn: string;
  result: string;
  detail: string | null;
  recordedByName: string | null;
  voidedAt: string | null;
  [key: string]: unknown;
}

const MONTH = 30.4375;
/** Âge en jours et en mois révolus approchés, pour l'affichage. */
export const ageOn = (birthDate: string, day: string) => {
  const days = daysBetween(birthDate, day);
  return { days, months: Math.floor(days / MONTH) };
};

const birthday = (birthDate: string, years: number): string => {
  const moved = `${Number(birthDate.slice(0, 4)) + years}${birthDate.slice(4)}`;
  return isCalendarDate(moved) ? moved : `${moved.slice(0, 4)}-03-01`; // né un 29 février
};

/** Contrôle qu'on écrit bien dans le carnet d'un jeune enfant : une saisie dans le dossier de la mère serait dangereuse. */
async function requireChild(tx: Tx, id: string, on: string): Promise<PatientSummary> {
  const child = await requireActivePatient(tx, id);
  if (!child.birthDate)
    throw new DomainError(
      "birth_date_unknown",
      "La date de naissance est inconnue : complétez le dossier de l'enfant.",
      409,
    );
  if (on < child.birthDate)
    throw new DomainError("before_birth", "La date précède la naissance de l'enfant.", 400);
  if (on >= birthday(child.birthDate, LAST_AGE_YEARS))
    throw new DomainError(
      "not_a_young_child",
      "Ce carnet concerne les enfants jusqu'à 5 ans : vérifiez le patient choisi.",
      409,
    );
  return child;
}

export async function listItems(tx: Tx | Db): Promise<Item[]> {
  const res = await tx.query<Record<string, unknown>>(
    `select * from childhealth.items
      order by array_position(array['birth', 'screening', 'physical', 'development', 'prevention'], category), position`,
  );
  return res.rows.map((r) => toJson(r) as unknown as Item);
}

export async function saveItem(
  db: Db,
  ctx: RequestContext,
  code: string,
  input: ItemInput,
): Promise<void> {
  await withTransaction(db, async (tx) => {
    const res = await tx.query(
      `update childhealth.items set active = $2, from_days = $3, to_days = $4, validated_by = $5, validated_on = $6
        where code = $1`,
      [
        code,
        input.active,
        input.age?.fromDays ?? null,
        input.age?.toDays ?? null,
        input.age?.validatedBy ?? null,
        input.age?.validatedOn ?? null,
      ],
    );
    if (!res.rowCount) throw notFound("Examen");
    await writeAudit(tx, ctx, {
      action: "childhealth.item",
      entityType: "childhealth_item",
      entityId: code,
      detail: { active: input.active, age: input.age },
    });
  });
}

export async function addVisit(
  db: Db,
  ctx: RequestContext,
  childId: string,
  { confirm, ...input }: VisitInput,
): Promise<{ id: string }> {
  return withTransaction(db, async (tx) => {
    const child = await requireChild(tx, childId, input.visitedOn);
    // Une taille ou un tour de tête ne diminue pas : faute de frappe ou mesure à refaire. Aucun seuil médical ici.
    const ids = await relatedPatientIds(tx, childId);
    const birth = await birthOf(tx, ids);
    const before = await tx.query<{ height: string | null; head: string | null }>(
      `select max(height_cm) as height, max(head_cm) as head from childhealth.visits
        where patient_id = any($1::uuid[]) and voided_at is null and visited_on <= $2`,
      [ids, input.visitedOn],
    );
    const shrunk = (
      [
        ["heightCm", input.heightCm, before.rows[0]?.height, birth?.lengthCm],
        ["headCm", input.headCm, before.rows[0]?.head, birth?.headCm],
      ] as const
    )
      .filter(
        ([, now, last, atBirth]) =>
          now !== undefined && now < Math.max(Number(last ?? 0), atBirth ?? 0),
      )
      .map(([field]) => field);
    if (shrunk.length > 0 && !confirm)
      throw new DomainError(
        "value_needs_confirmation",
        "Mesure plus petite que la précédente : refaites la mesure ou confirmez.",
        409,
        { fields: shrunk },
      );
    const id = await insertRecord(tx, ctx, TABLES.visits, { ...input, patientId: child.id });
    await writeAudit(tx, ctx, {
      action: "childhealth.visit",
      entityType: "childhealth_visit",
      entityId: id,
      patientId: child.id,
      detail: { confirmed: shrunk },
    });
    return { id };
  });
}

export async function addResults(
  db: Db,
  ctx: RequestContext,
  childId: string,
  input: ResultsInput,
): Promise<{ count: number }> {
  return withTransaction(db, async (tx) => {
    const child = await requireChild(tx, childId, input.doneOn);
    const items = new Map((await listItems(tx)).map((i) => [i.code, i]));
    for (const r of input.results) {
      const item = items.get(r.itemCode);
      if (!item?.active) throw notFound(`Examen ${r.itemCode}`);
      if (!ANSWERS[item.category].includes(r.result))
        throw new DomainError(
          "invalid_result",
          `Ce résultat ne convient pas à « ${item.labelFr} ».`,
          400,
        );
    }
    for (const r of input.results)
      await insertRecord(tx, ctx, TABLES.results, {
        ...r,
        doneOn: input.doneOn,
        patientId: child.id,
      });
    await writeAudit(tx, ctx, {
      action: "childhealth.results",
      entityType: "patient",
      entityId: child.id,
      patientId: child.id,
      detail: { items: input.results.map((r) => r.itemCode) },
    });
    return { count: input.results.length };
  });
}

export async function voidRecord(
  db: Db,
  ctx: RequestContext,
  kind: RecordKind,
  id: string,
  reason: string,
): Promise<void> {
  await withTransaction(db, async (tx) => {
    const res = await tx.query<{ patient_id: string }>(
      `update ${TABLES[kind]} set voided_at = now(), voided_by = $2, void_reason = $3
        where id = $1 and voided_at is null returning patient_id`,
      [id, ctx.user.name ?? ctx.user.id, reason],
    );
    if (!res.rows[0]) throw notFound("Relevé");
    await writeAudit(tx, ctx, {
      action: `childhealth.${kind}.void`,
      entityType: "childhealth_record",
      entityId: id,
      patientId: res.rows[0].patient_id,
    });
  });
}

async function readChild(tx: Tx, childId: string) {
  const patient = await survivingPatient(tx, childId);
  const ids = await relatedPatientIds(tx, patient.id);
  const visits = await tx.query<Record<string, unknown>>(
    "select * from childhealth.visits where patient_id = any($1::uuid[]) order by visited_on, recorded_at",
    [ids],
  );
  const results = await tx.query<Record<string, unknown>>(
    "select * from childhealth.results where patient_id = any($1::uuid[]) order by done_on, recorded_at",
    [ids],
  );
  return {
    patient,
    age: patient.birthDate ? ageOn(patient.birthDate, localDate(new Date())) : null,
    provisionalName: await hasProvisionalName(tx, patient.id),
    mother: await motherOf(tx, patient.id),
    birth: await birthOf(tx, ids),
    items: await listItems(tx),
    visits: visits.rows.map((r) => toJson(r, NUMERIC) as unknown as Visit),
    results: results.rows.map((r) => toJson(r) as unknown as Result),
  };
}
export type ChildRecord = Awaited<ReturnType<typeof readChild>>;

const auditRead = (tx: Tx, ctx: RequestContext, action: string, patientId: string) =>
  writeAudit(tx, ctx, { action, entityType: "patient", entityId: patientId, patientId });

export async function childRecord(db: Db, ctx: RequestContext, childId: string) {
  return withTransaction(db, async (tx) => {
    const child = await readChild(tx, childId);
    const curves = await tx.query<Record<string, unknown>>(
      `select indicator, age_days, low, median, high, source from childhealth.growth_references
        where sex = $1 order by indicator, age_days`,
      [child.patient.sex],
    );
    await auditRead(tx, ctx, "childhealth.read", child.patient.id);
    return { ...child, curves: curves.rows.map((r) => toJson(r, ["low", "median", "high"])) };
  });
}

/** Carnet de santé imprimable : naissance, mesures, examens, vaccins et réactions. */
export async function printCard(db: Db, ctx: RequestContext, childId: string) {
  return withTransaction(db, async (tx) => {
    const child = await readChild(tx, childId);
    const vaccination = await vaccinationCard(tx, child.patient.id);
    await auditRead(tx, ctx, "childhealth.print", child.patient.id);
    return { html: renderChildCard(child, vaccination) };
  });
}

/** Enfants à revoir (rendez-vous dépassé ou dans les 7 jours) et naissances des 28 derniers jours. */
export async function worklist(db: Db) {
  const visits = await db.query<{ patient_id: string; next_visit_on: string }>(
    `select patient_id, next_visit_on from (
       select distinct on (patient_id) patient_id, next_visit_on from childhealth.visits
        where voided_at is null order by patient_id, visited_on desc, recorded_at desc) last
      where next_visit_on <= $1::date + 7 order by next_visit_on limit 200`,
    [localDate(new Date())],
  );
  const births = await recentBirths(db, 28);
  const names = await patientSummaries(db, [
    ...visits.rows.map((r) => r.patient_id),
    ...births.map((b) => b.patientId),
  ]);
  return {
    // Un enfant décédé n'est plus à revoir : personne ne doit appeler sa famille pour un rendez-vous.
    visits: visits.rows
      .filter((r) => !names.get(r.patient_id)?.deceasedAt)
      .map((r) => ({
        nextVisitOn: r.next_visit_on,
        patient: names.get(r.patient_id) ?? null,
      })),
    births: births.map((b) => ({ bornAt: b.bornAt, patient: names.get(b.patientId) ?? null })),
  };
}

/* ------------------------------------------------------------------ courbes de référence */

const HEADER = "indicateur,sexe,age_jours,bas,mediane,haut,source,valide_par,date_validation";
const INDICATORS = { poids: "weight", taille: "height", tete: "head" } as const;
const SEXES = { F: "female", M: "male" } as const;

export async function listCurves(db: Db) {
  const res = await db.query<Record<string, unknown>>(
    `select indicator, sex, count(*)::int as points, min(source) as source, min(validated_by) as validated_by,
            max(validated_on) as validated_on
       from childhealth.growth_references group by indicator, sex order by indicator, sex`,
  );
  return { curves: res.rows.map((r) => toJson(r)), header: HEADER };
}

/**
 * Remplace les courbes présentes dans le fichier (un indicateur et un sexe). Poids en kilogrammes, tailles en centimètres.
 * Tout ou rien : une courbe à moitié chargée serait trompeuse.
 */
export async function importCurves(db: Db, ctx: RequestContext, csv: string) {
  const [header, ...lines] = parseCsv(csv);
  if (header?.join(",") !== HEADER)
    throw new DomainError("invalid_header", `Première ligne attendue : ${HEADER}`, 400);
  const rejected: { line: number; code: string; errors: string[] }[] = [];
  const rows = lines.flatMap((c, i) => {
    const [indicator = "", sex = "", age = "", low, median, high, source, by, on = ""] = c.map(
      (x) => x.trim(),
    );
    const kind = INDICATORS[indicator as keyof typeof INDICATORS];
    const s = SEXES[sex as keyof typeof SEXES];
    const values = [low, median, high].map((v) => Number(v || "x")) as [number, number, number];
    const reason = !kind
      ? "indicateur inconnu (poids, taille ou tete)"
      : !s
        ? "sexe inconnu (F ou M)"
        : !/^\d{1,4}$/.test(age) || Number(age) > 2200
          ? "âge en jours invalide"
          : !values.every((v) => Number.isFinite(v) && v > 0) ||
              values[0] >= values[1] ||
              values[1] >= values[2]
            ? "valeurs invalides (bas < médiane < haut)"
            : !source || !by || !isCalendarDate(on)
              ? "source, validation ou date manquante"
              : null;
    if (reason || !kind || !s) {
      rejected.push({ line: i + 2, code: `Ligne ${i + 2}`, errors: [reason ?? ""] });
      return [];
    }
    return [{ kind, s, age: Number(age), values, source, by, on }];
  });
  if (new Set(rows.map((r) => `${r.kind}/${r.s}/${r.age}`)).size !== rows.length)
    rejected.push({
      line: 0,
      code: "Fichier",
      errors: ["un âge figure deux fois pour la même courbe"],
    });
  if (rejected.length > 0 || rows.length === 0) return { imported: 0, rejected };
  return withTransaction(db, async (tx) => {
    for (const key of new Set(rows.map((r) => `${r.kind}/${r.s}`)))
      await tx.query(
        "delete from childhealth.growth_references where indicator || '/' || sex = $1",
        [key],
      );
    const col = <T>(f: (r: (typeof rows)[number]) => T) => rows.map(f);
    await tx.query(
      `insert into childhealth.growth_references
         (indicator, sex, age_days, low, median, high, source, validated_by, validated_on)
       select * from unnest($1::text[], $2::text[], $3::int[], $4::numeric[], $5::numeric[], $6::numeric[],
                            $7::text[], $8::text[], $9::date[])`,
      [
        col((r) => r.kind),
        col((r) => r.s),
        col((r) => r.age),
        col((r) => r.values[0]),
        col((r) => r.values[1]),
        col((r) => r.values[2]),
        col((r) => r.source),
        col((r) => r.by),
        col((r) => r.on),
      ],
    );
    await writeAudit(tx, ctx, {
      action: "childhealth.curves",
      entityType: "growth_references",
      entityId: "import",
      detail: { points: rows.length },
    });
    return { imported: rows.length, rejected };
  });
}
