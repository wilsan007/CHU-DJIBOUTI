import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requireAnyPermission, requirePermission } from "../../http.ts";
import { operationBriefs } from "../theatre/service.ts";
import {
  createTray,
  finishCycle,
  getCycle,
  listCycles,
  listTrays,
  operationsOfCycle,
  recallCycle,
  setTray,
  startCycle,
} from "./service.ts";

const code = z.string().trim().min(1).max(40);
const label = z.string().trim().min(2).max(150);
const reason = z.string().trim().min(3).max(500);

export async function registerSterilizationRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const read = { preHandler: requireAnyPermission("sterilization:manage", "theatre:read") };
  const manage = { preHandler: requirePermission("sterilization:manage") };
  const id = (request: { params: unknown }) =>
    parseWith(z.object({ id: z.string().uuid() }), request.params).id;

  app.get("/api/sterilization/trays", read, async () => ({ trays: await listTrays(db) }));
  app.post("/api/sterilization/trays", manage, async (request, reply) =>
    reply
      .status(201)
      .send(
        await createTray(
          db,
          contextOf(request),
          parseWith(z.object({ code, labelFr: label, labelAr: label }), request.body),
        ),
      ),
  );
  app.post("/api/sterilization/trays/:code/status", manage, async (request) => {
    const body = parseWith(
      z.object({ status: z.enum(["dirty", "retired"]), reason }),
      request.body,
    );
    return setTray(
      db,
      contextOf(request),
      (request.params as { code: string }).code,
      body.status,
      body.reason,
    );
  });

  app.get("/api/sterilization/cycles", read, async () => ({ cycles: await listCycles(db) }));
  // Traçabilité : quels patients ont été opérés avec les plateaux de ce cycle.
  app.get("/api/sterilization/cycles/:id", read, async (request) => {
    const cycle = await getCycle(db, id(request));
    const uses = await operationsOfCycle(db, cycle.id);
    const briefs = await operationBriefs(
      db,
      contextOf(request),
      uses.map((u) => u.operationId),
    );
    return {
      ...cycle,
      uses: uses.map((u) => ({ tray: u.tray, operation: briefs.get(u.operationId) ?? null })),
    };
  });
  app.post("/api/sterilization/cycles", manage, async (request, reply) =>
    reply.status(201).send(
      await startCycle(
        db,
        contextOf(request),
        parseWith(
          z.object({
            machine: z.string().trim().min(1).max(80),
            program: z.string().trim().min(1).max(120),
            trays: z.array(code).min(1).max(100),
          }),
          request.body,
        ),
      ),
    ),
  );
  app.post("/api/sterilization/cycles/:id/finish", manage, async (request) =>
    finishCycle(
      db,
      contextOf(request),
      id(request),
      parseWith(
        z.object({
          physicalOk: z.boolean(),
          chemicalOk: z.boolean(),
          biological: z.enum(["ok", "failed", "not_done"]),
          sterileUntil: z.iso.date().optional(),
          note: reason.optional(),
        }),
        request.body,
      ),
    ),
  );
  app.post("/api/sterilization/cycles/:id/recall", manage, async (request) =>
    recallCycle(
      db,
      contextOf(request),
      id(request),
      parseWith(z.object({ note: reason }), request.body).note,
    ),
  );
}
