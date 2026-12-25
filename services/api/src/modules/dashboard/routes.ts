import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requirePermission } from "../../http.ts";
import { dashboard, dashboardTrends } from "./service.ts";

const Query = z.object({ date: z.iso.date().optional() });
const TrendsQuery = Query.extend({ days: z.coerce.number().int().min(7).max(90).default(14) });

export async function registerDashboardRoutes(app: FastifyInstance, db: Db): Promise<void> {
  app.get("/api/dashboard", { preHandler: requirePermission("dashboard:read") }, async (request) =>
    dashboard(db, contextOf(request), parseWith(Query, request.query).date),
  );
  app.get(
    "/api/dashboard/trends",
    { preHandler: requirePermission("dashboard:read") },
    async (request) => {
      const q = parseWith(TrendsQuery, request.query);
      return dashboardTrends(db, contextOf(request), q.date, q.days);
    },
  );
}
