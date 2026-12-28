import { groupBy } from "../../common/group.ts";
import { addDays, localDate, localToUtc } from "../../common/time.ts";
import type { Db, Tx } from "../../db.ts";
import { allergyClasses } from "../catalog/clinical.ts";
import { activeAllergiesOf } from "../clinical/service.ts";
import type { bedStays } from "../hospitalization/service.ts";
import { relatedPatientIdsOf } from "../identity/interface.ts";
import { deceasedStays } from "../inpatient/summary.ts";
import { operationsBetween } from "../theatre/service.ts";
import { listAllergens, listDiets, type MealService } from "./settings.ts";

/**
 * Où en est chaque patient au moment de la lecture : lit, régime, allergies, jeûne, intervention. Rien n'est recopié dans la
 * commande : un changement de lit, une sortie ou une allergie signalée après coup se voit donc tout de suite.
 */

export type BedStay = Awaited<ReturnType<typeof bedStays>>[number];
export interface Named {
  code: string;
  labelFr: string;
  labelAr: string;
}
/** `sent` : la cuisine la lit ; `drug` : classe de médicament ; `not_food` : écarté par un soignant ; `to_sort` : à trier. */
export type AllergyState = "sent" | "drug" | "not_food" | "to_sort";
export interface MealAllergy {
  id: string;
  label: string;
  substanceClass: string;
  severity: string;
  state: AllergyState;
  /** Ce que la cuisine lit ; vide tant que rien ne lui est transmis. */
  kitchen: Named | null;
}
export interface Fast {
  id: string;
  startsAt: string;
  endsAt: string | null;
  reason: string;
  setBy: string | null;
}
export interface Situation {
  /** Au lit et vivant : sinon, plus aucun plateau. */
  present: boolean;
  diet: Named | null;
  texture: Named | null;
  note: string | null;
  dietSetAt: Date | null;
  allergies: MealAllergy[];
  /** Jeûne qui couvre ce repas à coup sûr. */
  fasting: Fast | null;
  /** Jeûne le même jour, sans que l'on sache s'il couvre ce repas (heure du repas non réglée). */
  maybeFasting: Fast | null;
  operations: { id: string; status: string; startsAt: string; sameDay: boolean }[];
  /** Ce qu'un soignant doit confirmer avant qu'un repas parte : jeûne incertain, intervention ce jour-là. */
  concerns: string[];
}

export async function openFasts(tx: Tx | Db, stayIds: readonly string[]) {
  const res = await tx.query<{
    id: string;
    stay_id: string;
    starts_at: Date;
    ends_at: Date | null;
    reason: string;
    set_by_name: string | null;
  }>(
    `select id, stay_id, starts_at, ends_at, reason, set_by_name from meals.fasts
      where stay_id = any($1::uuid[]) and lifted_at is null and (ends_at is null or ends_at > now())`,
    [stayIds],
  );
  return res.rows;
}

/** Le jeûne couvre-t-il ce repas ? Sans heure de service, seul un jeûne qui dure jusqu'au soir est certain. */
export function coverage(
  fast: { starts_at: Date; ends_at: Date | null },
  meal: Pick<MealService, "servedAt">,
  day: string,
  now: Date,
): "certain" | "possible" | "none" {
  const start = localToUtc(day, "00:00");
  const end = localToUtc(addDays(day, 1), "00:00");
  // Un repas en retard se sert maintenant, pas à l'heure prévue.
  const from = now > start ? now : start;
  if (meal.servedAt) {
    const served = localToUtc(day, meal.servedAt);
    const at = served > from ? served : from;
    return fast.starts_at <= at && (!fast.ends_at || fast.ends_at > at) ? "certain" : "none";
  }
  if (fast.starts_at >= end || (fast.ends_at && fast.ends_at <= from)) return "none";
  return fast.starts_at <= from && (!fast.ends_at || fast.ends_at >= end) ? "certain" : "possible";
}

