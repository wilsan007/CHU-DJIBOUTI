import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { VoidSchema } from "../../common/schemas.ts";
import type { Db } from "../../db.ts";
import { DomainError } from "../../errors.ts";
import { contextOf, parseWith, requireAnyPermission, requirePermission } from "../../http.ts";
import {
  AssetListSchema,
  AssetSchema,
  CompleteSchema,
  InterventionListSchema,
  NoteSchema,
  PlanSchema,
  ProgressSchema,
  ReportSchema,
  StatusSchema,
} from "./schemas.ts";
import {
  addNote,
  attachAsset,
  cancel,
  changeStatus,
  complete,
  createAsset,
  createPlan,
  departmentEquipment,
  duePlans,
  exportAssets,
  getAsset,
  getIntervention,
  importAssets,
  listAssets,
  listInterventions,
  myReports,
  openDepartments,
  progress,
  reportFault,
  startPlan,
  summary,
  unusableEquipment,
  updateAsset,
  updatePlan,
} from "./service.ts";

const Department = z.object({ department: z.string().trim().min(1).max(20) });
const idOf = (request: { params: unknown }): string =>
  parseWith(z.object({ id: z.string().uuid() }), request.params).id;

/** Matériel biomédical (P5-04) : signaler (tout agent), gérer (service biomédical), compter (direction). */
export async function registerBiomedicalRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const base = "/api/biomedical";
  const report = { preHandler: requirePermission("biomedical:report") };
  const manage = { preHandler: requirePermission("biomedical:manage") };

  // Tout agent
  app.get(`${base}/departments`, report, async () => ({ departments: await openDepartments(db) }));
  app.get(`${base}/equipment`, report, async (request) => ({
    equipment: await departmentEquipment(db, parseWith(Department, request.query).department),
  }));
  app.get(`${base}/unusable`, report, async (request) => ({
    equipment: await unusableEquipment(db, parseWith(Department, request.query).department),
  }));
  app.get(`${base}/reports/mine`, report, async (request) => ({
    reports: await myReports(db, contextOf(request)),
  }));
  app.post(`${base}/reports`, report, async (request, reply) =>
    reply
      .status(201)
      .send(await reportFault(db, contextOf(request), parseWith(ReportSchema, request.body))),
  );

  // Direction et service biomédical
  app.get(
    `${base}/summary`,
    { preHandler: requireAnyPermission("biomedical:manage", "dashboard:read") },
    async () => summary(db),
  );

  // Service biomédical : inventaire
  app.get(`${base}/assets`, manage, async (request, reply) => {
    const { format, ...filter } = parseWith(AssetListSchema, request.query);
    if (format === "json") return listAssets(db, filter);
    void reply.header("content-type", "text/csv; charset=utf-8");
    return reply.send(await exportAssets(db, filter));
  });
  app.post(`${base}/assets`, manage, async (request, reply) =>
    reply
      .status(201)
      .send(await createAsset(db, contextOf(request), parseWith(AssetSchema, request.body))),
  );
  app.post(`${base}/assets/import`, { ...manage, bodyLimit: 2 * 1024 * 1024 }, async (request) => {
    if (typeof request.body !== "string")
      throw new DomainError(
        "invalid_body",
        "Envoyez le fichier CSV avec l'en-tête Content-Type: text/csv.",
        400,
      );
    return importAssets(db, contextOf(request), request.body);
  });
  app.get(`${base}/assets/:id`, manage, async (request) => getAsset(db, idOf(request)));
  app.put(`${base}/assets/:id`, manage, async (request) =>
    updateAsset(db, contextOf(request), idOf(request), parseWith(AssetSchema, request.body)),
  );
  app.post(`${base}/assets/:id/status`, manage, async (request) =>
    changeStatus(db, contextOf(request), idOf(request), parseWith(StatusSchema, request.body)),
  );

  // Maintenance à échéance
  app.post(`${base}/assets/:id/plans`, manage, async (request, reply) =>
    reply
      .status(201)
      .send(
        await createPlan(
          db,
          contextOf(request),
          idOf(request),
          parseWith(PlanSchema, request.body),
        ),
      ),
  );
  app.put(`${base}/plans/:id`, manage, async (request) =>
    updatePlan(db, contextOf(request), idOf(request), parseWith(PlanSchema, request.body)),
  );
  app.post(`${base}/plans/:id/start`, manage, async (request, reply) =>
    reply.status(201).send(await startPlan(db, contextOf(request), idOf(request))),
  );
  app.get(`${base}/due`, manage, async (request) =>
    duePlans(
      db,
      parseWith(
        z.object({ days: z.coerce.number().int().min(0).max(3650).default(30) }),
        request.query,
      ).days,
    ),
  );

  // Interventions
  app.get(`${base}/interventions`, manage, async (request) => ({
    interventions: await listInterventions(db, parseWith(InterventionListSchema, request.query)),
  }));
  app.get(`${base}/interventions/:id`, manage, async (request) =>
    getIntervention(db, idOf(request)),
  );
  app.post(`${base}/interventions/:id/notes`, manage, async (request) =>
    addNote(db, contextOf(request), idOf(request), parseWith(NoteSchema, request.body).note),
  );
  app.post(`${base}/interventions/:id/progress`, manage, async (request) =>
    progress(db, contextOf(request), idOf(request), parseWith(ProgressSchema, request.body)),
  );
  app.post(`${base}/interventions/:id/attach`, manage, async (request) =>
    attachAsset(
      db,
      contextOf(request),
      idOf(request),
      parseWith(z.object({ assetId: z.string().uuid() }), request.body).assetId,
    ),
  );
  app.post(`${base}/interventions/:id/complete`, manage, async (request) =>
    complete(db, contextOf(request), idOf(request), parseWith(CompleteSchema, request.body)),
  );
  app.post(`${base}/interventions/:id/cancel`, manage, async (request) =>
    cancel(db, contextOf(request), idOf(request), parseWith(VoidSchema, request.body).reason),
  );
}
