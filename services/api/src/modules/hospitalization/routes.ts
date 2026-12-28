import type { FastifyInstance } from "fastify";
import { can } from "../../auth/permissions.ts";
import { z } from "zod";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requireAnyPermission, requirePermission } from "../../http.ts";
import {
  BED_LEVELS,
  addCharge,
  admitToBed,
  createBed,
  createStay,
  exitStay,
  getStay,
  heldExits,
  listBeds,
  listStays,
  moveBed,
  orderDischarge,
  placeExtraOrder,
  updateBed,
} from "./service.ts";

const Items = z
  .array(
    z.object({
      actCode: z.string().trim().min(1).max(40),
      quantity: z.number().int().min(1).max(50),
    }),
  )
  .min(1)
  .max(20);
/** Urgence vitale : exécution avant paiement, justification écrite, régularisation avant la sortie. */
const Emergency = z.object({ justification: z.string().trim().min(10).max(500) }).optional();
const Create = z.object({
  patientId: z.string().uuid(),
  encounterId: z.string().uuid(),
  items: Items,
  note: z.string().trim().max(500).optional(),
  emergency: Emergency,
});
const Admit = z.object({ bedCode: z.string().min(1).max(30) });
const Move = z.object({
  bedCode: z.string().min(1).max(30),
  reason: z.string().trim().min(3).max(300),
});
const Extra = z.object({
  items: Items,
  note: z.string().trim().max(500).optional(),
  emergency: Emergency,
});
const Charge = z.object({
  actCode: z.string().trim().min(1).max(40),
  quantity: z.number().int().min(1).max(100),
  note: z.string().trim().max(300).optional(),
});
const Exit = z.object({ unpaidReason: z.string().trim().max(300).optional() });
const Bed = z.object({
  code: z.string().trim().min(1).max(30),
  ward: z.string().trim().min(1).max(60),
  label: z.string().trim().min(1).max(100),
  /** 0 = rez-de-chaussée, négatif = sous-sol ; nul = non précisé. */
  floor: z.number().int().min(-5).max(50).nullish(),
  room: z.string().trim().min(1).max(30).nullish(),
  level: z.enum(BED_LEVELS).optional(),
});

const BedPatch = Bed.omit({ code: true })
  .extend({ active: z.boolean() })
  .partial()
  .refine((b) => Object.values(b).some((v) => v !== undefined), "Rien à modifier.");

export async function registerHospitalizationRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const id = (request: { params: unknown }) => (request.params as { id: string }).id;
  app.get(
    "/api/beds",
    { preHandler: requireAnyPermission("stay:read", "admin:manage") },
    async (request) => {
      const beds = await listBeds(db);
      // L'administrateur gère les lits, pas les séjours : il voit qu'un lit est occupé, jamais par qui.
      const seesStays = can(contextOf(request).user.roles, "stay:read");
      return { beds: seesStays ? beds : beds.map((b) => ({ ...b, stay: null })) };
    },
  );
  app.post("/api/beds", { preHandler: requirePermission("admin:manage") }, async (request, reply) =>
    reply.status(201).send(await createBed(db, contextOf(request), parseWith(Bed, request.body))),
  );
  app.put("/api/beds/:code", { preHandler: requirePermission("admin:manage") }, async (request) =>
    updateBed(
      db,
      contextOf(request),
      (request.params as { code: string }).code,
      parseWith(BedPatch, request.body),
    ),
  );
  app.post("/api/stays", { preHandler: requirePermission("stay:manage") }, async (request, reply) =>
    reply
      .status(201)
      .send(await createStay(db, contextOf(request), parseWith(Create, request.body))),
  );
  app.get("/api/stays", { preHandler: requirePermission("stay:read") }, async (request) => ({
    stays: await listStays(db, (request.query as { status?: string }).status),
  }));
  app.get("/api/stays/held", { preHandler: requirePermission("stay:exit-unpaid") }, async () => ({
    stays: await heldExits(db),
  }));
  app.get("/api/stays/:id", { preHandler: requirePermission("stay:read") }, async (request) =>
    getStay(db, contextOf(request), id(request)),
  );
  app.post(
    "/api/stays/:id/admit",
    { preHandler: requirePermission("stay:admit") },
    async (request) =>
      admitToBed(db, contextOf(request), id(request), parseWith(Admit, request.body).bedCode),
  );
  app.post(
    "/api/stays/:id/move",
    { preHandler: requirePermission("stay:admit") },
    async (request) => moveBed(db, contextOf(request), id(request), parseWith(Move, request.body)),
  );
  app.post(
    "/api/stays/:id/orders",
    { preHandler: requirePermission("stay:manage") },
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await placeExtraOrder(
            db,
            contextOf(request),
            id(request),
            parseWith(Extra, request.body),
          ),
        ),
  );
  app.post(
    "/api/stays/:id/charges",
    { preHandler: requirePermission("stay:manage") },
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await addCharge(db, contextOf(request), id(request), parseWith(Charge, request.body)),
        ),
  );
  app.post(
    "/api/stays/:id/discharge",
    { preHandler: requirePermission("stay:discharge") },
    async (request) => orderDischarge(db, contextOf(request), id(request)),
  );
  app.post(
    "/api/stays/:id/exit",
    { preHandler: requireAnyPermission("stay:admit", "stay:discharge", "stay:exit-unpaid") },
    async (request) =>
      exitStay(
        db,
        contextOf(request),
        id(request),
        parseWith(Exit, request.body ?? {}).unpaidReason,
      ),
  );
}
