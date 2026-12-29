import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { addDays, formatLocal, localDate } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { bedStays, requireWard } from "../hospitalization/service.ts";
import { patientSummaries } from "../identity/interface.ts";
import { deceasedStays } from "../inpatient/summary.ts";
import {
  mealLines,
  menusOf,
  ORDER,
  sheetOf,
  type Decision,
  type OrderRow,
  type Outcome,
} from "./orders.ts";
import {
  cutoffOf,
  listDiets,
  listMealServices,
  lockMeal,
  lockStayMeals,
  requireMeal,
  requireOpenMeal,
  type MealService,
} from "./settings.ts";
import {
  openFasts,
  showFast,
  situations,
  sortedAllergies,
  type BedStay,
  type Situation,
} from "./situation.ts";

/** Côté unité de soins : régime, jeûne, allergies à transmettre, commande et distribution. */

/** Séjour en cours : le patient est au lit et son décès n'est pas constaté. */
async function requireInBed(tx: Tx, stayId: string): Promise<BedStay> {
  const [stay] = await bedStays(tx, { ids: [stayId] });
  if (!stay) throw notFound("Séjour");
  if (!stay.inBed || (await deceasedStays(tx, [stayId])).size > 0)
    throw new DomainError("stay_not_admitted", "Ce patient n'est pas hospitalisé.", 409);
  return stay;
}

/**
 * Repas déjà pris en charge par la cuisine (heure limite passée ou préparation commencée) pour ce patient : le changement
 * lui est signalé à l'écran, mais il faut aussi l'appeler.
 */
async function mealsToCall(tx: Tx, stayId: string) {
  const now = new Date();
  const services = new Map((await listMealServices(tx)).map((s) => [s.code, s]));
  const res = await tx.query<OrderRow>(
    `select ${ORDER} from meals.orders where stay_id = $1 and day >= $2 and decision = 'meal' and outcome is null
      order by day, service_code`,
    [stayId, localDate(now)],
  );
  return res.rows.flatMap((o) => {
    const s = services.get(o.service_code) as MealService;
    const cutoff = cutoffOf(s, o.day);
    return o.prepared || (cutoff && now > cutoff)
      ? [{ day: o.day, serviceCode: s.code, labelFr: s.labelFr, labelAr: s.labelAr }]
      : [];
  });
}

/* ------------------------------------------------------------------ régime, jeûne, allergies */

export interface DietInput {
  dietCode: string | null;
  textureCode: string | null;
  note: string | null;
  /** Dernier régime lu à l'écran : un autre soignant en a peut-être noté un entre-temps. */
  lastId: number | null;
}
export async function setDiet(db: Db, ctx: RequestContext, stayId: string, input: DietInput) {
  return withTransaction(db, async (tx) => {
    await lockStayMeals(tx, stayId);
    const stay = await requireInBed(tx, stayId);
    const last = (
      await tx.query<{
        id: string;
        diet_code: string | null;
        texture_code: string | null;
        kitchen_note: string | null;
      }>(
        "select id, diet_code, texture_code, kitchen_note from meals.stay_diets where stay_id = $1 order by id desc limit 1",
        [stayId],
      )
    ).rows[0];
    if ((last ? Number(last.id) : null) !== input.lastId)
      throw new DomainError(
        "diet_changed",
        "Une autre personne vient de changer ce régime : relisez-le avant d'enregistrer.",
        409,
      );
    if (
      (last?.diet_code ?? null) === input.dietCode &&
      (last?.texture_code ?? null) === input.textureCode &&
      (last?.kitchen_note ?? null) === input.note
    )
      throw new DomainError("nothing_changed", "Ce régime est déjà celui du patient.", 409);
    const diets = await listDiets(tx);
    for (const [code, kind, before] of [
      [input.dietCode, "diet", last?.diet_code],
      [input.textureCode, "texture", last?.texture_code],
    ] as const)
      if (
        code !== null &&
        code !== before &&
        !diets.some((d) => d.code === code && d.kind === kind && d.active)
      )
        throw new DomainError("unknown_diet", "Ce régime n'est pas au catalogue.", 400);
    await tx.query(
      `insert into meals.stay_diets (stay_id, diet_code, texture_code, kitchen_note, set_by, set_by_name)
       values ($1, $2, $3, $4, $5, $6)`,
      [stayId, input.dietCode, input.textureCode, input.note, ctx.user.id, ctx.user.name],
    );
    await writeAudit(tx, ctx, {
      action: "meals.diet-set",
      entityType: "stay",
      entityId: stayId,
      patientId: stay.patientId,
    });
    return { toCall: await mealsToCall(tx, stayId) };
  });
}

