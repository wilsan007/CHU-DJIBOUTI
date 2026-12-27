import { z } from "zod";
import { isCalendarDate, localDate } from "./time.ts";

/** Schémas communs aux dossiers de suivi (maternité, enfant, vaccination). */
export const calendarDate = z.string().refine(isCalendarDate, "date inexistante");
export const pastDate = calendarDate.refine(
  (d) => d <= localDate(new Date()),
  "date dans le futur",
);
/** Cinq minutes de tolérance : l'horloge d'un poste n'est jamais exactement celle du serveur. */
export const pastInstant = z.iso
  .datetime({ offset: true })
  .refine((v) => Date.parse(v) <= Date.now() + 5 * 60_000, "heure dans le futur");
export const freeText = (max = 4000) => z.string().trim().min(1).max(max);
/**
 * Bornes de SAISIE : elles arrêtent une faute de frappe (un poids tapé dix fois trop grand). Ce ne sont pas des seuils
 * médicaux : aucune alerte clinique n'en dépend.
 */
export const whole = (min: number, max: number) => z.number().int().min(min).max(max);
export const decimal = (min: number, max: number) =>
  z
    .number()
    .min(min)
    .max(max)
    .refine((v) => Math.abs(v * 10 - Math.round(v * 10)) < 1e-6, "un chiffre après la virgule");
/** Dose d'un médicament. La base garde deux décimales : 0,125 deviendrait 0,13 sans que personne ne le voie. */
export const doseSchema = z
  .number()
  .positive()
  .max(10000)
  .refine(
    (v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6,
    "deux décimales au plus pour une dose",
  );
export const VoidSchema = z.object({ reason: z.string().trim().min(5).max(300) });
/** Une date de prochain rendez-vous ne peut pas précéder la visite. */
export const nextAfterVisit = (v: {
  visitedOn: string;
  nextVisitOn?: string | undefined;
}): boolean => v.nextVisitOn === undefined || v.nextVisitOn > v.visitedOn;
