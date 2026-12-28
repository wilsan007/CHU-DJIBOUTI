import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { groupBy } from "../../common/group.ts";
import { localDate } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError } from "../../errors.ts";
import { bedStays } from "../hospitalization/service.ts";
import { patientSummaries } from "../identity/interface.ts";
import { deceasedStays } from "../inpatient/summary.ts";
import { fingerprint, mealLines, menusOf, sheetOf, type Line, type Tray } from "./orders.ts";
import {
  cutoffOf,
  getOptions,
  listDiets,
  lockMeal,
  requireMeal,
  requireOpenMeal,
  type MealService,
} from "./settings.ts";

/** Côté cuisine : ni diagnostic, ni motif, ni allergie aux médicaments. Le nom seulement si le CHU l'a décidé (D-15). */

const isLive = (day: string): boolean => day >= localDate(new Date());

/** Nombre de plateaux par régime et par texture, unité par unité ou pour tout le repas. */
export function countTrays(trays: readonly Tray[]) {
  const groups = groupBy(trays, (t) => `${t.diet?.code ?? ""}|${t.texture?.code ?? ""}`);
  return [...groups.values()]
    .map((g) => ({ diet: g[0]?.diet ?? null, texture: g[0]?.texture ?? null, count: g.length }))
    .sort((a, b) => b.count - a.count);
}

async function kitchenLines(tx: Tx | Db, meal: MealService, day: string) {
  // Un patient parti dont la cuisine n'a rien préparé n'existe pas pour elle.
  return (await mealLines(tx, meal, day, isLive(day))).filter(
    (l) => l.now.state !== "left" || l.changes.length > 0,
  );
}

export async function kitchenSheet(db: Db, day: string, serviceCode: string) {
  const meal = await requireMeal(db, serviceCode);
  const lines = await kitchenLines(db, meal, day);
  const sheet = await sheetOf(db, day, meal.code);
  const options = await getOptions(db);
  const names = options.kitchenSeesName
    ? await patientSummaries(
        db,
        lines.map((l) => l.stay.patientId),
      )
    : null;
  const inBed = isLive(day) ? await bedStays(db) : [];
  const dead = await deceasedStays(
    db,
    inBed.map((s) => s.id),
  );
  const ordered = new Set(lines.map((l) => l.stay.id));
  const validated = new Map(
    (
      await db.query<{ ward: string; validated_at: Date }>(
        "select ward, validated_at from meals.ward_orders where day = $1 and service_code = $2",
        [day, meal.code],
      )
    ).rows.map((r) => [r.ward, r.validated_at]),
  );
  const wards = groupBy(
    inBed.filter((s) => s.ward && !dead.has(s.id)),
    (s) => s.ward as string,
  );
  const trays = lines.map((l) => l.now).filter((t) => t.state === "tray");
  return {
    day,
    service: meal,
    cutoffAt: cutoffOf(meal, day)?.toISOString() ?? null,
    open: isLive(day) && meal.active,
    namesShown: options.kitchenSeesName,
    sheet: sheet
      ? {
          version: sheet.version,
          by: sheet.prepared_by_name,
          at: sheet.prepared_at.toISOString(),
        }
      : null,
    fingerprint: fingerprint(lines, sheet?.version ?? 0),
    counts: countTrays(trays),
    trays: trays.length,
    changes: sheet ? lines.filter((l) => l.changes.length > 0).length : 0,
    wards: [...wards].map(([ward, stays]) => ({
      ward,
      patients: stays.length,
      validatedAt: validated.get(ward)?.toISOString() ?? null,
      missingBeds: stays.filter((s) => !ordered.has(s.id)).map((s) => s.bedCode as string),
    })),
    menus: await menusOf(db, day, meal.code),
    lines: lines.map((l) => ({
      orderId: l.order.id,
      stayNumber: l.stay.number,
      ...(names ? { patientName: names.get(l.stay.patientId)?.name ?? null } : {}),
      ...l.now,
      // Dans quel état et dans quel lit la cuisine avait laissé ce plateau.
      before: l.changes.length > 0 ? l.order.prepared : null,
      prepared: l.order.prepared?.state === "tray",
      // Avant la première préparation, tout est nouveau : rien à signaler.
      changes: sheet ? l.changes : [],
      late: l.late,
      outcome: l.order.outcome,
    })),
  };
}
export type KitchenSheet = Awaited<ReturnType<typeof kitchenSheet>>;