export async function startFast(
  db: Db,
  ctx: RequestContext,
  stayId: string,
  input: { startsAt?: string | undefined; endsAt?: string | undefined; reason: string },
) {
  return withTransaction(db, async (tx) => {
    await lockStayMeals(tx, stayId);
    const stay = await requireInBed(tx, stayId);
    const now = Date.now();
    const startsAt = input.startsAt ? new Date(input.startsAt) : new Date(now);
    const endsAt = input.endsAt ? new Date(input.endsAt) : null;
    const DAY = 86_400_000;
    if (
      startsAt.getTime() < now - DAY ||
      startsAt.getTime() > now + 7 * DAY ||
      (endsAt && (endsAt <= startsAt || endsAt.getTime() <= now))
    )
      throw new DomainError("bad_dates", "Vérifiez les heures de début et de fin.", 400);
    // Un jeûne arrivé à sa fin prévue laisse la place au suivant.
    await tx.query(
      `update meals.fasts set lifted_at = ends_at, lifted_by = set_by, lifted_by_name = set_by_name
        where stay_id = $1 and lifted_at is null and ends_at <= now()`,
      [stayId],
    );
    const res = await tx.query<{ id: string }>(
      `insert into meals.fasts (stay_id, starts_at, ends_at, reason, set_by, set_by_name)
       values ($1, $2, $3, $4, $5, $6) on conflict do nothing returning id`,
      [stayId, startsAt, endsAt, input.reason, ctx.user.id, ctx.user.name],
    );
    if (!res.rows[0])
      throw new DomainError(
        "already_fasting",
        "Un jeûne est déjà noté pour ce patient : levez-le d'abord.",
        409,
      );
    await writeAudit(tx, ctx, {
      action: "meals.fast-start",
      entityType: "stay",
      entityId: stayId,
      patientId: stay.patientId,
    });
    return { id: res.rows[0].id, toCall: await mealsToCall(tx, stayId) };
  });
}

export async function liftFast(db: Db, ctx: RequestContext, fastId: string) {
  return withTransaction(db, async (tx) => {
    const res = await tx.query<{ stay_id: string; lifted_at: Date | null }>(
      "select stay_id, lifted_at from meals.fasts where id = $1 for update",
      [fastId],
    );
    const fast = res.rows[0];
    if (!fast) throw notFound("Jeûne");
    if (fast.lifted_at) throw new DomainError("already_lifted", "Ce jeûne est déjà levé.", 409);
    await tx.query(
      "update meals.fasts set lifted_at = now(), lifted_by = $2, lifted_by_name = $3 where id = $1",
      [fastId, ctx.user.id, ctx.user.name],
    );
    const [stay] = await bedStays(tx, { ids: [fast.stay_id] });
    await writeAudit(tx, ctx, {
      action: "meals.fast-lift",
      entityType: "stay",
      entityId: fast.stay_id,
      patientId: stay?.patientId ?? null,
    });
    return { toCall: await mealsToCall(tx, fast.stay_id) };
  });
}

/** Un soignant dit si une allergie du dossier concerne la cuisine, et avec quels mots. */
export async function sortAllergy(
  db: Db,
  ctx: RequestContext,
  stayId: string,
  allergyId: string,
  input: { isFood: boolean; kitchenLabel?: string | undefined },
) {
  return withTransaction(db, async (tx) => {
    const stay = await requireInBed(tx, stayId);
    const mine = (await sortedAllergies(tx, [stay.patientId])).get(stay.patientId) ?? [];
    if (!mine.some((a) => a.id === allergyId)) throw notFound("Allergie");
    await tx.query(
      `insert into meals.allergy_choices (allergy_id, is_food, kitchen_label, chosen_by, chosen_by_name)
       values ($1, $2, $3, $4, $5)
       on conflict (allergy_id) do update set is_food = excluded.is_food, kitchen_label = excluded.kitchen_label,
         chosen_by = excluded.chosen_by, chosen_by_name = excluded.chosen_by_name, chosen_at = now()`,
      [
        allergyId,
        input.isFood,
        input.isFood ? input.kitchenLabel : null,
        ctx.user.id,
        ctx.user.name,
      ],
    );
    await writeAudit(tx, ctx, {
      action: "meals.allergy-sort",
      entityType: "allergy",
      entityId: allergyId,
      patientId: stay.patientId,
    });
    return { toCall: await mealsToCall(tx, stayId) };
  });
}

