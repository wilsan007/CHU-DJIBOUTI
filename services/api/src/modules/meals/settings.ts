import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { addDays, localDate, localToUtc } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError } from "../../errors.ts";

/** Réglages des repas (décision D-15) : livrés vides, saisis par l'administrateur, avec le nom de la personne qui a validé. */

export interface Labels {
  labelFr: string;
  labelAr: string;
  active: boolean;
  validatedBy: string | null;
  validatedOn: string | null;
}
export interface Diet extends Labels {
  code: string;
  kind: "diet" | "texture";
}
export interface Allergen extends Labels {
  code: string;
}
export interface MealService extends Labels {
  code: string;
  position: number;
  /** Heure limite de commande « HH:MM » ; nulle : pas de limite. */
  orderBefore: string | null;
  orderDayBefore: boolean;
  servedAt: string | null;
}

interface LabelRow {
  code: string;
  label_fr: string;
  label_ar: string;
  active: boolean;
  validated_by: string | null;
  validated_on: string | null;
}
const LABELS = "code, label_fr, label_ar, active, validated_by, validated_on::text as validated_on";
const toLabels = (r: LabelRow) => ({
  code: r.code,
  labelFr: r.label_fr,
  labelAr: r.label_ar,
  active: r.active,
  validatedBy: r.validated_by,
  validatedOn: r.validated_on,
});

export async function listDiets(tx: Tx | Db): Promise<Diet[]> {
  const res = await tx.query<LabelRow & { kind: Diet["kind"] }>(
    `select ${LABELS}, kind from meals.diets order by kind, label_fr, code`,
  );
  return res.rows.map((r) => ({ ...toLabels(r), kind: r.kind }));
}
export async function listAllergens(tx: Tx | Db): Promise<Allergen[]> {
  const res = await tx.query<LabelRow>(`select ${LABELS} from meals.allergens order by label_fr`);
  return res.rows.map(toLabels);
}
export async function listMealServices(tx: Tx | Db): Promise<MealService[]> {
  const res = await tx.query<
    LabelRow & {
      position: number;
      order_before: string | null;
      order_day_before: boolean;
      served_at: string | null;
    }
  >(
    `select ${LABELS}, position, order_before::text, order_day_before, served_at::text
       from meals.meal_services order by position, code`,
  );
  return res.rows.map((r) => ({
    ...toLabels(r),
    position: r.position,
    orderBefore: r.order_before?.slice(0, 5) ?? null,
    orderDayBefore: r.order_day_before,
    servedAt: r.served_at?.slice(0, 5) ?? null,
  }));
}
export async function getOptions(tx: Tx | Db) {
  const res = await tx.query<{
    kitchen_sees_name: boolean;
    decided_by: string | null;
    decided_on: string | null;
  }>("select kitchen_sees_name, decided_by, decided_on::text as decided_on from meals.options");
  const r = res.rows[0];
  return {
    kitchenSeesName: r?.kitchen_sees_name ?? false,
    decidedBy: r?.decided_by ?? null,
    decidedOn: r?.decided_on ?? null,
  };
}
export async function getSettings(db: Db) {
  const [options, diets, allergens, services] = await Promise.all([
    getOptions(db),
    listDiets(db),
    listAllergens(db),
    listMealServices(db),
  ]);
  return { options, diets, allergens, services };
}

const settingAudit = (tx: Tx, ctx: RequestContext, kind: string, code: string, active: boolean) =>
  writeAudit(tx, ctx, {
    action: "meals.setting-save",
    entityType: `meal_${kind}`,
    entityId: code,
    detail: { active },
  });

