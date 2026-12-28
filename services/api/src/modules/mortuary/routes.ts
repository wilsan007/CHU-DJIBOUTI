import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requireAnyPermission, requirePermission } from "../../http.ts";
import * as service from "./service.ts";
import {
  AuthorizationSchema,
  CertificateSchema,
  CodeSchema,
  CorrectSchema,
  CustodySchema,
  DeclareSchema,
  LabelSchema,
  ListSchema,
  MoveSchema,
  ReleaseSchema,
  SummarySchema,
  VoidDeathSchema,
} from "./schemas.ts";

const idOf = (request: { params: unknown }): string =>
  parseWith(z.object({ id: z.string().uuid() }), request.params).id;
const codeOf = (request: { params: unknown }): string => parseWith(CodeSchema, request.params).code;

/** Décès et morgue (P5-01) : déclarer (médecin), garder et remettre (morgue), annuler une erreur (administration), compter (direction). */
export async function registerMortuaryRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const doctor = { preHandler: requirePermission("stay:discharge") };
  const morgue = { preHandler: requirePermission("mortuary:manage") };
  const read = { preHandler: requirePermission("death:read") };
  const rules = { preHandler: requirePermission("catalog:manage") };

  app.post("/api/deaths", doctor, async (request, reply) =>
    reply
      .status(201)
      .send(await service.declare(db, contextOf(request), parseWith(DeclareSchema, request.body))),
  );
  app.get("/api/deaths", read, async (request) =>
    service.listDeaths(db, contextOf(request), parseWith(ListSchema, request.query)),
  );
  app.get(
    "/api/deaths/summary",
    { preHandler: requireAnyPermission("mortuary:manage", "dashboard:read") },
    async (request) => {
      const { from, to } = parseWith(SummarySchema, request.query);
      return service.summary(db, from, to);
    },
  );
  app.get("/api/deaths/:id", read, async (request) =>
    service.getDeath(db, contextOf(request), idOf(request)),
  );
  app.put("/api/deaths/:id", doctor, async (request) => {
    const ctx = contextOf(request);
    const id = idOf(request);
    await service.correct(db, ctx, id, parseWith(CorrectSchema, request.body));
    return service.getDeath(db, ctx, id);
  });
  app.get(
    "/api/deaths/:id/certificate",
    { preHandler: requireAnyPermission("stay:discharge", "mortuary:manage") },
    async (request) => ({
      html: await service.certificate(db, contextOf(request), idOf(request)),
    }),
  );
  app.post(
    "/api/deaths/:id/void",
    { preHandler: requirePermission("death:void") },
    async (request) =>
      service.voidDeath(
        db,
        contextOf(request),
        idOf(request),
        parseWith(VoidDeathSchema, request.body),
      ),
  );

  // Morgue
  app.post("/api/deaths/:id/authorization", morgue, async (request) => {
    const ctx = contextOf(request);
    const id = idOf(request);
    await service.authorize(db, ctx, id, parseWith(AuthorizationSchema, request.body));
    return service.getDeath(db, ctx, id);
  });
  app.post("/api/deaths/:id/custody", morgue, async (request, reply) => {
    const ctx = contextOf(request);
    const id = idOf(request);
    await service.receive(db, ctx, id, parseWith(CustodySchema, request.body));
    return reply.status(201).send(await service.getDeath(db, ctx, id));
  });
  app.post("/api/deaths/:id/move", morgue, async (request) => {
    const ctx = contextOf(request);
    const id = idOf(request);
    await service.move(db, ctx, id, parseWith(MoveSchema, request.body));
    return service.getDeath(db, ctx, id);
  });
  app.post("/api/deaths/:id/release", morgue, async (request) => {
    const ctx = contextOf(request);
    const id = idOf(request);
    await service.release(db, ctx, id, parseWith(ReleaseSchema, request.body));
    return service.getDeath(db, ctx, id);
  });

  // Réglages : les places par la morgue ; ce qui est exigé et imprimé par l'administration.
  app.get("/api/mortuary/settings", read, async () => service.settings(db));
  app.put(
    "/api/mortuary/places/:code",
    { preHandler: requireAnyPermission("mortuary:manage", "catalog:manage") },
    async (request, reply) => {
      await service.savePlace(
        db,
        contextOf(request),
        codeOf(request),
        parseWith(LabelSchema, request.body),
      );
      return reply.status(204).send();
    },
  );
  app.put("/api/mortuary/checks/:code", rules, async (request, reply) => {
    await service.saveCheck(
      db,
      contextOf(request),
      codeOf(request),
      parseWith(LabelSchema, request.body),
    );
    return reply.status(204).send();
  });
  app.put("/api/mortuary/certificate", rules, async (request, reply) => {
    await service.saveCertificate(
      db,
      contextOf(request),
      parseWith(CertificateSchema, request.body),
    );
    return reply.status(204).send();
  });
}
