import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requireAnyPermission, requirePermission } from "../../http.ts";
import { consultationTreatment } from "../prescriptions/service.ts";
import {
  addAllergy,
  addAttachment,
  addDiagnosis,
  closeConsultation,
  consultationOfEncounter,
  getAttachment,
  getConsultation,
  getReport,
  listTemplates,
  patientDocuments,
  patientBanner,
  recentConsultations,
  recordVital,
  removeDiagnosis,
  saveConsultation,
  saveTemplate,
  startConsultation,
  voidAllergy,
  voidAttachment,
} from "./service.ts";

const Start = z.object({
  patientId: z.string().uuid(),
  encounterId: z.string().uuid(),
  templateId: z.number().int().positive().optional(),
});
const Save = z.object({
  expectedVersion: z.number().int().positive(),
  reason: z.string().max(5000).optional(),
  exam: z.string().max(5000).optional(),
  notes: z.string().max(10000).optional(),
});
const Recent = z.object({ days: z.coerce.number().int().min(1).max(30).default(7) });
const Vital = z.object({
  kind: z.enum(["weight", "height", "systolic", "diastolic", "temperature", "pulse", "spo2"]),
  value: z.number().finite(),
  confirm: z.boolean().optional(),
});
const Diagnosis = z.object({
  code: z.string().trim().min(1).max(20),
  primary: z.boolean().optional(),
});
const Attachment = z.object({
  filename: z.string().trim().min(1).max(200),
  mime: z.string().max(100),
  dataBase64: z.string().min(1),
  title: z.string().trim().max(120).optional(),
});
const Void = z.object({ reason: z.string().trim().min(5).max(300) });
const Allergy = z.object({
  substanceClass: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(200),
  severity: z.enum(["mild", "moderate", "severe", "unknown"]).default("unknown"),
});
const Template = z.object({
  specialty: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(120),
  reasonText: z.string().max(5000).default(""),
  examText: z.string().max(5000).default(""),
  /** Service auquel le modèle se rattache ; sans service, il est commun à tous. */
  departmentCode: z.string().trim().min(1).max(12).optional(),
  /** Un modèle retiré n'est plus proposé ; les consultations qui l'ont utilisé gardent leur texte. */
  active: z.boolean().default(true),
});
const TemplateFilter = z.object({
  specialty: z.string().trim().min(1).max(80).optional(),
  department: z.string().trim().min(1).max(12).optional(),
  /** Avec les modèles retirés, pour l'écran d'administration. */
  all: z.enum(["true"]).optional(),
});

