import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requireAnyPermission, requirePermission } from "../../http.ts";
import {
  addMaterial,
  completeChecklist,
  finish,
  getOperation,
  listOperations,
  postpone,
  printReport,
  schedule,
  signReport,
  start,
  TEAM_ROLES,
  voidMaterial,
} from "./service.ts";
import {
  listChecklistItems,
  listRooms,
  PHASES,
  saveChecklistItem,
  saveRoom,
  validateChecklist,
} from "./settings.ts";

const uuid = z.string().uuid();
const instant = z.iso.datetime({ offset: true });
const reason = z.string().trim().min(3).max(500);
const code = z.string().trim().min(1).max(40);
const label = z.string().trim().min(2).max(200);
const kind = z.enum(["surgery", "anaesthesia"]);

const Schedule = z.object({
  roomCode: code,
  startsAt: instant,
  endsAt: instant,
  team: z
    .array(z.object({ userId: z.string().min(1).max(100), role: z.enum(TEAM_ROLES) }))
    .min(1)
    .max(15),
  trays: z.array(code).max(30).default([]),
  noTrayReason: reason.optional(),
  overrideReason: z.string().trim().min(10).max(500).optional(),
});

export async function registerTheatreRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const read = { preHandler: requirePermission("theatre:read") };
  const manage = { preHandler: requirePermission("theatre:manage") };
  const configure = { preHandler: requirePermission("theatre:configure") };
  const settings = { preHandler: requireAnyPermission("theatre:read", "theatre:configure") };
  const id = (request: { params: unknown }) => parseWith(z.object({ id: uuid }), request.params).id;

  app.get("/api/theatre/operations", read, async (request) => {
    const q = parseWith(
      z.union([z.object({ patientId: uuid }), z.object({ date: z.iso.date() })]),
      request.query,
    );
    return { operations: await listOperations(db, contextOf(request), q) };
  });
  app.get("/api/theatre/operations/:id", read, async (request) =>
    getOperation(db, contextOf(request), id(request)),
  );
  app.post("/api/theatre/operations/:id/schedule", manage, async (request) =>
    schedule(db, contextOf(request), id(request), parseWith(Schedule, request.body)),
  );
  app.post("/api/theatre/operations/:id/postpone", manage, async (request) =>
    postpone(
      db,
      contextOf(request),
      id(request),
      parseWith(z.object({ reason }), request.body).reason,
    ),
  );
  app.post("/api/theatre/operations/:id/checklist", manage, async (request) => {
    const body = parseWith(
      z.object({ phase: z.enum(PHASES), codes: z.array(code).max(100) }),
      request.body,
    );
    return completeChecklist(db, contextOf(request), id(request), body.phase, body.codes);
  });
  app.post("/api/theatre/operations/:id/start", manage, async (request) =>
    start(
      db,
      contextOf(request),
      id(request),
      parseWith(
        z.object({ overrideReason: z.string().trim().min(10).max(500).optional() }),
        request.body ?? {},
      ).overrideReason,
    ),
  );
  app.post("/api/theatre/operations/:id/finish", manage, async (request) => {
    // La relecture du matériel est un geste explicite : sans elle, le stock serait faux en silence.
    parseWith(z.object({ materialsConfirmed: z.literal(true) }), request.body);
    return finish(db, contextOf(request), id(request));
  });
  app.post("/api/theatre/operations/:id/materials", manage, async (request, reply) =>
    reply.status(201).send(
      await addMaterial(
        db,
        contextOf(request),
        id(request),
        parseWith(
          z.object({
            itemCode: code,
            quantity: z.number().int().min(1).max(1000),
            usage: z.enum(["anaesthesia", "surgery"]),
          }),
          request.body,
        ),
      ),
    ),
  );
  app.post("/api/theatre/operations/:id/materials/:materialId/void", manage, async (request) =>
    voidMaterial(
      db,
      contextOf(request),
      id(request),
      parseWith(z.object({ materialId: uuid }), request.params).materialId,
      parseWith(z.object({ reason }), request.body).reason,
    ),
  );
  app.post("/api/theatre/operations/:id/reports", manage, async (request) => {
    const body = parseWith(
      z.object({ kind, text: z.string().trim().min(10).max(20_000) }),
      request.body,
    );
    return signReport(db, contextOf(request), id(request), body.kind, body.text);
  });
  app.get("/api/theatre/operations/:id/reports/:kind/print", read, async (request) => ({
    html: await printReport(
      db,
      contextOf(request),
      id(request),
      parseWith(z.object({ kind }), request.params).kind,
    ),
  }));

  app.get("/api/theatre/rooms", settings, async () => ({ rooms: await listRooms(db) }));
  app.put("/api/theatre/rooms/:code", configure, async (request) =>
    saveRoom(db, contextOf(request), {
      ...parseWith(
        z.object({ labelFr: label, labelAr: label, active: z.boolean().default(true) }),
        request.body,
      ),
      ...parseWith(z.object({ code }), request.params),
    }),
  );
  app.get("/api/theatre/checklist-items", settings, async () => ({
    items: await listChecklistItems(db),
  }));
  app.put("/api/theatre/checklist-items/:code", configure, async (request) =>
    saveChecklistItem(db, contextOf(request), {
      ...parseWith(
        z.object({
          phase: z.enum(PHASES),
          position: z.number().int().min(1).max(100),
          labelFr: label,
          labelAr: label,
          active: z.boolean().default(true),
        }),
        request.body,
      ),
      ...parseWith(z.object({ code }), request.params),
    }),
  );
  app.post("/api/theatre/checklist-items/validate", configure, async (request) =>
    validateChecklist(
      db,
      contextOf(request),
      parseWith(z.object({ validatedBy: label, validatedOn: z.iso.date() }), request.body),
    ),
  );
}
