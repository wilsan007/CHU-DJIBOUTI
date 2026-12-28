import { useCallback, type ReactNode } from "react";
import { api } from "./api.ts";
import { DayPicker, localTime, showDay } from "./inpatient.tsx";
import { label, t } from "./i18n.ts";
import { Callout, useLive } from "./ui.tsx";

/** Pièces communes aux écrans des repas : cuisine, unité de soins, séjour et réglages. */

export interface Named {
  code: string;
  labelFr: string;
  labelAr: string;
}
export interface Setting extends Named {
  active: boolean;
  validatedBy: string | null;
  validatedOn: string | null;
}
export interface Diet extends Setting {
  kind: "diet" | "texture";
}
export interface MealService extends Setting {
  position: number;
  orderBefore: string | null;
  orderDayBefore: boolean;
  servedAt: string | null;
}
export interface MealSettingsData {
  options: { kitchenSeesName: boolean; decidedBy: string | null; decidedOn: string | null };
  diets: Diet[];
  allergens: Setting[];
  services: MealService[];
}
export type Decision = "meal" | "fasting" | "none";
export type State = "tray" | "none" | "fasting" | "to_confirm" | "left";
export type Outcome = "served" | "refused" | "not_served";
export interface Fast {
  id: string;
  startsAt: string;
  endsAt: string | null;
  reason: string;
  setBy: string | null;
}
export interface MealOperation {
  id: string;
  status: string;
  startsAt: string;
  sameDay: boolean;
}
export interface MealAllergy {
  id: string;
  label: string;
  substanceClass: string;
  severity: string;
  state: "sent" | "drug" | "not_food" | "to_sort";
  kitchen: Named | null;
}
export interface MealOrder {
  id: string;
  day: string;
  serviceCode: string;
  decision: Decision;
  reason: string | null;
  confirmed: string[];
  late: boolean;
  version: number;
  by: string | null;
  at: string;
  prepared: boolean;
  outcome: Outcome | null;
  outcomeReason: string | null;
  outcomeBy: string | null;
  outcomeAt: string | null;
}
export interface Menu {
  dietCode: string | null;
  textFr: string;
  textAr: string;
}
export interface ToCall {
  day: string;
  serviceCode: string;
  labelFr: string;
  labelAr: string;
}

export const useMealSettings = () =>
  useLive(useCallback(() => api<MealSettingsData>("/api/meals/settings"), []));
export const named = (x: Named | null | undefined): string =>
  x ? label(x.labelFr, x.labelAr) : "";
export const mealPath = (path: string, day: string, service: string): string =>
  `/api/meals/${path}?day=${day}&service=${encodeURIComponent(service)}`;

export const OUTCOME_FLAG: Record<Outcome, string> = {
  served: "flag ok",
  refused: "flag abnormal",
  not_served: "flag abnormal",
};
export const STATE_FLAG: Record<State, string> = {
  tray: "badge go",
  none: "badge",
  fasting: "flag abnormal",
  to_confirm: "flag critical",
  left: "badge",
};

/** Régime et texture. Jamais « ordinaire » par défaut : ce que personne n'a noté se lit « non précisé ». */
export function DietText({
  diet,
  texture,
}: {
  diet: Named | null;
  texture: Named | null;
}): ReactNode {
  return (
    <>
      <strong>{diet ? named(diet) : t("meals.dietUnset")}</strong>
      {texture && <> · {named(texture)}</>}
    </>
  );
}

/** Jour et repas affichés. */
export function MealPicker({
  day,
  service,
  services,
  onDay,
  onService,
}: {
  day: string;
  service: string;
  services: MealService[];
  onDay: (d: string) => void;
  onService: (code: string) => void;
}): ReactNode {
  return (
    <>
      <DayPicker date={day} onChange={onDay} />
      <label className="inline">
        {t("meals.service")}
        <select data-meal-service value={service} onChange={(e) => onService(e.target.value)}>
          {services.map((s) => (
            <option key={s.code} value={s.code}>
              {named(s)}
              {s.active ? "" : ` (${t("meals.inactive")})`}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}

/** Heure limite et menus du repas. */
export function MealFacts({
  cutoffAt,
  menus,
  diets,
}: {
  cutoffAt: string | null;
  menus: Menu[];
  diets: Diet[];
}): ReactNode {
  return (
    <>
      <p className="muted" data-cutoff>
        {cutoffAt
          ? t("meals.cutoff", {
              day: showDay(
                new Date(Date.parse(cutoffAt) + 3 * 3_600_000).toISOString().slice(0, 10),
              ),
              time: localTime(cutoffAt),
            })
          : t("meals.noCutoff")}
      </p>
      {menus.length > 0 && (
        <ul className="plain" data-menus>
          {menus.map((m) => (
            <li key={m.dietCode ?? ""}>
              <strong>
                {m.dietCode
                  ? named(diets.find((d) => d.code === m.dietCode)) || m.dietCode
                  : t("meals.menu.common")}
              </strong>{" "}
              : {label(m.textFr, m.textAr)}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** La cuisine travaille déjà : l'écran la prévient, mais un appel est plus sûr. */
export function CallKitchen({ meals }: { meals: ToCall[] }): ReactNode {
  if (meals.length === 0) return null;
  return (
    <div data-call-kitchen>
      <Callout tone="warn">
        {t("meals.callKitchen", {
          list: meals.map((m) => `${named({ ...m, code: "" })} ${showDay(m.day)}`).join(", "),
        })}
      </Callout>
    </div>
  );
}
