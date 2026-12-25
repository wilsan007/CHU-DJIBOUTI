import type { FastifyInstance } from "fastify";
import type { Db } from "../../db.ts";
import { VoidSchema } from "../../common/schemas.ts";
import { contextOf, parseWith, requireAnyPermission, requirePermission } from "../../http.ts";
import {
  DoseSchema,
  OutcomeSchema,
  ReactionSchema,
  ScheduleSchema,
  VaccineCode,
  VaccineSchema,
} from "./schemas.ts";
import * as service from "./service.ts";

export async function registerVaccinationRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const id = (request: { params: unknown }) => (request.params as { id: string }).id;
  const code = (request: { params: unknown }) =>
    parseWith(VaccineCode, (request.params as { code: string }).code);
  const read = { preHandler: requirePermission("clinical:read") };
  const write = { preHandler: requirePermission("clinical:write") };
  const manage = { preHandler: requirePermission("catalog:manage") };

  app.get(
    "/api/vaccination/vaccines",
    { preHandler: requireAnyPermission("clinical:read", "catalog:manage") },
    async () => service.listVaccines(db),
  );
  app.put("/api/vaccination/vaccines/:code", manage, async (request) =>
    service.saveVaccine(
      db,
      contextOf(request),
      code(request),
      parseWith(VaccineSchema, request.body),
    ),
  );
  app.put("/api/vaccination/vaccines/:code/schedule", manage, async (request) =>
    service.saveSchedule(
      db,
      contextOf(request),
      code(request),
      parseWith(ScheduleSchema, request.body),
    ),
  );
  app.get("/api/vaccination/vaccines/:code/lots", read, async (request) =>
    service.vaccineLots(db, code(request)),
  );
  app.get("/api/vaccination/reactions/open", read, async () => ({
    reactions: await service.openReactions(db),
  }));

  app.get("/api/patients/:id/vaccinations", read, async (request) =>
    service.patientVaccinations(db, contextOf(request), id(request)),
  );
  app.post("/api/patients/:id/vaccinations", write, async (request, reply) =>
    reply
      .status(201)
      .send(
        await service.recordDose(
          db,
          contextOf(request),
          id(request),
          parseWith(DoseSchema, request.body),
        ),
      ),
  );
  app.post("/api/vaccination/doses/:id/void", write, async (request) => {
    const { reason } = parseWith(VoidSchema, request.body);
    await service.voidDose(db, contextOf(request), id(request), reason);
    return { status: "voided" };
  });
  app.post("/api/vaccination/doses/:id/reactions", write, async (request, reply) =>
    reply
      .status(201)
      .send(
        await service.recordReaction(
          db,
          contextOf(request),
          id(request),
          parseWith(ReactionSchema, request.body),
        ),
      ),
  );
  app.put("/api/vaccination/reactions/:id", write, async (request) => {
    await service.updateReaction(
      db,
      contextOf(request),
      id(request),
      parseWith(OutcomeSchema, request.body),
    );
    return { status: "updated" };
  });
  app.post("/api/vaccination/reactions/:id/void", write, async (request) => {
    const { reason } = parseWith(VoidSchema, request.body);
    await service.voidReaction(db, contextOf(request), id(request), reason);
    return { status: "voided" };
  });
}