/** Allergies de ces patients, triées pour la cuisine. Une allergie inconnue n'est jamais tue : elle est « à trier ». */
export async function sortedAllergies(
  tx: Tx | Db,
  patientIds: readonly string[],
): Promise<Map<string, MealAllergy[]>> {
  const all = await activeAllergiesOf(tx, patientIds);
  const ids = [...all.values()].flat().map((a) => a.id);
  if (ids.length === 0) return new Map();
  const foods = new Map(
    (await listAllergens(tx)).filter((a) => a.active).map((a) => [a.code, a] as const),
  );
  const drugs = new Set((await allergyClasses(tx)).map((c) => c.trim().toLowerCase()));
  const choices = new Map(
    (
      await tx.query<{ allergy_id: string; is_food: boolean; kitchen_label: string | null }>(
        "select allergy_id, is_food, kitchen_label from meals.allergy_choices where allergy_id = any($1::uuid[])",
        [ids],
      )
    ).rows.map((r) => [r.allergy_id, r]),
  );
  return new Map(
    [...all].map(([patientId, list]) => [
      patientId,
      list.map((a): MealAllergy => {
        const code = a.substanceClass.trim().toLowerCase();
        const food = foods.get(code);
        const choice = choices.get(a.id);
        const base = {
          id: a.id,
          label: a.label,
          substanceClass: a.substanceClass,
          severity: a.severity,
        };
        if (food)
          return {
            ...base,
            state: "sent",
            kitchen: { code, labelFr: food.labelFr, labelAr: food.labelAr },
          };
        if (choice?.is_food) {
          const text = choice.kitchen_label as string;
          return { ...base, state: "sent", kitchen: { code, labelFr: text, labelAr: text } };
        }
        if (choice) return { ...base, state: "not_food", kitchen: null };
        return { ...base, state: drugs.has(code) ? "drug" : "to_sort", kitchen: null };
      }),
    ]),
  );
}

export const showFast = (f: {
  id: string;
  starts_at: Date;
  ends_at: Date | null;
  reason: string;
  set_by_name: string | null;
}): Fast => ({
  id: f.id,
  startsAt: f.starts_at.toISOString(),
  endsAt: f.ends_at?.toISOString() ?? null,
  reason: f.reason,
  setBy: f.set_by_name,
});

export async function situations(
  tx: Tx | Db,
  stays: readonly BedStay[],
  meal: Pick<MealService, "servedAt">,
  day: string,
): Promise<Map<string, Situation>> {
  if (stays.length === 0) return new Map();
  const now = new Date();
  const ids = stays.map((s) => s.id);
  const patients = [...new Set(stays.map((s) => s.patientId))];
  const diets = new Map((await listDiets(tx)).map((d) => [d.code, d]));
  const named = (code: string | null | undefined): Named | null => {
    const d = code ? diets.get(code) : undefined;
    return d ? { code: d.code, labelFr: d.labelFr, labelAr: d.labelAr } : null;
  };
  const current = new Map(
    (
      await tx.query<{
        stay_id: string;
        diet_code: string | null;
        texture_code: string | null;
        kitchen_note: string | null;
        set_at: Date;
      }>(
        `select distinct on (stay_id) stay_id, diet_code, texture_code, kitchen_note, set_at
           from meals.stay_diets where stay_id = any($1::uuid[]) order by stay_id, id desc`,
        [ids],
      )
    ).rows.map((r) => [r.stay_id, r]),
  );
  const fasts = new Map((await openFasts(tx, ids)).map((f) => [f.stay_id, f]));
  const allergies = await sortedAllergies(tx, patients);
  const dead = await deceasedStays(tx, ids);
  const family = await relatedPatientIdsOf(tx, patients);
  const operations = groupBy(
    await operationsBetween(tx, [...family.values()].flat(), day, addDays(day, 1)),
    (o) => o.patientId,
  );
  return new Map(
    stays.map((s) => {
      const diet = current.get(s.id);
      const fast = fasts.get(s.id);
      const covers = fast ? coverage(fast, meal, day, now) : "none";
      const ops = (family.get(s.patientId) ?? [s.patientId])
        .flatMap((id) => operations.get(id) ?? [])
        .map((o) => ({
          id: o.id,
          status: o.status,
          startsAt: o.startsAt.toISOString(),
          sameDay: localDate(o.startsAt) <= day && localDate(o.endsAt) >= day,
        }));
      return [
        s.id,
        {
          present: s.inBed && !dead.has(s.id),
          diet: named(diet?.diet_code),
          texture: named(diet?.texture_code),
          note: diet?.kitchen_note ?? null,
          dietSetAt: diet?.set_at ?? null,
          allergies: allergies.get(s.patientId) ?? [],
          fasting: fast && covers === "certain" ? showFast(fast) : null,
          maybeFasting: fast && covers === "possible" ? showFast(fast) : null,
          operations: ops,
          concerns: [
            ...(fast && covers === "possible" ? [`fast:${fast.id}`] : []),
            ...ops.filter((o) => o.sameDay).map((o) => `operation:${o.id}:${o.startsAt}`),
          ],
        } satisfies Situation,
      ];
    }),
  );
}
