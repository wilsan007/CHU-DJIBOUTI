import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { calendarDate, freeText, pastDate } from "../../common/schemas.ts";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requireAnyPermission, requirePermission } from "../../http.ts";
import { printMeal } from "./documents.ts";
import { kitchenSheet, prepare, saveMenu } from "./kitchen.ts";
import { getSettings, saveAllergen, saveDiet, saveMealService, saveOptions } from "./settings.ts";
import {
  liftFast,
  orderStay,
  orderWard,
  recordOutcomes,
  setDiet,
  sortAllergy,
  startFast,
  stayMeals,
  voidOutcome,
  wardMeals,
} from "./ward.ts";

const uuid = z.string().uuid();
const instant = z.iso.datetime({ offset: true });
const reason = z.string().trim().min(3).max(300);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "heure attendue : HH:MM");
const code = z.string().trim().min(1).max(40);
const day = calendarDate;

const labels = {
  labelFr: z.string().trim().min(2).max(100),
  labelAr: z.string().trim().min(2).max(100),
  active: z.boolean().default(true),
  validatedBy: z.string().trim().min(2).max(100).nullable().default(null),
  validatedOn: pastDate.nullable().default(null),
};
const together = (v: { validatedBy: string | null; validatedOn: string | null }) =>
  (v.validatedBy === null) === (v.validatedOn === null);
const TOGETHER = "Le nom et la date de la validation vont ensemble.";
const DietSchema = z
  .object({ kind: z.enum(["diet", "texture"]), ...labels })
  .refine(together, TOGETHER);
const AllergenSchema = z.object(labels).refine(together, TOGETHER);
const ServiceSchema = z
  .object({
    ...labels,
    position: z.number().int().min(1).max(20),
    orderBefore: time.nullable().default(null),
    orderDayBefore: z.boolean().default(false),
    servedAt: time.nullable().default(null),
  })
  .refine(together, TOGETHER)
  .refine((s) => s.orderBefore !== null || !s.orderDayBefore, "La veille, mais à quelle heure ?")
  .refine(
    (s) => !s.orderBefore || !s.servedAt || s.orderDayBefore || s.orderBefore <= s.servedAt,
    "L'heure limite vient avant le service.",
  );
const OptionsSchema = z.object({
  kitchenSeesName: z.boolean(),
  decidedBy: z.string().trim().min(2).max(100),
  decidedOn: pastDate,
});

const StayDiet = z.object({
  dietCode: code.nullable(),
  textureCode: code.nullable(),
  note: freeText(200).nullable(),
  lastId: z.number().int().positive().nullable(),
});
const FastSchema = z.object({
  startsAt: instant.optional(),
  endsAt: instant.optional(),
  reason,
});
const AllergyChoice = z
  .object({ isFood: z.boolean(), kitchenLabel: z.string().trim().min(2).max(60).optional() })
  .refine((c) => c.isFood === (c.kitchenLabel !== undefined), "Écrivez ce que la cuisine lira.");
const choice = {
  decision: z.enum(["meal", "fasting", "none"]),
  reason: reason.optional(),
  confirmed: z.array(z.string().min(1).max(200)).max(20).default([]),
};
const explained = (c: { decision: string; reason?: string | undefined }) =>
  c.decision !== "none" || c.reason !== undefined;
const EXPLAIN = "Dites pourquoi ce patient n'a pas de repas.";
const WardOrderSchema = z.object({
  ward: z.string().trim().min(1).max(60),
  day,
  serviceCode: code,
  confirmLate: z.boolean().default(false),
  lines: z.array(z.object({ stayId: uuid, ...choice }).refine(explained, EXPLAIN)).max(300),
});
const StayOrderSchema = z
  .object({
    day,
    serviceCode: code,
    version: z.number().int().min(0),
    confirmLate: z.boolean().default(false),
    ...choice,
  })
  .refine(explained, EXPLAIN);
const OutcomesSchema = z.object({
  day,
  serviceCode: code,
  items: z
    .array(
      z
        .object({
          orderId: uuid,
          version: z.number().int().min(1),
          outcome: z.enum(["served", "refused", "not_served"]),
          reason: reason.optional(),
        })
        .refine((o) => o.outcome === "served" || o.reason !== undefined, "Écrivez le motif."),
    )
    .min(1)
    .max(300)
    .refine((l) => new Set(l.map((x) => x.orderId)).size === l.length, "Plateau noté deux fois."),
});
const Meal = z.object({ day, service: code });
const menuText = z.string().trim().max(500);