/* ------------------------------------------------------------------ commande */

export interface Choice {
  decision: Decision;
  reason?: string | undefined;
  /** Jeûnes et interventions lus à l'écran et confirmés par le soignant. */
  confirmed: string[];
}

function checkChoice(choice: Choice, s: Situation, bed: string | null): void {
  if (choice.decision !== "meal") return;
  if (s.fasting)
    throw new DomainError(
      "patient_fasting",
      `Lit ${bed ?? "?"} : le patient est à jeun. Levez le jeûne avant de commander.`,
      409,
      { bed },
    );
  if (s.concerns.some((c) => !choice.confirmed.includes(c)))
    throw new DomainError(
      "confirm_needed",
      `Lit ${bed ?? "?"} : un jeûne ou une intervention touche ce jour. Confirmez que le patient peut manger.`,
      409,
      { bed, concerns: s.concerns },
    );
}

/** Heure limite passée, ou cuisine déjà au travail : commander reste possible, après l'avoir appelée. */
async function isLate(tx: Tx, meal: MealService, day: string): Promise<boolean> {
  const cutoff = cutoffOf(meal, day);
  return (
    (cutoff !== null && new Date() > cutoff) || (await sheetOf(tx, day, meal.code)) !== undefined
  );
}
const lateOrder = () =>
  new DomainError(
    "late_order",
    "L'heure limite est passée ou la cuisine a commencé : appelez-la, puis confirmez la commande tardive.",
    409,
  );

export interface WardOrder {
  ward: string;
  day: string;
  serviceCode: string;
  confirmLate: boolean;
  lines: (Choice & { stayId: string })[];
}
/** Commande de toute l'unité : un seul agent la valide, et seulement pour les patients qu'il a sous les yeux. */
export async function orderWard(db: Db, ctx: RequestContext, input: WardOrder) {
  return withTransaction(db, async (tx) => {
    await requireWard(tx, input.ward);
    const meal = await requireOpenMeal(tx, input.day, input.serviceCode);
    await lockMeal(tx, input.day, meal.code);
    const taken = await tx.query(
      `insert into meals.ward_orders (ward, day, service_code, validated_by, validated_by_name)
       values ($1, $2, $3, $4, $5) on conflict do nothing`,
      [input.ward, input.day, meal.code, ctx.user.id, ctx.user.name],
    );
    if (!taken.rowCount) {
      const by = (
        await tx.query<{ validated_by_name: string | null; validated_at: Date }>(
          "select validated_by_name, validated_at from meals.ward_orders where ward = $1 and day = $2 and service_code = $3",
          [input.ward, input.day, meal.code],
        )
      ).rows[0];
      throw new DomainError(
        "already_validated",
        `Commande déjà validée par ${by?.validated_by_name ?? "un autre agent"} à ${formatLocal(by?.validated_at ?? new Date()).time}.`,
        409,
      );
    }
    const all = await bedStays(tx, { ward: input.ward });
    const found = await situations(tx, all, meal, input.day);
    const stays = all.filter((s) => found.get(s.id)?.present);
    if (stays.length === 0)
      throw new DomainError("ward_empty", "Aucun patient dans cette unité.", 409);
    const ordered = new Set(
      (
        await tx.query<{ stay_id: string }>(
          "select stay_id from meals.orders where day = $1 and service_code = $2 and stay_id = any($3::uuid[])",
          [input.day, meal.code, stays.map((s) => s.id)],
        )
      ).rows.map((r) => r.stay_id),
    );
    const expected = stays.filter((s) => !ordered.has(s.id));
    const lines = new Map(input.lines.map((l) => [l.stayId, l]));
    if (lines.size !== expected.length || expected.some((s) => !lines.has(s.id)))
      throw new DomainError(
        "ward_changed",
        "Les patients de l'unité ont changé depuis l'affichage : relisez la liste, puis validez.",
        409,
      );
    const late = await isLate(tx, meal, input.day);
    if (late && !input.confirmLate && input.lines.some((l) => l.decision === "meal"))
      throw lateOrder();
    for (const s of expected)
      checkChoice(lines.get(s.id) as Choice, found.get(s.id) as Situation, s.bedCode);
    await tx.query(
      `insert into meals.orders (stay_id, day, service_code, decision, reason, confirmed_for, late, ordered_by, ordered_by_name)
       select x.stay_id, $2, $3, x.decision, x.reason, array(select jsonb_array_elements_text(x.confirmed)), $4, $5, $6
         from jsonb_to_recordset($1::jsonb) as x(stay_id uuid, decision text, reason text, confirmed jsonb)`,
      [
        JSON.stringify(
          expected.map((s) => {
            const l = lines.get(s.id) as Choice;
            return {
              stay_id: s.id,
              decision: l.decision,
              reason: l.reason ?? null,
              confirmed: l.confirmed,
            };
          }),
        ),
        input.day,
        meal.code,
        late,
        ctx.user.id,
        ctx.user.name,
      ],
    );
    await writeAudit(tx, ctx, {
      action: "meals.ward-order",
      entityType: "meal",
      entityId: `${input.day}/${meal.code}`,
      detail: { ward: input.ward, patients: expected.length, late },
    });
    return { ordered: expected.length };
  });
}

