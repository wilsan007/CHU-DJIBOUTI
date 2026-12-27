import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requirePermission } from "../../http.ts";
import {
  BatchListSchema,
  ClaimDecisionSchema,
  NewBatchSchema,
  PayerPaymentSchema,
  ReasonSchema,
  SendBatchSchema,
} from "./claims-schemas.ts";
import {
  acceptPending,
  cancelBatch,
  createBatch,
  decideClaim,
  exportBatch,
  getBatch,
  listBatches,
  pendingClaims,
  printBatch,
  receivables,
  receivablesCsv,
  recordPayerPayment,
  removeClaim,
  reversePayerPayment,
  sendBatch,
} from "./claims.ts";

const idOf = (request: { params: unknown }): string =>
  parseWith(z.object({ id: z.string().uuid() }), request.params).id;
const CSV = "text/csv; charset=utf-8";

/** Créances des organismes payeurs (P3-01). */
export async function registerClaimRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const guard = { preHandler: requirePermission("billing:claims") };
  const batches = "/api/billing/claim-batches";

  app.get("/api/billing/receivables", guard, async (request, reply) => {
    const { format } = parseWith(
      z.object({ format: z.enum(["json", "csv"]).default("json") }),
      request.query,
    );
    const report = await receivables(db);
    if (format === "json") return report;
    void reply.header("content-type", CSV);
    return reply.send(receivablesCsv(report.payers));
  });

  app.get("/api/billing/claims/pending", guard, async (request) =>
    pendingClaims(db, contextOf(request), parseWith(NewBatchSchema, request.query)),
  );
  app.post("/api/billing/claims/:id/decision", guard, async (request) =>
    decideClaim(
      db,
      contextOf(request),
      idOf(request),
      parseWith(ClaimDecisionSchema, request.body),
    ),
  );
  app.delete("/api/billing/claims/:id", guard, async (request) =>
    removeClaim(db, contextOf(request), idOf(request)),
  );

  app.get(batches, guard, async (request) => ({
    batches: await listBatches(db, parseWith(BatchListSchema, request.query)),
  }));
  app.post(batches, guard, async (request, reply) =>
    reply
      .status(201)
      .send(await createBatch(db, contextOf(request), parseWith(NewBatchSchema, request.body))),
  );
  app.get(`${batches}/:id`, guard, async (request) =>
    getBatch(db, contextOf(request), idOf(request)),
  );
  app.post(`${batches}/:id/send`, guard, async (request) =>
    sendBatch(
      db,
      contextOf(request),
      idOf(request),
      parseWith(SendBatchSchema, request.body ?? {}).sentOn,
    ),
  );
  app.post(`${batches}/:id/cancel`, guard, async (request) =>
    cancelBatch(
      db,
      contextOf(request),
      idOf(request),
      parseWith(ReasonSchema, request.body).reason,
    ),
  );
  app.post(`${batches}/:id/accept-pending`, guard, async (request) =>
    acceptPending(db, contextOf(request), idOf(request)),
  );
  app.post(`${batches}/:id/payments`, guard, async (request, reply) =>
    reply
      .status(201)
      .send(
        await recordPayerPayment(
          db,
          contextOf(request),
          idOf(request),
          parseWith(PayerPaymentSchema, request.body),
        ),
      ),
  );
  app.post("/api/billing/payer-payments/:id/reverse", guard, async (request) =>
    reversePayerPayment(
      db,
      contextOf(request),
      idOf(request),
      parseWith(ReasonSchema, request.body).reason,
    ),
  );
  app.get(`${batches}/:id/export`, guard, async (request, reply) => {
    const csv = await exportBatch(db, contextOf(request), idOf(request));
    void reply.header("content-type", CSV);
    return reply.send(csv);
  });
  app.get(`${batches}/:id/print`, guard, async (request) =>
    printBatch(db, contextOf(request), idOf(request)),
  );
}
