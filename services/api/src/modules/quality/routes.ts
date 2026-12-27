import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { can } from "../../auth/permissions.ts";
import { VoidSchema } from "../../common/schemas.ts";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requireAnyPermission, requirePermission } from "../../http.ts";
import {
  addAction,
  addNote,
  cancelAction,
  close,
  exportIncidents,
  finishAction,
  follow,
  getIncident,
  incidentCounts,
  listIncidents,
  myActions,
  myIncidents,
  openActions,
  openDepartments,
  people,
  qualify,
  reopen,
  report,
  reportAnonymously,
  startAnalysis,
  updateAction,
} from "./incidents.ts";
import {
  correctInfection,
  currentIsolations,
  infectionCounts,
  listInfections,
  recordInfection,
  resolveInfection,
  setIsolation,
  stayInfections,
  voidInfection,
} from "./infections.ts";
import {
  ActionSchema,
  AnonymousSchema,
  CloseSchema,
  DoneSchema,
  FollowSchema,
  IncidentListSchema,
  IncidentSchema,
  InfectionListSchema,
  InfectionSchema,
  IsolationSchema,
  NewInfectionSchema,
  NoteSchema,
  PeriodSchema,
  QualifySchema,
  ResolveSchema,
} from "./schemas.ts";

const idOf = (request: { params: unknown }): string =>
  parseWith(z.object({ id: z.string().uuid() }), request.params).id;

/** Qualité et hygiène (P5-02) : déclarer (tout le monde), analyser (cellule qualité), infections (soignants), compter (direction). */
export async function registerQualityRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const base = "/api/quality";
  const declare = { preHandler: requirePermission("incident:report") };
  const manage = { preHandler: requirePermission("quality:manage") };
  const infection = { preHandler: requireAnyPermission("infection:write", "quality:manage") };
  /** Aucune ligne dans le journal du serveur (adresse du poste, heure), sauf en cas d'erreur. */
  const silent = { ...declare, logLevel: "error" as const };

  // Toute personne connectée
  app.get(`${base}/departments`, declare, async () => ({ departments: await openDepartments(db) }));
  app.post(`${base}/incidents`, declare, async (request, reply) =>
    reply
      .status(201)
      .send(await report(db, contextOf(request), parseWith(IncidentSchema, request.body))),
  );
  // Le contexte de la demande (qui est connecté) n'est volontairement pas transmis.
  app.post(
    `${base}/incidents/anonymous`,
    { ...silent, config: { anonymous: true } },
    async (request, reply) =>
      reply.status(201).send(await reportAnonymously(db, parseWith(AnonymousSchema, request.body))),
  );
  app.post(`${base}/follow`, { ...silent, config: { anonymous: true } }, async (request) =>
    follow(db, parseWith(FollowSchema, request.body).code),
  );
  app.get(`${base}/incidents/mine`, declare, async (request) => ({
    incidents: await myIncidents(db, contextOf(request)),
  }));
  app.get(`${base}/actions/mine`, declare, async (request) => ({
    actions: await myActions(db, contextOf(request)),
  }));
  app.post(`${base}/actions/:id/done`, declare, async (request) => {
    const ctx = contextOf(request);
    return finishAction(
      db,
      ctx,
      idOf(request),
      parseWith(DoneSchema, request.body).result,
      can(ctx.user.roles, "quality:manage"),
    );
  });

  // Cellule qualité
  app.get(`${base}/incidents`, manage, async (request, reply) => {
    const { format, ...filter } = parseWith(IncidentListSchema, request.query);
    if (format === "json") return listIncidents(db, filter);
    void reply.header("content-type", "text/csv; charset=utf-8");
    return reply.send(await exportIncidents(db, contextOf(request), filter));
  });
  app.get(`${base}/people`, manage, async () => ({ people: await people(db) }));
  app.get(`${base}/actions`, manage, async () => ({ actions: await openActions(db) }));
  app.get(`${base}/incidents/:id`, manage, async (request) =>
    getIncident(db, contextOf(request), idOf(request)),
  );
  app.post(`${base}/incidents/:id/start`, manage, async (request) =>
    startAnalysis(db, contextOf(request), idOf(request)),
  );
  app.post(`${base}/incidents/:id/qualify`, manage, async (request) =>
    qualify(db, contextOf(request), idOf(request), parseWith(QualifySchema, request.body)),
  );
  app.post(`${base}/incidents/:id/notes`, manage, async (request) =>
    addNote(db, contextOf(request), idOf(request), parseWith(NoteSchema, request.body).note),
  );
  app.post(`${base}/incidents/:id/close`, manage, async (request) =>
    close(db, contextOf(request), idOf(request), parseWith(CloseSchema, request.body)),
  );
  app.post(`${base}/incidents/:id/reopen`, manage, async (request) =>
    reopen(db, contextOf(request), idOf(request), parseWith(VoidSchema, request.body).reason),
  );
  app.post(`${base}/incidents/:id/actions`, manage, async (request, reply) =>
    reply
      .status(201)
      .send(
        await addAction(
          db,
          contextOf(request),
          idOf(request),
          parseWith(ActionSchema, request.body),
        ),
      ),
  );
  app.put(`${base}/actions/:id`, manage, async (request) =>
    updateAction(db, contextOf(request), idOf(request), parseWith(ActionSchema, request.body)),
  );
  app.post(`${base}/actions/:id/cancel`, manage, async (request) =>
    cancelAction(db, contextOf(request), idOf(request), parseWith(VoidSchema, request.body).reason),
  );
  app.get(`${base}/infections`, manage, async (request) => ({
    infections: await listInfections(
      db,
      contextOf(request),
      parseWith(InfectionListSchema, request.query),
    ),
  }));

  // Soignants et cellule qualité
  app.get(`${base}/stays/:id/infections`, infection, async (request) => ({
    infections: await stayInfections(db, idOf(request)),
  }));
  app.post(
    `${base}/stays/:id/infections`,
    { preHandler: requirePermission("infection:write") },
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await recordInfection(
            db,
            contextOf(request),
            idOf(request),
            parseWith(NewInfectionSchema, request.body),
          ),
        ),
  );
  app.put(`${base}/infections/:id`, infection, async (request) =>
    correctInfection(
      db,
      contextOf(request),
      idOf(request),
      parseWith(InfectionSchema, request.body),
    ),
  );
  app.post(`${base}/infections/:id/isolation`, infection, async (request) =>
    setIsolation(db, contextOf(request), idOf(request), parseWith(IsolationSchema, request.body)),
  );
  app.post(`${base}/infections/:id/resolve`, infection, async (request) =>
    resolveInfection(
      db,
      contextOf(request),
      idOf(request),
      parseWith(ResolveSchema, request.body).resolvedOn,
    ),
  );
  app.post(`${base}/infections/:id/void`, infection, async (request) =>
    voidInfection(
      db,
      contextOf(request),
      idOf(request),
      parseWith(VoidSchema, request.body).reason,
    ),
  );
  app.get(
    `${base}/isolations`,
    { preHandler: requireAnyPermission("stay:read", "quality:manage") },
    async () => ({ isolations: await currentIsolations(db) }),
  );

  app.get(
    `${base}/summary`,
    { preHandler: requireAnyPermission("quality:manage", "dashboard:read") },
    async (request) => {
      const { from, to } = parseWith(PeriodSchema, request.query);
      const [incidents, infections] = await Promise.all([
        incidentCounts(db, from, to),
        infectionCounts(db, from, to),
      ]);
      return { incidents, infections };
    },
  );
}
