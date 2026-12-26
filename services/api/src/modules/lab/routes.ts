import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requireAnyPermission, requirePermission } from "../../http.ts";
import {
  acknowledge,
  biologicalValidation,
  collectSpecimen,
  enterResult,
  importTests,
  ingestAnalyzer,
  listRequests,
  listSpecimens,
  listTests,
  myNotifications,
  printLabel,
  printReport,
  receiveSpecimen,
  rejectSpecimen,
  setRanges,
  technicalValidation,
  visibleResults,
} from "./service.ts";
import { openEmergencyAccess } from "./access.ts";
import {
  analyzerMappings,
  analyzerMessages,
  listAnalyzers,
  setAnalyzerMappings,
} from "./analyzers.ts";
import {
  addQcAction,
  listQcTargets,
  qcSeries,
  qcStatusToday,
  readSettings,
  recordQc,
  setQcTarget,
  updateSettings,
} from "./quality.ts";

const Collect = z.object({ patientScan: z.string().min(1), specimenType: z.string().min(1) });
const Scan = z.object({ scan: z.string().min(1) });
const Reject = z.object({ reason: z.string().trim().min(5).max(300) });
const Result = z
  .object({
    testCode: z.string().min(1),
    value: z.number().finite().optional(),
    text: z.string().trim().min(1).max(2000).optional(),
  })
  .refine((r) => (r.value === undefined) !== (r.text === undefined), "value ou text, pas les deux");
const num = z.number().finite().optional();
const Ranges = z.object({
  ranges: z
    .array(
      z.object({
        sex: z.enum(["any", "male", "female"]).default("any"),
        ageMinDays: z.number().int().min(0).default(0),
        ageMaxDays: z.number().int().max(54750).default(54750),
        low: num,
        high: num,
        criticalLow: num,
        criticalHigh: num,
      }),
    )
    .max(40),
  validatedBy: z.string().trim().min(1),
  validatedOn: z.iso.date(),
});
const EmergencyAccess = z.object({ reason: z.string().trim().min(10).max(500) });
const Message = z.object({ message: z.string().min(1).max(20000) });
const Mappings = z.object({
  mappings: z
    .array(
      z.object({ analyzerCode: z.string().trim().min(1).max(60), testCode: z.string().min(1) }),
    )
    .max(500),
});
const Settings = z.object({
  criticalAckMinutes: z.number().int().min(1).max(1440).optional(),
  escalationUser: z.string().max(100).optional(),
});
const QcTarget = z.object({
  testCode: z.string().min(1),
  level: z.string().trim().min(1).max(20),
  mean: z.number().finite(),
  sd: z.number().positive(),
  setOn: z.iso.date(),
  lot: z.string().trim().max(60).optional(),
  active: z.boolean().default(true),
});
const QcAction = z.object({ note: z.string().trim().min(5).max(500) });
// « | » sépare les champs du message de l'automate.
const AnalyzerName = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[^|/]+$/);
const QcRun = z.object({
  testCode: z.string().min(1),
  level: z.string().min(1).max(20),
  value: z.number().finite(),
});