export async function registerMealRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const id = (request: { params: unknown }) => parseWith(z.object({ id: uuid }), request.params).id;
  const codeOf = (request: { params: unknown }) =>
    parseWith(z.object({ code }), request.params).code;
  const anyone = {
    preHandler: requireAnyPermission("meals:order", "meals:manage", "catalog:manage"),
  };
  const configure = { preHandler: requirePermission("catalog:manage") };
  const ward = { preHandler: requirePermission("meals:order") };
  const kitchen = { preHandler: requirePermission("meals:manage") };

  /* réglages (D-15) */
  app.get("/api/meals/settings", anyone, () => getSettings(db));
  app.put("/api/meals/options", configure, (request) =>
    saveOptions(db, contextOf(request), parseWith(OptionsSchema, request.body)),
  );
  app.put("/api/meals/diets/:code", configure, (request) =>
    saveDiet(db, contextOf(request), {
      code: codeOf(request),
      ...parseWith(DietSchema, request.body),
    }),
  );
  app.put("/api/meals/allergens/:code", configure, (request) =>
    saveAllergen(db, contextOf(request), {
      // Même règle que les allergies du dossier : la casse ne compte pas.
      code: codeOf(request).toLowerCase(),
      ...parseWith(AllergenSchema, request.body),
    }),
  );
  app.put("/api/meals/services/:code", configure, (request) =>
    saveMealService(db, contextOf(request), {
      code: codeOf(request),
      ...parseWith(ServiceSchema, request.body),
    }),
  );

  /* unité de soins */
  app.get("/api/meals/ward", ward, (request) => {
    const q = parseWith(Meal.extend({ ward: z.string().trim().min(1).max(60) }), request.query);
    return wardMeals(db, q.ward, q.day, q.service);
  });
  app.post("/api/meals/ward-orders", ward, async (request, reply) =>
    reply
      .status(201)
      .send(await orderWard(db, contextOf(request), parseWith(WardOrderSchema, request.body))),
  );
  app.post("/api/meals/outcomes", ward, (request) =>
    recordOutcomes(db, contextOf(request), parseWith(OutcomesSchema, request.body)),
  );
  app.post("/api/meals/orders/:id/outcome/void", ward, (request) =>
    voidOutcome(
      db,
      contextOf(request),
      id(request),
      parseWith(z.object({ reason }), request.body).reason,
    ),
  );
  app.post("/api/meals/fasts/:id/lift", ward, (request) =>
    liftFast(db, contextOf(request), id(request)),
  );
  app.get("/api/stays/:id/meals", ward, (request) =>
    stayMeals(db, contextOf(request), id(request)),
  );
  app.put("/api/stays/:id/meals", ward, (request) =>
    orderStay(db, contextOf(request), id(request), parseWith(StayOrderSchema, request.body)),
  );
  app.post("/api/stays/:id/diet", ward, async (request, reply) =>
    reply
      .status(201)
      .send(await setDiet(db, contextOf(request), id(request), parseWith(StayDiet, request.body))),
  );
  app.post("/api/stays/:id/fasts", ward, async (request, reply) =>
    reply
      .status(201)
      .send(
        await startFast(db, contextOf(request), id(request), parseWith(FastSchema, request.body)),
      ),
  );
  app.put("/api/stays/:id/meal-allergies/:allergyId", ward, (request) => {
    const p = parseWith(z.object({ id: uuid, allergyId: uuid }), request.params);
    return sortAllergy(
      db,
      contextOf(request),
      p.id,
      p.allergyId,
      parseWith(AllergyChoice, request.body),
    );
  });

  /* cuisine */
  app.get("/api/meals/kitchen", kitchen, (request) => {
    const q = parseWith(Meal, request.query);
    return kitchenSheet(db, q.day, q.service);
  });
  app.post("/api/meals/kitchen/prepare", kitchen, (request) =>
    prepare(
      db,
      contextOf(request),
      parseWith(
        z.object({ day, serviceCode: code, fingerprint: z.string().length(32) }),
        request.body,
      ),
    ),
  );
  app.get("/api/meals/kitchen/print", kitchen, async (request) => {
    const q = parseWith(
      Meal.extend({ kind: z.enum(["sheet", "labels", "changes"]) }),
      request.query,
    );
    return {
      html: await printMeal(db, contextOf(request), {
        day: q.day,
        serviceCode: q.service,
        kind: q.kind,
      }),
    };
  });
  app.put("/api/meals/menus", kitchen, (request) =>
    saveMenu(
      db,
      contextOf(request),
      parseWith(
        z
          .object({
            day,
            serviceCode: code,
            dietCode: code.nullable(),
            textFr: menuText,
            textAr: menuText,
          })
          .refine((m) => (m.textFr === "") === (m.textAr === ""), "Écrivez les deux langues."),
        request.body,
      ),
    ),
  );
}
