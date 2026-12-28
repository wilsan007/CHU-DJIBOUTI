import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requirePermission } from "../../http.ts";
import {
  closeSession,
  listPrograms,
  planSession,
  prescribeProgram,
  stopProgram,
} from "./service.ts";

const instant = z.iso.datetime({ offset: true });
const text = z.string().trim().min(3).max(2000);

export async function registerRehabRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const id = (request: { params: unknown }) =>
    parseWith(z.object({ id: z.string().uuid() }), request.params).id;
  const prescriber = { preHandler: requirePermission("inpatient:prescribe") };
  // Les séances sont planifiées et suivies par le personnel infirmier, qui sert le service de rééducation (règle des tickets).
  const therapist = { preHandler: requirePermission("stay:admit") };

  app.get(
    "/api/stays/:id/rehab",
    { preHandler: requirePermission("stay:read") },
    async (request) => ({ programs: await listPrograms(db, contextOf(request), id(request)) }),
  );
  app.post("/api/stays/:id/rehab", prescriber, async (request, reply) =>
    reply.status(201).send(
      await prescribeProgram(
        db,
        contextOf(request),
        id(request),
        parseWith(
          z.object({
            actCode: z.string().trim().min(1).max(40),
            sessions: z.number().int().min(1).max(50),
            goals: text,
          }),
          request.body,
        ),
      ),
    ),
  );
  app.post("/api/rehab/programs/:id/stop", prescriber, async (request) =>
    stopProgram(
      db,
      contextOf(request),
      id(request),
      parseWith(z.object({ reason: text }), request.body).reason,
    ),
  );
  app.post("/api/rehab/programs/:id/sessions", therapist, async (request, reply) =>
    reply.status(201).send(
      await planSession(
        db,
        contextOf(request),
        id(request),
        parseWith(
          z.object({
            therapistId: z.string().min(1).max(100),
            startsAt: instant,
            endsAt: instant,
          }),
          request.body,
        ),
      ),
    ),
  );
  app.post("/api/rehab/sessions/:id/close", therapist, async (request) =>
    closeSession(
      db,
      contextOf(request),
      id(request),
      parseWith(
        z.object({ outcome: z.enum(["done", "missed", "cancelled"]), note: text }),
        request.body,
      ),
    ),
  );
}