export async function saveDiet(db: Db, ctx: RequestContext, d: Diet): Promise<Diet> {
  return withTransaction(db, async (tx) => {
    // Un régime ne devient pas une texture : les séjours qui le portent changeraient de sens.
    const res = await tx.query(
      `insert into meals.diets as d (code, kind, label_fr, label_ar, active, validated_by, validated_on)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (code) do update set label_fr = excluded.label_fr, label_ar = excluded.label_ar,
         active = excluded.active, validated_by = excluded.validated_by, validated_on = excluded.validated_on
       where d.kind = excluded.kind`,
      [d.code, d.kind, d.labelFr, d.labelAr, d.active, d.validatedBy, d.validatedOn],
    );
    if (!res.rowCount)
      throw new DomainError(
        "code_taken",
        "Ce code sert déjà : un régime et une texture ne peuvent pas avoir le même.",
        409,
      );
    await settingAudit(tx, ctx, d.kind, d.code, d.active);
    return d;
  });
}
export async function saveAllergen(db: Db, ctx: RequestContext, a: Allergen): Promise<Allergen> {
  return withTransaction(db, async (tx) => {
    await tx.query(
      `insert into meals.allergens (code, label_fr, label_ar, active, validated_by, validated_on)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (code) do update set label_fr = excluded.label_fr, label_ar = excluded.label_ar,
         active = excluded.active, validated_by = excluded.validated_by, validated_on = excluded.validated_on`,
      [a.code, a.labelFr, a.labelAr, a.active, a.validatedBy, a.validatedOn],
    );
    await settingAudit(tx, ctx, "allergen", a.code, a.active);
    return a;
  });
}
export async function saveMealService(db: Db, ctx: RequestContext, s: MealService) {
  return withTransaction(db, async (tx) => {
    await tx.query(
      `insert into meals.meal_services (code, label_fr, label_ar, position, order_before, order_day_before, served_at,
         active, validated_by, validated_on)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       on conflict (code) do update set label_fr = excluded.label_fr, label_ar = excluded.label_ar,
         position = excluded.position, order_before = excluded.order_before, order_day_before = excluded.order_day_before,
         served_at = excluded.served_at, active = excluded.active, validated_by = excluded.validated_by,
         validated_on = excluded.validated_on`,
      [
        s.code,
        s.labelFr,
        s.labelAr,
        s.position,
        s.orderBefore,
        s.orderDayBefore,
        s.servedAt,
        s.active,
        s.validatedBy,
        s.validatedOn,
      ],
    );
    await settingAudit(tx, ctx, "service", s.code, s.active);
    return s;
  });
}
/** Montrer le nom du patient à la cuisine est une décision du CHU : elle porte le nom de la personne qui l'a prise. */
export async function saveOptions(
  db: Db,
  ctx: RequestContext,
  o: { kitchenSeesName: boolean; decidedBy: string; decidedOn: string },
) {
  return withTransaction(db, async (tx) => {
    await tx.query(
      "update meals.options set kitchen_sees_name = $1, decided_by = $2, decided_on = $3",
      [o.kitchenSeesName, o.decidedBy, o.decidedOn],
    );
    await writeAudit(tx, ctx, {
      action: "meals.options-save",
      entityType: "meal_options",
      detail: o,
    });
    return o;
  });
}

/* ------------------------------------------------------------------ un repas : un jour et un service */

/** Garde-fou de saisie : au-delà, le jour est une erreur de frappe. */
const MAX_DAYS_AHEAD = 7;

export async function requireMeal(tx: Tx | Db, code: string): Promise<MealService> {
  const meal = (await listMealServices(tx)).find((s) => s.code === code);
  if (!meal) throw new DomainError("unknown_meal", "Ce repas n'existe pas.", 400);
  return meal;
}
/** Repas que l'on peut encore commander ou préparer. */
export async function requireOpenMeal(tx: Tx | Db, day: string, code: string) {
  const meal = await requireMeal(tx, code);
  if (!meal.active) throw new DomainError("meal_inactive", "Ce repas n'est plus proposé.", 409);
  const today = localDate(new Date());
  if (day < today) throw new DomainError("past_day", "Ce jour est passé.", 400);
  if (day > addDays(today, MAX_DAYS_AHEAD))
    throw new DomainError("too_far", `${MAX_DAYS_AHEAD} jours à l'avance au plus.`, 400);
  return meal;
}
export const cutoffOf = (meal: MealService, day: string): Date | null =>
  meal.orderBefore === null
    ? null
    : localToUtc(meal.orderDayBefore ? addDays(day, -1) : day, meal.orderBefore);

export const lockMeal = (tx: Tx, day: string, code: string) =>
  tx.query("select pg_advisory_xact_lock(hashtextextended($1, 44))", [`${day}|${code}`]);
export const lockStayMeals = (tx: Tx, stayId: string) =>
  tx.query("select pg_advisory_xact_lock(hashtextextended($1, 44))", [stayId]);