export async function registerLabRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const p = (request: { params: unknown }, name: string) =>
    (request.params as Record<string, string>)[name] as string;

  app.post(
    "/api/lab/tests/import",
    { preHandler: requirePermission("lab:configure"), bodyLimit: 2 * 1024 * 1024 },
    async (request) => {
      if (typeof request.body !== "string") return importTests(db, contextOf(request), "");
      return importTests(db, contextOf(request), request.body);
    },
  );
  app.get(
    "/api/lab/tests",
    { preHandler: requireAnyPermission("lab:read", "lab:configure") },
    async () => ({ tests: await listTests(db) }),
  );
  app.put(
    "/api/lab/tests/:code/ranges",
    { preHandler: requirePermission("lab:configure") },
    async (request) =>
      setRanges(db, contextOf(request), p(request, "code"), parseWith(Ranges, request.body)),
  );

  app.get("/api/lab/requests", { preHandler: requirePermission("lab:write") }, async (request) => {
    const q = request.query as { status?: string; patientId?: string };
    return listRequests(db, q);
  });
  app.get("/api/lab/specimens", { preHandler: requirePermission("lab:write") }, async (request) =>
    listSpecimens(db, request.query as { status?: string }),
  );
  app.post(
    "/api/lab/requests/:id/collect",
    { preHandler: requirePermission("lab:write") },
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await collectSpecimen(
            db,
            contextOf(request),
            p(request, "id"),
            parseWith(Collect, request.body),
          ),
        ),
  );
  app.get(
    "/api/lab/specimens/:id/label",
    { preHandler: requirePermission("lab:write") },
    async (request) => printLabel(db, contextOf(request), p(request, "id")),
  );
  app.post(
    "/api/lab/specimens/receive",
    { preHandler: requirePermission("lab:write") },
    async (request) => receiveSpecimen(db, contextOf(request), parseWith(Scan, request.body).scan),
  );
  app.post(
    "/api/lab/specimens/:id/reject",
    { preHandler: requirePermission("lab:write") },
    async (request) =>
      rejectSpecimen(
        db,
        contextOf(request),
        p(request, "id"),
        parseWith(Reject, request.body).reason,
      ),
  );
  app.post(
    "/api/lab/specimens/:id/results",
    { preHandler: requirePermission("lab:write") },
    async (request, reply) => {
      const b = parseWith(Result, request.body);
      return reply.status(201).send(await enterResult(db, contextOf(request), p(request, "id"), b));
    },
  );
  app.post(
    "/api/lab/specimens/:id/validate-technical",
    { preHandler: requirePermission("lab:validate-tech") },
    async (request) => technicalValidation(db, contextOf(request), p(request, "id")),
  );
  app.post(
    "/api/lab/specimens/:id/validate-biological",
    { preHandler: requirePermission("lab:validate-bio") },
    async (request) => biologicalValidation(db, contextOf(request), p(request, "id")),
  );

  app.post(
    "/api/lab/analyzers/:analyzer/messages",
    { preHandler: requirePermission("lab:write") },
    async (request) =>
      ingestAnalyzer(
        db,
        contextOf(request),
        p(request, "analyzer"),
        parseWith(Message, request.body).message,
      ),
  );
  app.get(
    "/api/lab/analyzers",
    { preHandler: requireAnyPermission("lab:write", "lab:configure") },
    async () => ({ analyzers: await listAnalyzers(db) }),
  );
  app.get(
    "/api/lab/analyzers/:analyzer/messages",
    { preHandler: requireAnyPermission("lab:write", "lab:configure") },
    async (request) => ({ messages: await analyzerMessages(db, p(request, "analyzer")) }),
  );
  app.get(
    "/api/lab/analyzers/:analyzer/mappings",
    { preHandler: requirePermission("lab:configure") },
    async (request) => ({ mappings: await analyzerMappings(db, p(request, "analyzer")) }),
  );
  app.put(
    "/api/lab/analyzers/:analyzer/mappings",
    { preHandler: requirePermission("lab:configure") },
    async (request) =>
      setAnalyzerMappings(
        db,
        contextOf(request),
        parseWith(AnalyzerName, p(request, "analyzer")),
        parseWith(Mappings, request.body).mappings,
      ),
  );

  // Médecin et infirmier voient les résultats validés dont ils ont la charge ; le laboratoire voit aussi ceux en cours.
  app.get(
    "/api/lab/patients/:id/results",
    { preHandler: requirePermission("lab:read") },
    async (request) => visibleResults(db, contextOf(request), p(request, "id")),
  );
  app.post(
    "/api/lab/patients/:id/emergency-access",
    { preHandler: requirePermission("lab:emergency-access") },
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await openEmergencyAccess(
            db,
            contextOf(request),
            p(request, "id"),
            parseWith(EmergencyAccess, request.body).reason,
          ),
        ),
  );
  app.get(
    "/api/lab/requests/:id/report",
    { preHandler: requirePermission("lab:read") },
    async (request) => printReport(db, contextOf(request), p(request, "id")),
  );

  app.get(
    "/api/lab/notifications",
    { preHandler: requirePermission("lab:read") },
    async (request) => ({
      notifications: await myNotifications(
        db,
        contextOf(request),
        (request.query as { open?: string }).open === "true",
      ),
    }),
  );
  app.post(
    "/api/lab/notifications/:id/acknowledge",
    { preHandler: requirePermission("lab:read") },
    async (request) => acknowledge(db, contextOf(request), Number(p(request, "id"))),
  );
  app.get("/api/lab/settings", { preHandler: requirePermission("lab:configure") }, async () =>
    readSettings(db),
  );
  app.put(
    "/api/lab/settings",
    { preHandler: requirePermission("lab:configure") },
    async (request) => updateSettings(db, contextOf(request), parseWith(Settings, request.body)),
  );

  app.get("/api/lab/qc/targets", { preHandler: requirePermission("lab:configure") }, async () => ({
    targets: await listQcTargets(db),
  }));
  app.put(
    "/api/lab/qc/targets",
    { preHandler: requirePermission("lab:configure") },
    async (request) => setQcTarget(db, contextOf(request), parseWith(QcTarget, request.body)),
  );
  app.post(
    "/api/lab/qc/runs",
    { preHandler: requirePermission("lab:write") },
    async (request, reply) =>
      reply
        .status(201)
        .send(await recordQc(db, contextOf(request), parseWith(QcRun, request.body))),
  );
  app.post(
    "/api/lab/qc/runs/:id/actions",
    { preHandler: requirePermission("lab:write") },
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await addQcAction(
            db,
            contextOf(request),
            parseWith(z.coerce.number().int().positive(), p(request, "id")),
            parseWith(QcAction, request.body).note,
          ),
        ),
  );
  app.get("/api/lab/qc/status", { preHandler: requirePermission("lab:write") }, async () => ({
    tests: await qcStatusToday(db),
  }));
  app.get("/api/lab/qc/series", { preHandler: requirePermission("lab:write") }, async (request) => {
    const q = request.query as { testCode?: string; level?: string };
    return qcSeries(db, q.testCode ?? "", q.level ?? "");
  });
}
