import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { localDate } from "../../common/time.ts";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requireAnyPermission, requirePermission } from "../../http.ts";
import { FormDefinitionSchema } from "./form-definition.ts";
import {
  formsFor,
  listForms,
  patientForms,
  printRecord,
  publishForm,
  recordForm,
  updateForm,
  type Subject,
} from "./forms.ts";

const Id = z.object({ id: z.uuid() });
const Entry = z.object({
  expectedRevision: z.number().int().min(0),
  answers: z.record(z.string(), z.unknown()),
});
const Update = z.object({
  version: z.number().int().positive(),
  active: z.boolean().optional(),
  validation: z
    .object({
      by: z.string().trim().min(3).max(120),
      on: z.iso
        .date()
        .refine((d) => d <= localDate(new Date()), "la date de validation est dans le futur"),
    })
    .optional(),
});

export async function registerFormRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const idOf = (request: { params: unknown }): string => parseWith(Id, request.params).id;
  const codeOf = (request: { params: unknown }): string =>
    (request.params as { code: string }).code;

  // Le catalogue des formulaires ne contient aucune donnée de patient.
  app.get(
    "/api/clinical/forms",
    { preHandler: requireAnyPermission("clinical:read", "catalog:manage") },
    async () => ({ forms: await listForms(db) }),
  );
  app.put(
    "/api/clinical/forms",
    { preHandler: requirePermission("catalog:manage") },
    async (request) =>
      publishForm(db, contextOf(request), parseWith(FormDefinitionSchema, request.body)),
  );
  app.patch(
    "/api/clinical/forms/:code",
    { preHandler: requirePermission("catalog:manage") },
    async (request) =>
      updateForm(db, contextOf(request), codeOf(request), parseWith(Update, request.body)),
  );

  const subjects = [
    ["/api/consultations/:id/forms", "consultation"],
    ["/api/department-tickets/:id/forms", "ticket"],
  ] as const;
  for (const [path, kind] of subjects) {
    const subject = (request: { params: unknown }): Subject => ({ kind, id: idOf(request) });
    app.get(path, { preHandler: requirePermission("clinical:read") }, async (request) =>
      formsFor(db, contextOf(request), subject(request)),
    );
    app.post(
      `${path}/:code`,
      { preHandler: requirePermission("clinical:write") },
      async (request, reply) =>
        reply
          .status(201)
          .send(
            await recordForm(
              db,
              contextOf(request),
              subject(request),
              codeOf(request),
              parseWith(Entry, request.body),
            ),
          ),
    );
  }

  app.get(
    "/api/patients/:id/specialty-records",
    { preHandler: requirePermission("clinical:read") },
    async (request) => ({ records: await patientForms(db, contextOf(request), idOf(request)) }),
  );
  app.get(
    "/api/specialty-records/:id/print",
    { preHandler: requirePermission("clinical:read") },
    async (request) => printRecord(db, contextOf(request), idOf(request)),
  );
}