export interface StayOrder extends Choice {
  day: string;
  serviceCode: string;
  /** Version lue à l'écran ; 0 : aucune commande n'était affichée. */
  version: number;
  confirmLate: boolean;
}
/** Commande d'un seul patient : arrivé après la validation, ou décision qui change. */
export async function orderStay(db: Db, ctx: RequestContext, stayId: string, input: StayOrder) {
  return withTransaction(db, async (tx) => {
    const meal = await requireOpenMeal(tx, input.day, input.serviceCode);
    await lockMeal(tx, input.day, meal.code);
    const stay = await requireInBed(tx, stayId);
    const old = (
      await tx.query<OrderRow>(
        `select ${ORDER} from meals.orders where stay_id = $1 and day = $2 and service_code = $3 for update`,
        [stayId, input.day, meal.code],
      )
    ).rows[0];
    if ((old?.version ?? 0) !== input.version)
      throw new DomainError(
        "order_changed",
        "Une autre personne vient de commander ou de changer ce repas : relisez-le.",
        409,
      );
    if (old?.outcome)
      throw new DomainError("already_recorded", "Ce repas est déjà noté comme terminé.", 409);
    const situation = (await situations(tx, [stay], meal, input.day)).get(stayId) as Situation;
    checkChoice(input, situation, stay.bedCode);
    const late = await isLate(tx, meal, input.day);
    // Annuler un plateau est toujours possible : mieux vaut un plateau de trop qu'un repas donné à un patient à jeun.
    if (late && input.decision === "meal" && !input.confirmLate) throw lateOrder();
    const res = await tx.query<{ version: number }>(
      `insert into meals.orders as o (stay_id, day, service_code, decision, reason, confirmed_for, late, ordered_by, ordered_by_name)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (stay_id, day, service_code) do update set decision = excluded.decision, reason = excluded.reason,
         confirmed_for = excluded.confirmed_for, late = o.late or excluded.late, version = o.version + 1,
         ordered_by = excluded.ordered_by, ordered_by_name = excluded.ordered_by_name, ordered_at = now()
       returning version`,
      [
        stayId,
        input.day,
        meal.code,
        input.decision,
        input.reason ?? null,
        input.confirmed,
        late,
        ctx.user.id,
        ctx.user.name,
      ],
    );
    await writeAudit(tx, ctx, {
      action: old ? "meals.order-change" : "meals.order",
      entityType: "stay",
      entityId: stayId,
      patientId: stay.patientId,
      detail: { day: input.day, service: meal.code, late },
    });
    return { version: res.rows[0]?.version, late };
  });
}

/* ------------------------------------------------------------------ distribution */

