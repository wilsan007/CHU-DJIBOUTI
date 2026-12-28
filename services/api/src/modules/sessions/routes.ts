import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { RequestContext } from "../../audit/audit.ts";
import { VoidSchema } from "../../common/schemas.ts";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requireAnyPermission, requirePermission } from "../../http.ts";
import * as programmes from "./programmes.ts";
import {
  DaySchema,
  FinishSchema,
  MeasureSchema,
  MoveSchema,
  NoteSchema,
  PeriodSchema,
  PlanSchema,
  ProgrammeListSchema,
  ProgrammeSchema,
  ProgrammeUpdateSchema,
  RequestSchema,
  SingleSchema,
  StartSchema,
  StationSchema,
  StationStatusSchema,
} from "./schemas.ts";
import * as service from "./service.ts";

const idOf = (request: { params: unknown }): string =>
  parseWith(z.object({ id: z.uuid() }), request.params).id;

/** Séances de dialyse et de chimiothérapie (P5-03). La direction ne lit que le résumé chiffré. */
export async function registerSessionRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const base = "/api/sessions";
  const read = { preHandler: requirePermission("session:read") };
  const plan = { preHandler: requirePermission("session:plan") };
  const prescribe = { preHandler: requirePermission("session:prescribe") };
  const run = { preHandler: requirePermission("session:run") };

  app.get(`${base}/board`, read, async (request) =>
    service.board(db, parseWith(DaySchema, request.query).date),
  );
  app.get(`${base}/register`, read, async (request, reply) => {
    const { from, to, format } = parseWith(PeriodSchema, request.query);
    if (format === "json") return service.register(db, from, to);
    void reply.header("content-type", "text/csv; charset=utf-8");
    return reply.send(await service.exportRegister(db, contextOf(request), from, to));
  });
  app.get(
    `${base}/summary`,
    { preHandler: requireAnyPermission("session:read", "dashboard:read") },
    async (request) => {
      const { from, to } = parseWith(PeriodSchema, request.query);
      return service.summary(db, from, to);
    },
  );
  app.get(`${base}/patients/:id`, read, async (request) =>
    programmes.patientSessions(db, contextOf(request), idOf(request)),
  );

  /** Écriture sur un élément : son identifiant, puis le corps contrôlé. */
  const on =
    <T>(
      schema: z.ZodType<T>,
      handle: (ctx: RequestContext, id: string, input: T) => Promise<unknown>,
    ) =>
    async (request: FastifyRequest) =>
      handle(contextOf(request), idOf(request), parseWith(schema, request.body));

  app.post(`${base}/stations`, plan, async (request, reply) =>
    reply
      .status(201)
      .send(
        await service.createStation(db, contextOf(request), parseWith(StationSchema, request.body)),
      ),
  );
  app.put(
    `${base}/stations/:id`,
    plan,
    on(StationSchema, (ctx, id, input) => service.updateStation(db, ctx, id, input)),
  );
  app.post(
    `${base}/stations/:id/status`,
    plan,
    on(StationStatusSchema, (ctx, id, input) => service.changeStationStatus(db, ctx, id, input)),
  );

  app.get(`${base}/programmes`, read, async (request) => ({
    programmes: await programmes.listProgrammes(
      db,
      parseWith(ProgrammeListSchema, request.query).status,
    ),
  }));
  app.post(`${base}/programmes`, prescribe, async (request, reply) =>
    reply
      .status(201)
      .send(
        await programmes.createProgramme(
          db,
          contextOf(request),
          parseWith(ProgrammeSchema, request.body),
        ),
      ),
  );
  app.get(`${base}/programmes/:id`, read, async (request) =>
    programmes.getProgramme(db, contextOf(request), idOf(request)),
  );
  app.put(
    `${base}/programmes/:id`,
    prescribe,
    on(ProgrammeUpdateSchema, (ctx, id, input) => programmes.updateProgramme(db, ctx, id, input)),
  );
  app.post(
    `${base}/programmes/:id/end`,
    prescribe,
    on(VoidSchema, (ctx, id, input) => programmes.endProgramme(db, ctx, id, input.reason)),
  );
  app.post(
    `${base}/programmes/:id/plan`,
    plan,
    on(PlanSchema, (ctx, id, input) => programmes.planProgramme(db, ctx, id, input)),
  );
  app.post(
    `${base}/programmes/:id/clear`,
    plan,
    on(VoidSchema, (ctx, id, input) => programmes.clearProgramme(db, ctx, id, input.reason)),
  );
  app.post(
    `${base}/programmes/:id/request`,
    { preHandler: [requirePermission("session:plan"), requirePermission("order:place")] },
    on(RequestSchema, (ctx, id, input) => programmes.requestSessions(db, ctx, id, input.quantity)),
  );
  app.post(`${base}/programmes/:id/sessions`, plan, async (request, reply) =>
    reply
      .status(201)
      .send(
        await service.addSession(
          db,
          contextOf(request),
          idOf(request),
          parseWith(SingleSchema, request.body),
        ),
      ),
  );

  app.get(`${base}/:id`, read, async (request) =>
    service.getSession(db, contextOf(request), idOf(request)),
  );
  app.post(
    `${base}/:id/move`,
    plan,
    on(MoveSchema, (ctx, id, input) => service.moveSession(db, ctx, id, input)),
  );
  app.post(
    `${base}/:id/cancel`,
    plan,
    on(VoidSchema, (ctx, id, input) => service.cancelSession(db, ctx, id, input.reason)),
  );
  app.post(
    `${base}/:id/absent`,
    plan,
    on(VoidSchema, (ctx, id, input) => service.markAbsent(db, ctx, id, input.reason)),
  );
  app.post(
    `${base}/:id/reinstate`,
    plan,
    on(z.object({}), (ctx, id) => service.reinstate(db, ctx, id)),
  );
  app.post(
    `${base}/:id/notes`,
    plan,
    on(NoteSchema, (ctx, id, input) => service.addNote(db, ctx, id, input.note)),
  );
  app.post(
    `${base}/:id/start`,
    run,
    on(StartSchema, (ctx, id, input) => service.startSession(db, ctx, id, input)),
  );
  app.post(
    `${base}/:id/undo-start`,
    run,
    on(VoidSchema, (ctx, id, input) => service.undoStart(db, ctx, id, input.reason)),
  );
  app.post(
    `${base}/:id/measures`,
    run,
    on(MeasureSchema, (ctx, id, input) => service.addMeasure(db, ctx, id, input)),
  );
  app.post(
    `${base}/:id/finish`,
    run,
    on(FinishSchema, (ctx, id, input) => service.finishSession(db, ctx, id, input)),
  );
}
