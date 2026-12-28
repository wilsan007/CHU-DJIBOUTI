import type { FastifyInstance } from "fastify";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requirePermission } from "../../http.ts";
import {
  AccessIdSchema,
  AccessReviewSchema,
  AlertIdSchema,
  AlertReviewSchema,
  SettingsSchema,
  StateSchema,
} from "./schemas.ts";
import {
  getAccess,
  getAlert,
  getSettings,
  listAccesses,
  listAlerts,
  reviewAccess,
  reviewAlert,
  saveSettings,
} from "./service.ts";

/** P8-04 : alertes de lecture (administration et direction), accès d'urgence (direction), limites (administration). */
export async function registerSecurityRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const alerts = { preHandler: requirePermission("security:alerts") };
  const accesses = { preHandler: requirePermission("security:accesses") };

  app.get("/api/security/alerts", alerts, async (request) =>
    listAlerts(db, contextOf(request), parseWith(StateSchema, request.query).state),
  );
  app.get("/api/security/alerts/:id", alerts, async (request) =>
    getAlert(db, contextOf(request), parseWith(AlertIdSchema, request.params).id),
  );
  app.post("/api/security/alerts/:id/review", alerts, async (request) =>
    reviewAlert(
      db,
      contextOf(request),
      parseWith(AlertIdSchema, request.params).id,
      parseWith(AlertReviewSchema, request.body),
    ),
  );

  app.get("/api/security/accesses", accesses, async (request) =>
    listAccesses(db, contextOf(request), parseWith(StateSchema, request.query).state),
  );
  app.get("/api/security/accesses/:id", accesses, async (request) =>
    getAccess(db, contextOf(request), parseWith(AccessIdSchema, request.params).id),
  );
  app.post("/api/security/accesses/:id/review", accesses, async (request) =>
    reviewAccess(
      db,
      contextOf(request),
      parseWith(AccessIdSchema, request.params).id,
      parseWith(AccessReviewSchema, request.body),
    ),
  );

  app.get("/api/security/settings", alerts, async () => getSettings(db));
  app.put(
    "/api/security/settings",
    { preHandler: requirePermission("admin:manage") },
    async (request) =>
      saveSettings(db, contextOf(request), parseWith(SettingsSchema, request.body)),
  );
}
