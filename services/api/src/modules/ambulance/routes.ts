import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { VoidSchema } from "../../common/schemas.ts";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requireAnyPermission, requirePermission } from "../../http.ts";
import {
  DispatchSchema,
  MissionSchema,
  NoteSchema,
  PeriodSchema,
  ProgressSchema,
  ReassignSchema,
  VehicleSchema,
  VehicleStatusSchema,
} from "./schemas.ts";
import * as service from "./service.ts";

const idOf = (request: { params: unknown }): string =>
  parseWith(z.object({ id: z.string().uuid() }), request.params).id;

/** Ambulances (P5-07). La direction ne lit que le résumé chiffré. */
export async function registerAmbulanceRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const base = "/api/ambulance";
  const manage = { preHandler: requirePermission("ambulance:manage") };

  app.get(`${base}/board`, manage, async () => service.board(db));
  app.get(`${base}/crew`, manage, async () => ({ members: await service.crewCandidates(db) }));
  app.get(
    `${base}/summary`,
    { preHandler: requireAnyPermission("ambulance:manage", "dashboard:read") },
    async (request) => {
      const { from, to } = parseWith(PeriodSchema, request.query);
      return service.summary(db, from, to);
    },
  );

  app.post(`${base}/vehicles`, manage, async (request, reply) =>
    reply
      .status(201)
      .send(
        await service.createVehicle(db, contextOf(request), parseWith(VehicleSchema, request.body)),
      ),
  );
  app.get(`${base}/vehicles/:id`, manage, async (request) => service.getVehicle(db, idOf(request)));
  app.put(`${base}/vehicles/:id`, manage, async (request) =>
    service.updateVehicle(
      db,
      contextOf(request),
      idOf(request),
      parseWith(VehicleSchema, request.body),
    ),
  );
  app.post(`${base}/vehicles/:id/status`, manage, async (request) =>
    service.changeVehicleStatus(
      db,
      contextOf(request),
      idOf(request),
      parseWith(VehicleStatusSchema, request.body),
    ),
  );

  app.get(`${base}/missions`, manage, async (request, reply) => {
    const { from, to, format } = parseWith(PeriodSchema, request.query);
    if (format === "json") return service.register(db, from, to);
    void reply.header("content-type", "text/csv; charset=utf-8");
    return reply.send(await service.exportRegister(db, contextOf(request), from, to));
  });
  app.post(`${base}/missions`, manage, async (request, reply) =>
    reply
      .status(201)
      .send(
        await service.createMission(db, contextOf(request), parseWith(MissionSchema, request.body)),
      ),
  );
  app.get(`${base}/missions/:id`, manage, async (request) =>
    service.getMission(db, contextOf(request), idOf(request)),
  );
  app.put(`${base}/missions/:id`, manage, async (request) =>
    service.updateMission(
      db,
      contextOf(request),
      idOf(request),
      parseWith(MissionSchema, request.body),
    ),
  );
  app.post(`${base}/missions/:id/dispatch`, manage, async (request) =>
    service.dispatch(
      db,
      contextOf(request),
      idOf(request),
      parseWith(DispatchSchema, request.body),
    ),
  );
  app.post(`${base}/missions/:id/reassign`, manage, async (request) =>
    service.reassign(
      db,
      contextOf(request),
      idOf(request),
      parseWith(ReassignSchema, request.body),
    ),
  );
  app.post(`${base}/missions/:id/progress`, manage, async (request) =>
    service.progress(
      db,
      contextOf(request),
      idOf(request),
      parseWith(ProgressSchema, request.body),
    ),
  );
  app.post(`${base}/missions/:id/no-transport`, manage, async (request) =>
    service.noTransport(
      db,
      contextOf(request),
      idOf(request),
      parseWith(VoidSchema, request.body).reason,
    ),
  );
  app.post(`${base}/missions/:id/cancel`, manage, async (request) =>
    service.cancelMission(
      db,
      contextOf(request),
      idOf(request),
      parseWith(VoidSchema, request.body).reason,
    ),
  );
  app.post(`${base}/missions/:id/notes`, manage, async (request, reply) =>
    reply
      .status(201)
      .send(
        await service.addNote(
          db,
          contextOf(request),
          idOf(request),
          parseWith(NoteSchema, request.body).note,
        ),
      ),
  );
}