/**
 * Lance la préparation, ou prend en compte les changements. La cuisine n'accepte que ce qu'elle a lu : si une ligne a changé
 * depuis l'affichage, ou si un collègue l'a déjà fait, elle relit d'abord.
 */
export async function prepare(
  db: Db,
  ctx: RequestContext,
  input: { day: string; serviceCode: string; fingerprint: string },
) {
  return withTransaction(db, async (tx) => {
    const meal = await requireOpenMeal(tx, input.day, input.serviceCode);
    await lockMeal(tx, input.day, meal.code);
    const lines = await kitchenLines(tx, meal, input.day);
    const sheet = await sheetOf(tx, input.day, meal.code);
    if (fingerprint(lines, sheet?.version ?? 0) !== input.fingerprint)
      throw new DomainError(
        "sheet_changed",
        "La liste a changé depuis l'affichage : relisez-la, puis validez.",
        409,
      );
    if (lines.length === 0)
      throw new DomainError("nothing_ordered", "Aucune commande pour ce repas.", 409);
    const todo = lines.filter((l: Line) => !l.order.outcome && (!sheet || l.changes.length > 0));
    if (todo.length === 0)
      throw new DomainError("nothing_new", "Aucun changement à prendre en compte.", 409);
    await tx.query(
      `insert into meals.sheets as s (day, service_code, prepared_by, prepared_by_name) values ($1, $2, $3, $4)
       on conflict (day, service_code) do update set version = s.version + 1, prepared_by = excluded.prepared_by,
         prepared_by_name = excluded.prepared_by_name, prepared_at = now()`,
      [input.day, meal.code, ctx.user.id, ctx.user.name],
    );
    await tx.query(
      `update meals.orders o set prepared = x.tray, prepared_at = now()
         from jsonb_to_recordset($1::jsonb) as x(id uuid, tray jsonb) where o.id = x.id`,
      [JSON.stringify(todo.map((l) => ({ id: l.order.id, tray: l.now })))],
    );
    await writeAudit(tx, ctx, {
      action: sheet ? "meals.changes-taken" : "meals.prepare",
      entityType: "meal",
      entityId: `${input.day}/${meal.code}`,
      detail: { lines: todo.length },
    });
    return { trays: lines.filter((l) => l.now.state === "tray").length, updated: todo.length };
  });
}

export async function saveMenu(
  db: Db,
  ctx: RequestContext,
  input: {
    day: string;
    serviceCode: string;
    dietCode: string | null;
    textFr: string;
    textAr: string;
  },
) {
  return withTransaction(db, async (tx) => {
    const meal = await requireOpenMeal(tx, input.day, input.serviceCode);
    const diet = input.dietCode;
    if (diet && !(await listDiets(tx)).some((d) => d.code === diet && d.kind === "diet"))
      throw new DomainError("unknown_diet", "Ce régime n'est pas au catalogue.", 400);
    const key = [input.day, meal.code, diet ?? ""];
    if (!input.textFr && !input.textAr)
      await tx.query(
        "delete from meals.menus where day = $1 and service_code = $2 and diet_code = $3",
        key,
      );
    else
      await tx.query(
        `insert into meals.menus (day, service_code, diet_code, text_fr, text_ar, updated_by, updated_by_name)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (day, service_code, diet_code) do update set text_fr = excluded.text_fr, text_ar = excluded.text_ar,
           updated_by = excluded.updated_by, updated_by_name = excluded.updated_by_name, updated_at = now()`,
        [...key, input.textFr, input.textAr, ctx.user.id, ctx.user.name],
      );
    await writeAudit(tx, ctx, {
      action: "meals.menu-save",
      entityType: "meal",
      entityId: `${input.day}/${meal.code}`,
      detail: { diet },
    });
    return { menus: await menusOf(tx, input.day, meal.code) };
  });
}
