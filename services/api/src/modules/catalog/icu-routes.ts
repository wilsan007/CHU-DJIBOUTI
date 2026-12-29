import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { pastDate } from "../../common/schemas.ts";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requirePermission } from "../../http.ts";
import {
  createIcuItem,
  ICU_SECTIONS,
  icuItems,
  icuSettings,
  saveIcuSettings,
  updateIcuItem,
} from "./icu.ts";

const label = z.string().trim().min(2).max(100);
/** Garde-fou de saisie, pas un seuil médical. */
const bound = z.number().min(-1_000_000).max(1_000_000).optional();
const Item = z.object({
  labelFr: label,
  labelAr: label,
  active: z.boolean().optional(),
  hardMin: bound,
  warnMin: bound,
  warnMax: bound,
  hardMax: bound,
  validatedBy: z.string().trim().min(2).max(100).optional(),
  validatedOn: pastDate.optional(),
});
const NewItem = Item.omit({ active: true }).extend({
  code: z
    .string()
    .trim()
    .regex(/^[A-Z0-9-]{2,30}$/, "lettres majuscules, chiffres et tirets"),
  section: z.enum(ICU_SECTIONS),
  valueType: z.enum(["number", "text"]).default("number"),
  unit: z.string().trim().min(1).max(20).optional(),
});
const Settings = z.object({
  version: z.number().int().min(1),
  dayStartHour: z.number().int().min(0).max(23),
  validatedBy: z.string().trim().min(2).max(100),
  validatedOn: pastDate,
});

export async function registerIcuCatalogRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const manage = { preHandler: requirePermission("catalog:manage") };
  app.get("/api/catalog/icu", { preHandler: requirePermission("catalog:read") }, async () => {
    const [settings, items] = await Promise.all([icuSettings(db), icuItems(db)]);
    return { settings, items };
  });
  app.post("/api/catalog/icu/items", manage, async (request, reply) =>
    reply
      .status(201)
      .send(await createIcuItem(db, contextOf(request), parseWith(NewItem, request.body))),
  );
  app.put("/api/catalog/icu/items/:code", manage, async (request) =>
    updateIcuItem(
      db,
      contextOf(request),
      (request.params as { code: string }).code,
      parseWith(Item, request.body),
    ),
  );
  app.put("/api/catalog/icu/settings", manage, async (request) =>
    saveIcuSettings(db, contextOf(request), parseWith(Settings, request.body)),
  );
}
