import { createHash } from "node:crypto";
import type { Db, Tx } from "../../db.ts";
import { bedStays } from "../hospitalization/service.ts";
import { situations, type BedStay, type Named, type Situation } from "./situation.ts";
import { cutoffOf, type MealService } from "./settings.ts";

/** Commandes d'un repas, confrontées à la situation du moment et à ce que la cuisine a déjà préparé. */

export type Decision = "meal" | "fasting" | "none";
export type Outcome = "served" | "refused" | "not_served";
/** `tray` : un plateau part ; les autres états disent pourquoi il n'y en a pas. */
export type State = "tray" | "none" | "fasting" | "to_confirm" | "left";

/** Un plateau tel que la cuisine le lit. Aucun nom, aucun motif, aucun texte du dossier. */
export interface Tray {
  state: State;
  ward: string | null;
  bedCode: string | null;
  bedLabel: string | null;
  floor: number | null;
  room: string | null;
  diet: Named | null;
  texture: Named | null;
  note: string | null;
  allergies: Named[];
  /** Une allergie du dossier n'a pas été triée : la cuisine appelle l'unité avant d'envoyer. */
  allergyToCheck: boolean;
}
export type Change = "new" | "stop" | "bed" | "diet" | "allergy" | "note";

export interface OrderRow {
  id: string;
  stay_id: string;
  day: string;
  service_code: string;
  decision: Decision;
  reason: string | null;
  confirmed_for: string[];
  late: boolean;
  version: number;
  ordered_by_name: string | null;
  ordered_at: Date;
  prepared: Tray | null;
  prepared_at: Date | null;
  outcome: Outcome | null;
  outcome_reason: string | null;
  outcome_by_name: string | null;
  outcome_at: Date | null;
}
export const ORDER = `id, stay_id, day::text as day, service_code, decision, reason, confirmed_for, late, version, ordered_by_name,
  ordered_at, prepared, prepared_at, outcome, outcome_reason, outcome_by_name, outcome_at`;

export function stateOf(order: OrderRow, s: Situation): State {
  if (!s.present) return "left";
  if (order.decision !== "meal") return order.decision;
  if (s.fasting) return "fasting";
  return s.concerns.every((c) => order.confirmed_for.includes(c)) ? "tray" : "to_confirm";
}

const trayNow = (order: OrderRow, stay: BedStay, s: Situation): Tray => ({
  state: stateOf(order, s),
  ward: stay.ward,
  bedCode: stay.bedCode,
  bedLabel: stay.bedLabel,
  floor: stay.floor,
  room: stay.room,
  diet: s.diet,
  texture: s.texture,
  note: s.note,
  allergies: s.allergies.flatMap((a) => a.kitchen ?? []),
  allergyToCheck: s.allergies.some((a) => a.state === "to_sort"),
});

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const codes = (list: Named[]) => list.map((a) => a.labelFr).sort();

/** Ce qui a changé depuis la préparation. Seul un plateau compte : rien à dire si rien ne partait ni ne part. */
export function changesOf(before: Tray | null, now: Tray): Change[] {
  const was = before?.state === "tray";
  const is = now.state === "tray";
  if (!is) return was ? ["stop"] : [];
  if (!was || !before) return ["new"];
  return [
    ...(before.bedCode === now.bedCode ? [] : (["bed"] as const)),
    ...(before.diet?.code === now.diet?.code && before.texture?.code === now.texture?.code
      ? []
      : (["diet"] as const)),
    ...(same(codes(before.allergies), codes(now.allergies)) &&
    before.allergyToCheck === now.allergyToCheck
      ? []
      : (["allergy"] as const)),
    ...(before.note === now.note ? [] : (["note"] as const)),
  ];
}

export interface Line {
  order: OrderRow;
  stay: BedStay;
  situation: Situation | null;
  now: Tray;
  changes: Change[];
  /** Commandé ou modifié après l'heure limite. */
  late: boolean;
}

/**
 * Lignes d'un repas. `live` faux (jour passé) : ce qui a été préparé, figé ; le patient a peut-être changé de lit depuis.
 * Un plateau distribué, refusé ou non remis ne change plus non plus.
 */
export async function mealLines(
  tx: Tx | Db,
  meal: MealService,
  day: string,
  live: boolean,
): Promise<Line[]> {
  const orders = (
    await tx.query<OrderRow>(
      `select ${ORDER} from meals.orders where day = $1 and service_code = $2 order by ordered_at, id`,
      [day, meal.code],
    )
  ).rows.filter((o) => live || o.prepared);
  const stays = new Map(
    (await bedStays(tx, { ids: orders.map((o) => o.stay_id) })).map((s) => [s.id, s]),
  );
  const found = live ? await situations(tx, [...stays.values()], meal, day) : new Map();
  const cutoff = cutoffOf(meal, day);
  const lines = orders.flatMap((order): Line[] => {
    const stay = stays.get(order.stay_id);
    if (!stay) return [];
    const situation: Situation | null = found.get(stay.id) ?? null;
    const frozen = order.prepared && (order.outcome || !situation) ? order.prepared : null;
    const now = frozen ?? trayNow(order, stay, situation as Situation);
    const dietLate = cutoff && situation?.dietSetAt ? situation.dietSetAt > cutoff : false;
    return [
      {
        order,
        stay,
        situation,
        now,
        changes: frozen ? [] : changesOf(order.prepared, now),
        late: order.late || dietLate,
      },
    ];
  });
  const place = (l: Line): string => {
    const t = l.now.bedCode ? l.now : (l.order.prepared ?? l.now);
    return `${t.ward ?? ""}|${t.bedCode ?? ""}`;
  };
  return lines.sort((a, b) => place(a).localeCompare(place(b)));
}

export interface SheetRow {
  version: number;
  prepared_by_name: string | null;
  prepared_at: Date;
}
export async function sheetOf(
  tx: Tx | Db,
  day: string,
  code: string,
): Promise<SheetRow | undefined> {
  const res = await tx.query<SheetRow>(
    "select version, prepared_by_name, prepared_at from meals.sheets where day = $1 and service_code = $2",
    [day, code],
  );
  return res.rows[0];
}

/** Empreinte de ce qui est affiché : la cuisine ne peut valider que ce qu'elle a lu. */
export const fingerprint = (lines: readonly Line[], version: number): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        version,
        lines.filter((l) => !l.order.outcome).map((l) => [l.order.id, l.now]),
      ]),
    )
    .digest("hex")
    .slice(0, 32);

/** Menus du repas : le menu commun d'abord. */
export async function menusOf(tx: Tx | Db, day: string, code: string) {
  const res = await tx.query<{ diet_code: string; text_fr: string; text_ar: string }>(
    "select diet_code, text_fr, text_ar from meals.menus where day = $1 and service_code = $2 order by diet_code",
    [day, code],
  );
  return res.rows.map((r) => ({
    dietCode: r.diet_code || null,
    textFr: r.text_fr,
    textAr: r.text_ar,
  }));
}
