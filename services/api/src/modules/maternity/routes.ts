import type { FastifyInstance } from "fastify";
import type { Db } from "../../db.ts";
import { VoidSchema } from "../../common/schemas.ts";
import { contextOf, parseWith, requirePermission } from "../../http.ts";
import {
  AmendmentSchema,
  DeliverySchema,
  DetailsSchema,
  EndSchema,
  LabourSchema,
  NewbornSchema,
  PostnatalSchema,
  RecordKind,
  UpdateSchema,
  VisitSchema,
} from "./schemas.ts";
import * as service from "./service.ts";

export async function registerMaternityRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const id = (request: { params: unknown }) => (request.params as { id: string }).id;
  const read = { preHandler: requirePermission("maternity:read") };
  const write = { preHandler: requirePermission("maternity:write") };

  app.get("/api/maternity/worklist", read, async () => service.worklist(db));
  app.get("/api/patients/:id/pregnancies", read, async (request) =>
    service.patientPregnancies(db, contextOf(request), id(request)),
  );
  app.post("/api/patients/:id/pregnancies", write, async (request, reply) =>
    reply
      .status(201)
      .send(
        await service.openPregnancy(
          db,
          contextOf(request),
          id(request),
          parseWith(DetailsSchema, request.body),
        ),
      ),
  );
  app.put("/api/pregnancies/:id", write, async (request) => {
    const { expectedVersion, details } = parseWith(UpdateSchema, request.body);
    return service.updateDetails(db, contextOf(request), id(request), expectedVersion, details);
  });
  app.post("/api/pregnancies/:id/end", write, async (request) => {
    await service.endPregnancy(
      db,
      contextOf(request),
      id(request),
      parseWith(EndSchema, request.body),
    );
    return { status: "ended" };
  });
  app.post("/api/pregnancies/:id/visits", write, async (request, reply) =>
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
  app.post("/api/pregnancies/:id/labour", write, async (request, reply) =>
    reply
      .status(201)
      .send(
        await service.addLabour(
          db,
          contextOf(request),
          id(request),
          parseWith(LabourSchema, request.body),
        ),
      ),
  );
  app.post("/api/pregnancies/:id/postnatal", write, async (request, reply) =>
    reply
      .status(201)
      .send(
        await service.addPostnatal(
          db,
          contextOf(request),
          id(request),
          parseWith(PostnatalSchema, request.body),
        ),
      ),
  );
  app.post("/api/maternity/:kind/:id/void", write, async (request) => {
    const kind = parseWith(RecordKind, (request.params as { kind: string }).kind);
    const { reason } = parseWith(VoidSchema, request.body);
    await service.voidRecord(db, contextOf(request), kind, id(request), reason);
    return { status: "voided" };
  });
  app.post("/api/pregnancies/:id/delivery", write, async (request, reply) =>
    reply
      .status(201)
      .send(
        await service.recordDelivery(
          db,
          contextOf(request),
          id(request),
          parseWith(DeliverySchema, request.body),
        ),
      ),
  );
  app.post("/api/deliveries/:id/newborns", write, async (request, reply) =>
    reply
      .status(201)
      .send(
        await service.addNewborn(
          db,
          contextOf(request),
          id(request),
          parseWith(NewbornSchema, request.body),
        ),
      ),
  );
  app.post("/api/deliveries/:id/amendments", write, async (request, reply) =>
    reply
      .status(201)
      .send(
        await service.amendDelivery(
          db,
          contextOf(request),
          id(request),
          parseWith(AmendmentSchema, request.body).note,
        ),
      ),
  );
}
