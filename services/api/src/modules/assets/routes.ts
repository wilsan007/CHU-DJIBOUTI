import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../../db.ts";
import { DomainError } from "../../errors.ts";
import { contextOf, parseWith, requirePermission } from "../../http.ts";
import {
  AssetFields,
  AssetQuery,
  CloseInput,
  FaultInput,
  NewAsset,
  RemovalInput,
} from "./schemas.ts";
import {
  assetDepartments,
  assetSummary,
  closeFault,
  createAsset,
  getAsset,
  importAssets,
  listAssets,
  listFaults,
  removeAsset,
  reportFault,
  startFault,
  updateAsset,
} from "./service.ts";

/** Inventaire des biens : tout agent consulte et signale une panne ; le magasinier et l'administrateur gèrent. */
export async function registerAssetRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const read = { preHandler: requirePermission("asset:read") };
  const manage = { preHandler: requirePermission("asset:manage") };
  const code = (r: { params: unknown }): string => (r.params as { code: string }).code;
  const faultId = (r: { params: unknown }): string =>
    parseWith(z.string().uuid(), (r.params as { id: string }).id);

  app.get("/api/assets", read, (request) => listAssets(db, parseWith(AssetQuery, request.query)));
  app.get("/api/assets/summary", read, () => assetSummary(db));
  app.get("/api/assets/departments", read, async () => ({
    departments: await assetDepartments(db),
  }));
  app.get("/api/assets/faults", read, async (request) => ({
    faults: await listFaults(db, (request.query as { closed?: string }).closed === "true"),
  }));
  app.get("/api/assets/items/:code", read, (request) => getAsset(db, code(request)));

  app.post(
    "/api/assets/items/:code/faults",
    { preHandler: requirePermission("asset:report") },
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await reportFault(
            db,
            contextOf(request),
            code(request),
            parseWith(FaultInput, request.body),
          ),
        ),
  );
  app.post("/api/assets/faults/:id/start", manage, (request) =>
    startFault(db, contextOf(request), faultId(request)),
  );
  app.post("/api/assets/faults/:id/close", manage, (request) =>
    closeFault(db, contextOf(request), faultId(request), parseWith(CloseInput, request.body)),
  );

  app.post("/api/assets", manage, async (request, reply) =>
    reply
      .status(201)
      .send(await createAsset(db, contextOf(request), parseWith(NewAsset, request.body))),
  );
  app.put("/api/assets/items/:code", manage, (request) =>
    updateAsset(db, contextOf(request), code(request), parseWith(AssetFields, request.body)),
  );
  app.post("/api/assets/items/:code/remove", manage, (request) =>
    removeAsset(db, contextOf(request), code(request), parseWith(RemovalInput, request.body)),
  );
  app.post("/api/assets/import", { ...manage, bodyLimit: 2 * 1024 * 1024 }, (request) => {
    if (typeof request.body !== "string")
      throw new DomainError(
        "invalid_body",
        "Envoyez le fichier CSV avec l'en-tête Content-Type: text/csv.",
        415,
      );
    return importAssets(db, contextOf(request), request.body);
  });
}
