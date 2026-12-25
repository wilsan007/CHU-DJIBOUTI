import type { FastifyInstance } from "fastify";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requirePermission } from "../../http.ts";
import { RecordSchema } from "./schemas.ts";
import { addRecord, listRecords } from "./service.ts";

export async function registerNursingRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const id = (request: { params: unknown }) => (request.params as { id: string }).id;
  app.get(
    "/api/stays/:id/nursing-records",
    { preHandler: requirePermission("clinical:read") },
    async (request) => ({ records: await listRecords(db, contextOf(request), id(request)) }),
  );
  app.post(
    "/api/stays/:id/nursing-records",
    { preHandler: requirePermission("clinical:write") },
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await addRecord(
            db,
            contextOf(request),
            id(request),
            parseWith(RecordSchema, request.body),
          ),
        ),
  );
}