export async function registerClinicalRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const id = (request: { params: unknown }) => (request.params as { id: string }).id;

  // Les pièces jointes arrivent en JSON (base64) ; la limite de la requête couvre la taille maximale.
  app.post(
    "/api/consultations",
    { preHandler: requirePermission("clinical:write") },
    async (request, reply) => {
      const b = parseWith(Start, request.body);
      return reply.status(201).send(
        await startConsultation(db, contextOf(request), {
          patientId: b.patientId,
          encounterId: b.encounterId,
          templateId: b.templateId,
        }),
      );
    },
  );
  app.get(
    "/api/encounters/:id/consultation",
    { preHandler: requirePermission("clinical:read") },
    async (request, reply) => {
      const found = await consultationOfEncounter(db, contextOf(request), id(request));
      // 204 : l'admission existe mais aucune consultation n'est commencée (le panneau propose de la commencer).
      return found ?? reply.status(204).send();
    },
  );
  app.get(
    "/api/consultations/recent",
    { preHandler: requirePermission("clinical:write") },
    async (request) => ({
      consultations: await recentConsultations(
        db,
        contextOf(request),
        parseWith(Recent, request.query).days,
      ),
    }),
  );
  app.get(
    "/api/consultations/:id",
    { preHandler: requirePermission("clinical:read") },
    async (request) => getConsultation(db, contextOf(request), id(request)),
  );
  app.put(
    "/api/consultations/:id",
    { preHandler: requirePermission("clinical:write") },
    async (request) =>
      saveConsultation(db, contextOf(request), id(request), parseWith(Save, request.body)),
  );
  app.post(
    "/api/consultations/:id/vitals",
    { preHandler: requirePermission("clinical:write") },
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await recordVital(db, contextOf(request), id(request), parseWith(Vital, request.body)),
        ),
  );
  app.post(
    "/api/consultations/:id/diagnoses",
    { preHandler: requirePermission("clinical:write") },
    async (request, reply) => {
      const b = parseWith(Diagnosis, request.body);
      return reply
        .status(201)
        .send({ diagnoses: await addDiagnosis(db, contextOf(request), id(request), b) });
    },
  );
  app.delete(
    "/api/consultations/:id/diagnoses/:code",
    { preHandler: requirePermission("clinical:write") },
    async (request) => ({
      diagnoses: await removeDiagnosis(
        db,
        contextOf(request),
        id(request),
        (request.params as { code: string }).code,
      ),
    }),
  );
  app.post(
    "/api/consultations/:id/attachments",
    { preHandler: requirePermission("clinical:write"), bodyLimit: 12 * 1024 * 1024 },
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await addAttachment(
            db,
            contextOf(request),
            id(request),
            parseWith(Attachment, request.body),
          ),
        ),
  );
  app.get(
    "/api/attachments/:id",
    { preHandler: requirePermission("clinical:read") },
    async (request, reply) => {
      const file = await getAttachment(db, contextOf(request), id(request));
      void reply.header("content-type", file.mime);
      void reply.header(
        "content-disposition",
        `inline; filename="${file.filename.replace(/[^\w.-]/g, "_")}"`,
      );
      return reply.send(file.data);
    },
  );
  app.post(
    "/api/attachments/:id/void",
    { preHandler: requirePermission("clinical:write") },
    async (request) =>
      voidAttachment(db, contextOf(request), id(request), parseWith(Void, request.body).reason),
  );
  app.get(
    "/api/patients/:id/documents",
    { preHandler: requirePermission("clinical:read") },
    async (request) => patientDocuments(db, contextOf(request), id(request)),
  );
  app.post(
    "/api/consultations/:id/close",
    { preHandler: requirePermission("clinical:write") },
    async (request) =>
      closeConsultation(db, contextOf(request), id(request), consultationTreatment),
  );
  app.get(
    "/api/consultations/:id/report",
    { preHandler: requirePermission("clinical:read") },
    async (request) => getReport(db, contextOf(request), id(request)),
  );

  // F4-1 : bandeau patient (identité, âge, allergies). Les allergies ne sont montrées qu'aux rôles cliniques et à la pharmacie.
  app.get(
    "/api/patients/:id/banner",
    { preHandler: requirePermission("patient:read") },
    async (request) => patientBanner(db, contextOf(request), id(request)),
  );
  app.post(
    "/api/patients/:id/allergies",
    { preHandler: requirePermission("clinical:write") },
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await addAllergy(db, contextOf(request), id(request), parseWith(Allergy, request.body)),
        ),
  );
  app.post(
    "/api/allergies/:id/void",
    { preHandler: requirePermission("clinical:write") },
    async (request) => {
      await voidAllergy(db, contextOf(request), id(request), parseWith(Void, request.body).reason);
      return { ok: true };
    },
  );

  // F4-4 : modèles par spécialité.
  app.get(
    "/api/clinical/templates",
    { preHandler: requireAnyPermission("clinical:read", "catalog:manage") },
    async (request) => ({
      templates: await listTemplates(db, parseWith(TemplateFilter, request.query)),
    }),
  );
  app.put(
    "/api/clinical/templates",
    { preHandler: requirePermission("catalog:manage") },
    async (request) => ({
      id: await saveTemplate(db, contextOf(request), parseWith(Template, request.body)),
    }),
  );
}