export interface OutcomeInput {
  day: string;
  serviceCode: string;
  items: { orderId: string; version: number; outcome: Outcome; reason?: string | undefined }[];
}
/** Plateaux distribués, refusés ou non remis. Deux agents sur la même liste : le deuxième est prévenu, rien n'est écrasé. */
export async function recordOutcomes(db: Db, ctx: RequestContext, input: OutcomeInput) {
  return withTransaction(db, async (tx) => {
    const meal = await requireMeal(tx, input.serviceCode);
    const today = localDate(new Date());
    if (input.day > today)
      throw new DomainError("too_early", "Ce repas n'est pas encore servi.", 400);
    await lockMeal(tx, input.day, meal.code);
    const lines = new Map(
      (await mealLines(tx, meal, input.day, input.day === today)).map((l) => [l.order.id, l]),
    );
    for (const item of input.items) {
      const line = lines.get(item.orderId);
      if (!line) throw notFound("Commande préparée");
      const bed = line.order.prepared?.bedCode ?? line.now.bedCode ?? "?";
      if (line.order.outcome)
        throw new DomainError(
          "already_recorded",
          `Lit ${bed} : déjà noté par ${line.order.outcome_by_name ?? "un autre agent"}.`,
          409,
          { orderId: item.orderId },
        );
      if (line.order.version !== item.version)
        throw new DomainError("order_changed", `Lit ${bed} : la commande a changé, relisez.`, 409);
      if (line.order.prepared?.state !== "tray")
        throw new DomainError(
          "not_prepared",
          `Lit ${bed} : la cuisine n'a pas préparé de plateau pour ce repas.`,
          409,
        );
      // Le plateau préparé ne correspond plus au patient : on ne le note « distribué » qu'en expliquant.
      if (
        item.outcome === "served" &&
        !item.reason &&
        line.changes.some((c) => c !== "bed" && c !== "note")
      )
        throw new DomainError(
          "tray_outdated",
          `Lit ${bed} : le régime, une allergie ou un jeûne a changé depuis la préparation. Ne donnez pas ce plateau ; s'il est déjà mangé, écrivez pourquoi.`,
          409,
          { orderId: item.orderId },
        );
    }
    await tx.query(
      `update meals.orders o set outcome = x.outcome, outcome_reason = x.reason, outcome_by = $2, outcome_by_name = $3,
              outcome_at = now()
         from jsonb_to_recordset($1::jsonb) as x(id uuid, outcome text, reason text) where o.id = x.id`,
      [
        JSON.stringify(
          input.items.map((i) => ({ id: i.orderId, outcome: i.outcome, reason: i.reason ?? null })),
        ),
        ctx.user.id,
        ctx.user.name,
      ],
    );
    await writeAudit(tx, ctx, {
      action: "meals.outcomes",
      entityType: "meal",
      entityId: `${input.day}/${meal.code}`,
      detail: { orders: input.items.map((i) => i.orderId) },
    });
    return { recorded: input.items.length };
  });
}

/** Résultat noté par erreur : effacé avec un motif, qui reste au journal. */
export async function voidOutcome(db: Db, ctx: RequestContext, orderId: string, reason: string) {
  return withTransaction(db, async (tx) => {
    const res = await tx.query<OrderRow>(
      `select ${ORDER} from meals.orders where id = $1 for update`,
      [orderId],
    );
    const order = res.rows[0];
    if (!order) throw notFound("Commande");
    if (!order.outcome)
      throw new DomainError("no_outcome", "Rien n'est noté pour ce plateau.", 409);
    await tx.query(
      `update meals.orders set outcome = null, outcome_reason = null, outcome_by = null, outcome_by_name = null,
              outcome_at = null, version = version + 1 where id = $1`,
      [orderId],
    );
    const [stay] = await bedStays(tx, { ids: [order.stay_id] });
    await writeAudit(tx, ctx, {
      action: "meals.outcome-void",
      entityType: "stay",
      entityId: order.stay_id,
      patientId: stay?.patientId ?? null,
      detail: { day: order.day, service: order.service_code, was: order.outcome, reason },
    });
    return { ok: true };
  });
}

/* ------------------------------------------------------------------ lecture */

const showOrder = (o: OrderRow) => ({
  id: o.id,
  day: o.day,
  serviceCode: o.service_code,
  decision: o.decision,
  reason: o.reason,
  confirmed: o.confirmed_for,
  late: o.late,
  version: o.version,
  by: o.ordered_by_name,
  at: o.ordered_at.toISOString(),
  prepared: o.prepared?.state === "tray",
  outcome: o.outcome,
  outcomeReason: o.outcome_reason,
  outcomeBy: o.outcome_by_name,
  outcomeAt: o.outcome_at?.toISOString() ?? null,
});

