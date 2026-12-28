import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { calendarDate } from "../../common/schemas.ts";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requirePermission } from "../../http.ts";
import { giveHandover, listHandovers, receiveHandover } from "./handovers.ts";
import {
  addFluids,
  addSettings,
  correctDevice,
  correctFluid,
  correctSetting,
  icuSheet,
  placeDevice,
  removeDevice,
  voidDevice,
} from "./icu.ts";

const uuid = z.string().uuid();
const instant = z.iso.datetime({ offset: true });
const reason = z.string().trim().min(3).max(300);
const code = z.string().trim().min(1).max(30);
/** Garde-fou contre une faute de frappe, pas un seuil médical. Zéro est une vraie mesure : « rien n'est sorti ». */
const volume = z.number().int().min(0).max(20_000);
const value = z.union([
  z.number().min(-1_000_000).max(1_000_000),
  z.string().trim().min(1).max(100),
]);
const site = z.string().trim().min(1).max(100);
const seq = z.number().int().min(1);
const text = z.string().trim().min(1).max(4000);

const Fluids = z.object({
  entries: z
    .array(z.object({ code, volumeMl: volume }))
    .min(1)
    .max(40),
  observedAt: instant.optional(),
});
/** Une correction change quelque chose, ou annule la ligne ; jamais les deux. */
const oneChange = (keys: readonly string[]) => (c: Record<string, unknown>) =>
  keys.some((k) => c[k] !== undefined) !== (c.cancel === true);
const FluidFix = z
  .object({
    reason,
    cancel: z.boolean().optional(),
    code: code.optional(),
    volumeMl: volume.optional(),
    observedAt: instant.optional(),
  })
  .refine(oneChange(["code", "volumeMl", "observedAt"]), "une valeur corrigée, ou une annulation");
const Settings = z.object({
  values: z.array(z.object({ code, value })).min(1).max(60),
  observedAt: instant.optional(),
  confirm: z.boolean().default(false),
});
const SettingFix = z
  .object({
    reason,
    cancel: z.boolean().optional(),
    value: value.optional(),
    observedAt: instant.optional(),
    confirm: z.boolean().default(false),
  })
  .refine(oneChange(["value", "observedAt"]), "une valeur corrigée, ou une annulation");
const Place = z.object({ code, site: site.optional(), placedAt: instant.optional() });
const Remove = z.object({ seq, removedAt: instant.optional(), reason: reason.optional() });
const DeviceFix = z
  .object({
    seq,
    reason,
    code: code.optional(),
    site: site.nullable().optional(),
    placedAt: instant.optional(),
    removedAt: instant.nullable().optional(),
  })
  .refine(
    (d) => [d.code, d.site, d.placedAt, d.removedAt].some((v) => v !== undefined),
    "rien à corriger",
  );
const Give = z
  .object({
    situation: text,
    watch: text.optional(),
    todo: text.optional(),
    corrects: uuid.optional(),
    correctionReason: reason.optional(),
  })
  .refine((h) => (h.corrects === undefined) === (h.correctionReason === undefined), {
    message: "motif obligatoire pour une correction",
    path: ["correctionReason"],
  });

export async function registerIcuRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const id = (request: { params: unknown }) => parseWith(z.object({ id: uuid }), request.params).id;
  const read = { preHandler: requirePermission("clinical:read") };
  const write = { preHandler: requirePermission("clinical:write") };

  app.get("/api/stays/:id/icu", read, async (request) =>
    icuSheet(
      db,
      contextOf(request),
      id(request),
      parseWith(z.object({ date: calendarDate.optional() }), request.query).date,
    ),
  );

  app.post("/api/stays/:id/fluids", write, async (request, reply) =>
    reply.status(201).send({
      fluids: await addFluids(db, contextOf(request), id(request), parseWith(Fluids, request.body)),
    }),
  );
  app.post("/api/fluids/:id/correct", write, async (request, reply) =>
    reply
      .status(201)
      .send(
        await correctFluid(db, contextOf(request), id(request), parseWith(FluidFix, request.body)),
      ),
  );

  app.post("/api/stays/:id/device-settings", write, async (request, reply) =>
    reply.status(201).send({
      measures: await addSettings(
        db,
        contextOf(request),
        id(request),
        parseWith(Settings, request.body),
      ),
    }),
  );
  app.post("/api/device-settings/:id/correct", write, async (request, reply) =>
    reply
      .status(201)
      .send(
        await correctSetting(
          db,
          contextOf(request),
          id(request),
          parseWith(SettingFix, request.body),
        ),
      ),
  );

  app.post("/api/stays/:id/devices", write, async (request, reply) =>
    reply
      .status(201)
      .send(await placeDevice(db, contextOf(request), id(request), parseWith(Place, request.body))),
  );
  app.post("/api/devices/:id/remove", write, async (request) =>
    removeDevice(db, contextOf(request), id(request), parseWith(Remove, request.body)),
  );
  app.post("/api/devices/:id/correct", write, async (request) =>
    correctDevice(db, contextOf(request), id(request), parseWith(DeviceFix, request.body)),
  );
  app.post("/api/devices/:id/void", write, async (request) =>
    voidDevice(
      db,
      contextOf(request),
      id(request),
      parseWith(z.object({ seq, reason }), request.body),
    ),
  );

  app.get("/api/stays/:id/handovers", read, async (request) => ({
    handovers: await listHandovers(db, contextOf(request), id(request)),
  }));
  app.post("/api/stays/:id/handovers", write, async (request, reply) =>
    reply
      .status(201)
      .send(await giveHandover(db, contextOf(request), id(request), parseWith(Give, request.body))),
  );
  app.post("/api/handovers/:id/receive", write, async (request) =>
    receiveHandover(db, contextOf(request), id(request)),
  );
}
