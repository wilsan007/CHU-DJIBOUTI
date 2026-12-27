import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requireAnyPermission, requirePermission } from "../../http.ts";
import { debtSummary, exportDebts, hasDebt, listDebts, printStatement } from "./debts.ts";

const DebtListSchema = z.object({
  q: z.string().trim().max(100).optional(),
  kind: z.enum(["exit", "emergency"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  format: z.enum(["json", "csv"]).default("json"),
});
const idOf = (request: { params: unknown }): string =>
  parseWith(z.object({ id: z.string().uuid() }), request.params).id;

/** Dettes des sorties impayées et des urgences non réglées (P3-02). L'encaissement passe par la route de paiement habituelle. */
export async function registerDebtRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const cashier = { preHandler: requirePermission("billing:pay") };

  app.get("/api/billing/debts", cashier, async (request, reply) => {
    const { format, ...filter } = parseWith(DebtListSchema, request.query);
    if (format === "json") return listDebts(db, filter);
    const csv = await exportDebts(db, contextOf(request), filter);
    void reply.header("content-type", "text/csv; charset=utf-8");
    return reply.send(csv);
  });
  app.get(
    "/api/billing/debts/summary",
    { preHandler: requirePermission("dashboard:read") },
    async () => debtSummary(db),
  );
  app.get("/api/billing/patients/:id/debts/print", cashier, async (request) => ({
    html: await printStatement(db, contextOf(request), idOf(request)),
  }));
  app.get(
    "/api/billing/patients/:id/debt",
    { preHandler: requireAnyPermission("billing:admit", "billing:pay") },
    async (request) => ({ pending: await hasDebt(db, idOf(request)) }),
  );
}
