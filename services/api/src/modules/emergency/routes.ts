import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { calendarDate, VoidSchema } from "../../common/schemas.ts";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requireAnyPermission, requirePermission } from "../../http.ts";
import { expectedArrivals } from "../ambulance/interface.ts";
import {
  AmbulanceRequestSchema,
  ArrivalSchema,
  BoxMoveSchema,
  BoxSchema,
  CodeSchema,
  DecisionSchema,
  LevelSchema,
  MissionLinkSchema,
  ObservationSchema,
  TriageSchema,
} from "./schemas.ts";
import * as service from "./service.ts";
import { listBoxes, listLevels, saveBox, saveLevel } from "./settings.ts";

export async function registerEmergencyRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const id = (request: { params: unknown }) =>
    parseWith(z.object({ id: z.string().uuid() }), request.params).id;
  const code = (request: { params: unknown }) =>
    parseWith(z.object({ code: CodeSchema }), request.params).code;
  const read = { preHandler: requirePermission("emergency:read") };
  const write = { preHandler: requirePermission("emergency:write") };
  const decide = { preHandler: requirePermission("emergency:decide") };
  const manage = { preHandler: requirePermission("catalog:manage") };

  app.get("/api/emergency/board", read, async () => service.board(db));
  app.get("/api/emergency/register", read, async (request) => ({
    visits: await service.register(
      db,
      parseWith(z.object({ date: calendarDate }), request.query).date,
    ),
  }));
  app.post("/api/emergency/arrivals", write, async (request, reply) =>
    reply
      .status(201)
      .send(
        await service.registerArrival(
          db,
          contextOf(request),
          parseWith(ArrivalSchema, request.body),
        ),
      ),
  );
  app.get("/api/emergency/expected", read, async () => ({ missions: await expectedArrivals(db) }));
  app.post("/api/emergency/visits/:id/ambulance", write, async (request) => {
    const { missionId } = parseWith(MissionLinkSchema, request.body);
    await service.linkAmbulance(db, contextOf(request), id(request), missionId);
    return { missionId };
  });
  app.post("/api/emergency/visits/:id/transfer-ambulance", write, async (request, reply) =>
    reply
      .status(201)
      .send(
        await service.requestAmbulance(
          db,
          contextOf(request),
          id(request),
          parseWith(AmbulanceRequestSchema, request.body),
        ),
      ),
  );
  app.get("/api/emergency/visits/:id", read, async (request) =>
    service.visitDetail(db, contextOf(request), id(request)),
  );
  app.post("/api/emergency/visits/:id/triages", write, async (request, reply) =>
    reply.status(201).send({
      id: await service.addTriage(
        db,
        contextOf(request),
        id(request),
        parseWith(TriageSchema, request.body),
      ),
    }),
  );
  app.put("/api/emergency/visits/:id/box", write, async (request) => {
    const { boxCode } = parseWith(BoxMoveSchema, request.body);
    await service.moveToBox(db, contextOf(request), id(request), boxCode);
    return { boxCode };
  });
  app.post("/api/emergency/visits/:id/observations", write, async (request, reply) =>
    reply.status(201).send({
      id: await service.addObservation(
        db,
        contextOf(request),
        id(request),
        parseWith(ObservationSchema, request.body),
      ),
    }),
  );
  app.post("/api/emergency/observations/:id/void", write, async (request) => {
    const { reason } = parseWith(VoidSchema, request.body);
    await service.voidObservation(db, contextOf(request), id(request), reason);
    return { status: "voided" };
  });
  // « Parti sans attendre » peut être noté par l'infirmier ; toute autre décision est celle d'un médecin (vérifié au service).
  app.post("/api/emergency/visits/:id/decisions", write, async (request, reply) =>
    reply
      .status(201)
      .send(
        await service.decide(
          db,
          contextOf(request),
          id(request),
          parseWith(DecisionSchema, request.body),
        ),
      ),
  );
  app.post("/api/emergency/decisions/:id/void", decide, async (request) => {
    const { reason } = parseWith(VoidSchema, request.body);
    return service.voidDecision(db, contextOf(request), id(request), reason);
  });

  app.get(
    "/api/emergency/settings",
    { preHandler: requireAnyPermission("emergency:read", "catalog:manage") },
    async () => ({ levels: await listLevels(db), boxes: await listBoxes(db) }),
  );
  app.put("/api/emergency/levels/:code", manage, async (request) => {
    await saveLevel(db, contextOf(request), code(request), parseWith(LevelSchema, request.body));
    return { ok: true };
  });
  app.put("/api/emergency/boxes/:code", manage, async (request) => {
    await saveBox(db, contextOf(request), code(request), parseWith(BoxSchema, request.body));
    return { ok: true };
  });
}
