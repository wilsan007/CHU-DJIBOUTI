import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { MAX_CSV_BYTES } from "../../common/csv.ts";
import { contextOf, parseWith, requirePermission } from "../../http.ts";
import type { Db } from "../../db.ts";
import { DomainError } from "../../errors.ts";
import { registerClinicalCatalogRoutes } from "./clinical-routes.ts";
import {
  createDepartment,
  importActs,
  importPayers,
  listActs,
  listDepartments,
  listPayers,
  updateDepartment,
} from "./service.ts";

const NewDepartment = z.object({
  code: z.string().trim().toUpperCase().min(2).max(12),
  nameFr: z.string().trim().min(2).max(120),
  nameAr: z.string().trim().min(2).max(120),
});
const DepartmentPatch = z.object({
  nameFr: z.string().trim().min(2).max(120).optional(),
  nameAr: z.string().trim().min(2).max(120).optional(),
  active: z.boolean().optional(),
  onlineBooking: z.boolean().optional(),
});

export async function registerCatalogRoutes(app: FastifyInstance, db: Db): Promise<void> {
  // Les fichiers CSV arrivent tels quels dans le corps de la requête.
  app.addContentTypeParser("text/csv", { parseAs: "string" }, (_request, body, done) =>
    done(null, body),
  );

  app.get("/api/catalog/departments", { preHandler: requirePermission("catalog:read") }, () =>
    listDepartments(db),
  );
  app.post(
    "/api/catalog/departments",
    { preHandler: requirePermission("catalog:manage") },
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await createDepartment(db, contextOf(request), parseWith(NewDepartment, request.body)),
        ),
  );
  app.put(
    "/api/catalog/departments/:code",
    { preHandler: requirePermission("catalog:manage") },
    (request) =>
      updateDepartment(
        db,
        contextOf(request),
        (request.params as { code: string }).code,
        parseWith(DepartmentPatch, request.body),
      ),
  );
  app.get("/api/catalog/payers", { preHandler: requirePermission("catalog:read") }, () =>
    listPayers(db),
  );
  app.get("/api/catalog/acts", { preHandler: requirePermission("catalog:read") }, (request) => {
    const q = request.query as { department?: string; category?: string };
    return listActs(db, {
      ...(q.department ? { department: q.department } : {}),
      ...(q.category ? { category: q.category } : {}),
    });
  });

  const csvBody = (body: unknown): string => {
    if (typeof body !== "string") {
      throw new DomainError(
        "invalid_body",
        "Envoyez le fichier CSV avec l'en-tête Content-Type: text/csv.",
        415,
      );
    }
    return body;
  };

  app.post(
    "/api/catalog/acts/import",
    { preHandler: requirePermission("catalog:manage"), bodyLimit: MAX_CSV_BYTES },
    (request) => {
      const strict = (request.query as { strict?: string }).strict === "true";
      return importActs(db, contextOf(request), csvBody(request.body), { strict });
    },
  );
  app.post(
    "/api/catalog/payers/import",
    { preHandler: requirePermission("catalog:manage"), bodyLimit: MAX_CSV_BYTES },
    (request) => {
      const strict = (request.query as { strict?: string }).strict === "true";
      return importPayers(db, contextOf(request), csvBody(request.body), { strict });
    },
  );
  await registerClinicalCatalogRoutes(app, db);
}
