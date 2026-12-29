import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requirePermission } from "../../http.ts";
import { abandon, enter, link } from "./entries.ts";
import {
  BlankPrint,
  Close,
  Entry,
  Link,
  Outage,
  Period,
  Reason,
  SheetNumber,
  WardPrint,
} from "./schemas.ts";
import {
  changeTimes,
  closeOutage,
  declareOutage,
  getOutage,
  getSheet,
  lastPrints,
  listOutages,
  printBlanks,
  printWard,
  reopenOutage,
  stayMarks,
} from "./service.ts";

const uuid = z.string().uuid();

export async function registerDowntimeRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const D = "/api/downtime";
  const id = (request: { params: unknown }) => parseWith(z.object({ id: uuid }), request.params).id;
  const use = { preHandler: requirePermission("downtime:use") };
  const manage = { preHandler: requirePermission("downtime:manage") };
  const ward = { preHandler: requirePermission("stay:read") };

  /* préparer */
  // POST et non GET : chaque impression prend de nouveaux numéros de fiche et laisse une trace par patient.
  app.post(`${D}/ward-prints`, ward, async (request, reply) => {
    const { ward } = parseWith(WardPrint, request.body);
    return reply.status(201).send(await printWard(db, contextOf(request), ward));
  });
  app.get(`${D}/ward-prints`, ward, async () => ({ prints: await lastPrints(db) }));
  app.post(`${D}/blank-prints`, use, async (request, reply) => {
    const { form, count } = parseWith(BlankPrint, request.body);
    return reply.status(201).send(await printBlanks(db, contextOf(request), form, count));
  });

  /* pannes */
  app.get(`${D}/outages`, use, async () => ({ outages: await listOutages(db) }));
  app.post(`${D}/outages`, use, async (request, reply) =>
    reply
      .status(201)
      .send(await declareOutage(db, contextOf(request), parseWith(Outage, request.body))),
  );
  app.get(`${D}/outages/:id`, use, async (request) =>
    getOutage(db, contextOf(request), id(request)),
  );
  app.post(`${D}/outages/:id/times`, manage, async (request) =>
    changeTimes(db, contextOf(request), id(request), parseWith(Period, request.body)),
  );
  app.post(`${D}/outages/:id/close`, manage, async (request) =>
    closeOutage(db, contextOf(request), id(request), parseWith(Close, request.body ?? {}).note),
  );
  app.post(`${D}/outages/:id/reopen`, manage, async (request) =>
    reopenOutage(db, contextOf(request), id(request), parseWith(Reason, request.body).reason),
  );

  /* ressaisir */
  app.get(`${D}/sheets/:number`, use, async (request) =>
    getSheet(
      db,
      contextOf(request),
      parseWith(z.object({ number: SheetNumber }), request.params).number,
    ),
  );
  app.post(`${D}/entries`, use, async (request, reply) =>
    reply.status(201).send(await enter(db, contextOf(request), parseWith(Entry, request.body))),
  );
  app.post(`${D}/entries/:id/link`, use, async (request) =>
    link(db, contextOf(request), id(request), parseWith(Link, request.body)),
  );
  app.post(`${D}/entries/:id/release`, use, async (request) =>
    abandon(db, contextOf(request), id(request), parseWith(Reason, request.body).reason),
  );
  app.get(`${D}/marks`, ward, async (request) => ({
    marks: await stayMarks(db, parseWith(z.object({ stayId: uuid }), request.query).stayId),
  }));
}
