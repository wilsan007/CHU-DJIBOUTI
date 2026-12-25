import type { FastifyInstance } from "fastify";
import type { Db } from "../../db.ts";
import { VoidSchema } from "../../common/schemas.ts";
import { DomainError } from "../../errors.ts";
import { contextOf, parseWith, requireAnyPermission, requirePermission } from "../../http.ts";
import { linkMother, nameNewborn } from "../identity/relations.ts";
import {
  ItemSchema,
  MotherSchema,
  NamingSchema,
  RecordKind,
  ResultsSchema,
  VisitSchema,
} from "./schemas.ts";
import * as service from "./service.ts";

export async function registerChildHealthRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const id = (request: { params: unknown }) => (request.params as { id: string }).id;
  const read = { preHandler: requirePermission("clinical:read") };
  const write = { preHandler: requirePermission("clinical:write") };
  const manage = { preHandler: requirePermission("catalog:manage") };

  app.get("/api/child-health/worklist", read, async () => service.worklist(db));
  app.get("/api/patients/:id/child-health", read, async (request) =>
    service.childRecord(db, contextOf(request), id(request)),
  );
  app.get("/api/patients/:id/child-health/print", read, async (request) =>
    service.printCard(db, contextOf(request), id(request)),
  );
  app.post("/api/patients/:id/child-health/visits", write, async (request, reply) =>
    reply
      .status(201)
      .send(
        await service.addVisit(
          db,
          contextOf(request),
          id(request),
          parseWith(VisitSchema, request.body),
        ),
      ),
  );
  app.post("/api/patients/:id/child-health/results", write, async (request, reply) =>
    reply
      .status(201)
      .send(
        await service.addResults(
          db,
          contextOf(request),
          id(request),
          parseWith(ResultsSchema, request.body),
        ),
      ),
  );
  app.post("/api/child-health/:kind/:id/void", write, async (request) => {
    const kind = parseWith(RecordKind, (request.params as { kind: string }).kind);
    const { reason } = parseWith(VoidSchema, request.body);
    await service.voidRecord(db, contextOf(request), kind, id(request), reason);
    return { status: "voided" };
  });

  // Identité de l'enfant : prénom d'un nouveau-né « Bébé de … », et mère d'un enfant né ailleurs.
  const identity = { preHandler: requirePermission("patient:create") };
  app.post("/api/patients/:id/newborn-name", identity, async (request) => {
    await nameNewborn(db, contextOf(request), id(request), parseWith(NamingSchema, request.body));
    return { status: "named" };
  });
  app.post("/api/patients/:id/mother", identity, async (request) => {
    const { motherId } = parseWith(MotherSchema, request.body);
    await linkMother(db, contextOf(request), id(request), motherId);
    return { status: "linked" };
  });

  app.get(
    "/api/child-health/items",
    { preHandler: requireAnyPermission("clinical:read", "catalog:manage") },
    async () => ({ items: await service.listItems(db) }),
  );
  app.put("/api/child-health/items/:code", manage, async (request) => {
    const code = (request.params as { code: string }).code;
    await service.saveItem(db, contextOf(request), code, parseWith(ItemSchema, request.body));
    return { status: "updated" };
  });
  app.get("/api/child-health/curves", manage, async () => service.listCurves(db));
  app.post("/api/child-health/curves/import", manage, async (request) => {
    if (typeof request.body !== "string" || !request.body.trim())
      throw new DomainError("validation_error", "Envoyez un fichier CSV (text/csv).", 400);
    return service.importCurves(db, contextOf(request), request.body);
  });
}
