import { LOCAL_OFFSET_HOURS } from "./money.ts";

/** Heures locales de Djibouti (UTC+3, sans heure d'été). Le stockage reste en UTC. */
const OFFSET_MS = LOCAL_OFFSET_HOURS * 3_600_000;

/** Jour local (AAAA-MM-JJ) d'un instant. */
export function localDate(instant: Date): string {
  return new Date(instant.getTime() + OFFSET_MS).toISOString().slice(0, 10);
}

/** Jour ISO de la semaine : 1 = lundi ... 7 = dimanche. */
export function isoWeekday(date: string): number {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** Instant UTC correspondant à une date et une heure locales. */
export function localToUtc(date: string, time: string): Date {
  const [h, m] = time.split(":").map(Number);
  const [y, mo, d] = date.split("-").map(Number);
  return new Date(
    Date.UTC(y as number, (mo as number) - 1, d as number, h as number, m as number) - OFFSET_MS,
  );
}

export function minutesOfDay(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return (h as number) * 60 + (m as number);
}

export function formatLocal(instant: Date): { date: string; time: string } {
  const local = new Date(instant.getTime() + OFFSET_MS).toISOString();
  return { date: local.slice(0, 10), time: local.slice(11, 16) };
}

/**
 * Condition SQL « `column` tombe entre ces deux jours locaux (inclus) ». Écrite en bornes UTC fixes : le résultat ne dépend
 * pas du fuseau de la session PostgreSQL et un index sur la colonne reste utilisable. `from` et `to` sont des paramètres SQL.
 */
export const localDays = (column: string, from: string, to: string = from): string =>
  `(${column} >= (${from}::date::timestamp - interval '${LOCAL_OFFSET_HOURS} hours') at time zone 'UTC'
    and ${column} < ((${to}::date + 1)::timestamp - interval '${LOCAL_OFFSET_HOURS} hours') at time zone 'UTC')`;

/** Date AAAA-MM-JJ qui existe réellement au calendrier (2026-02-31 est refusée). */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Date décalée de `days` jours (négatif : avant). */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Nombre de jours entre deux dates (positif si `to` est après `from`). */
export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