/** Patients d'une unité pour un repas : ce qu'il faut pour commander, puis pour distribuer. */
export async function wardMeals(db: Db, ward: string, day: string, serviceCode: string) {
  await requireWard(db, ward);
  const meal = await requireMeal(db, serviceCode);
  const live = day >= localDate(new Date());
  const lines = await mealLines(db, meal, day, live);
  const byStay = new Map(lines.map((l) => [l.stay.id, l]));
  const here = live ? await bedStays(db, { ward }) : [];
  // Plateau préparé pour cette unité, mais patient parti ou changé d'unité : l'unité doit savoir quoi en faire.
  const moved = lines
    .filter((l) => l.order.prepared?.ward === ward && !here.some((s) => s.id === l.stay.id))
    .map((l) => l.stay);
  const stays = [...here, ...moved];
  const found = live ? await situations(db, stays, meal, day) : new Map<string, Situation>();
  const people = await patientSummaries(
    db,
    stays.map((s) => s.patientId),
  );
  const validated = (
    await db.query<{ validated_by_name: string | null; validated_at: Date }>(
      "select validated_by_name, validated_at from meals.ward_orders where ward = $1 and day = $2 and service_code = $3",
      [ward, day, meal.code],
    )
  ).rows[0];
  const sheet = await sheetOf(db, day, meal.code);
  const cutoff = cutoffOf(meal, day);
  return {
    ward,
    day,
    service: meal,
    cutoffAt: cutoff?.toISOString() ?? null,
    late: (cutoff !== null && new Date() > cutoff) || sheet !== undefined,
    preparedAt: sheet?.prepared_at.toISOString() ?? null,
    validated: validated
      ? { by: validated.validated_by_name, at: validated.validated_at.toISOString() }
      : null,
    menus: await menusOf(db, day, meal.code),
    lines: stays
      .map((s) => {
        const line = byStay.get(s.id);
        const situation = found.get(s.id);
        const person = people.get(s.patientId);
        const place = s.bedCode ? s : (line?.order.prepared ?? s);
        return {
          stayId: s.id,
          stayNumber: s.number,
          patient: person ? { name: person.name, identifier: person.identifier } : null,
          bedCode: place.bedCode,
          bedLabel: place.bedLabel,
          here: here.some((x) => x.id === s.id),
          present: situation?.present ?? false,
          diet: situation?.diet ?? line?.now.diet ?? null,
          texture: situation?.texture ?? line?.now.texture ?? null,
          note: situation?.note ?? line?.now.note ?? null,
          allergies: situation?.allergies ?? [],
          fasting: situation?.fasting ?? null,
          maybeFasting: situation?.maybeFasting ?? null,
          operations: situation?.operations ?? [],
          concerns: situation?.concerns ?? [],
          order: line ? showOrder(line.order) : null,
          state: line?.now.state ?? null,
          changes: line?.order.prepared ? line.changes : [],
        };
      })
      .filter((l) => l.present || l.order !== null),
  };
}

/** Repas d'un séjour : régime et son historique, jeûnes, allergies vues par la cuisine, derniers repas. */
export async function stayMeals(db: Db, ctx: RequestContext, stayId: string) {
  const [stay] = await bedStays(db, { ids: [stayId] });
  if (!stay) throw notFound("Séjour");
  const today = localDate(new Date());
  const situation = (await situations(db, [stay], { servedAt: null }, today)).get(
    stayId,
  ) as Situation;
  const diets = await db.query<{
    id: string;
    diet_code: string | null;
    texture_code: string | null;
    kitchen_note: string | null;
    set_by_name: string | null;
    set_at: Date;
  }>("select * from meals.stay_diets where stay_id = $1 order by id desc limit 50", [stayId]);
  const fasts = await db.query<Parameters<typeof showFast>[0] & { lifted_at: Date | null }>(
    "select * from meals.fasts where stay_id = $1 order by starts_at desc limit 50",
    [stayId],
  );
  const [open] = await openFasts(db, [stayId]);
  const orders = await db.query<OrderRow>(
    `select ${ORDER} from meals.orders where stay_id = $1 and day >= $2 order by day desc, ordered_at desc limit 60`,
    [stayId, addDays(today, -14)],
  );
  await writeAudit(db, ctx, {
    action: "meals.stay-read",
    entityType: "stay",
    entityId: stayId,
    patientId: stay.patientId,
  });
  return {
    present: situation.present,
    patientId: stay.patientId,
    allergies: situation.allergies,
    operations: situation.operations,
    diets: diets.rows.map((d) => ({
      id: Number(d.id),
      dietCode: d.diet_code,
      textureCode: d.texture_code,
      note: d.kitchen_note,
      by: d.set_by_name,
      at: d.set_at.toISOString(),
    })),
    fast: open ? showFast(open) : null,
    fasts: fasts.rows.map((f) => ({
      ...showFast(f),
      liftedAt: f.lifted_at?.toISOString() ?? null,
    })),
    orders: orders.rows.map(showOrder),
  };
}
