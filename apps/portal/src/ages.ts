import { t } from "./i18n.ts";

/** Âges d'une tranche : saisis en jours, mois ou années, enregistrés en jours. */
export const AGE_UNITS = ["days", "months", "years"] as const;
export type AgeUnit = (typeof AGE_UNITS)[number];
const DAYS: Record<AgeUnit, number> = { days: 1, months: 30.4375, years: 365.25 };

export const ageToDays = (n: number, unit: AgeUnit): number => Math.floor(n * DAYS[unit]);
/** L'unité la plus grande qui redonne exactement ce nombre de jours. */
export function ageFromDays(days: number): { n: number; unit: AgeUnit } {
  for (const unit of ["years", "months"] as const) {
    const n = Math.round(days / DAYS[unit]);
    if (n > 0 && ageToDays(n, unit) === days) return { n, unit };
  }
  return { n: days, unit: "days" };
}
const ageName = (days: number): string => {
  const { n, unit } = ageFromDays(days);
  return t(`limset.age.${unit}${n < 2 ? ".one" : ""}`, { n });
};
export const ageRange = (minDays: number, maxDays: number): string =>
  t("limset.age.range", { min: ageName(minDays), max: ageName(maxDays) });

export interface AppliedLimit {
  kind: string;
  warnMin: number;
  warnMax: number;
  age: { minDays: number; maxDays: number } | null;
}
/** Seuils qui ont fait juger une valeur inhabituelle, avec l'âge concerné. */
export const usualText = (l: AppliedLimit): string =>
  t("limset.applied", {
    min: String(l.warnMin).replace(".", ","),
    max: String(l.warnMax).replace(".", ","),
    age: l.age
      ? t("limset.forAge", { range: ageRange(l.age.minDays, l.age.maxDays) })
      : t("limset.general"),
  });
