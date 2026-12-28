import type { Tx } from "../../db.ts";
import { encounterDepartments } from "../billing/export.ts";
import { encounterWards } from "../hospitalization/export.ts";

/**
 * Psychiatrie : jamais exportée, tant que la direction médicale n'a pas répondu à D-20 et Q53. Tout ce qui se rattache à un
 * passage en psychiatrie est retenu : passage, séjour, constantes, diagnostics, prescriptions, analyses et imagerie.
 */
const DEPARTMENT = /^PSY/i;
/** Le nom d'une unité de lits est un texte libre, en français ou en arabe (« تنفس », respiration, n'est pas concerné). */
const WARD = /psy|(?<!ت)نفس/i;
/** Chapitre V de la CIM-10 (F00 à F99, troubles mentaux) : retenu même quand un autre service l'a écrit. */
const MENTAL_HEALTH = /^F\d/i;

export const isMentalHealthCode = (code: string): boolean => MENTAL_HEALTH.test(code.trim());

/** Passages qui peuvent sortir. Un passage introuvable est retenu : dans le doute, rien ne sort. */
export async function exportableEncounters(
  tx: Tx,
  ids: readonly string[],
): Promise<ReadonlySet<string>> {
  const unique = [...new Set(ids)];
  const departments = await encounterDepartments(tx, unique);
  const wards = await encounterWards(tx, unique);
  return new Set(
    unique.filter((id) => {
      const department = departments.get(id);
      return (
        department !== undefined &&
        !DEPARTMENT.test(department) &&
        !(wards.get(id) ?? []).some((w) => WARD.test(w))
      );
    }),
  );
}
