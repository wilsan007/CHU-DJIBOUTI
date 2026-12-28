import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { addDays, isCalendarDate } from "../../common/time.ts";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requirePermission } from "../../http.ts";
import { auditPeople, exportAudit, KINDS, patientVisitors, readAudit } from "./service.ts";

const day = z.string().refine(isCalendarDate, "date invalide");
const Filter = z
  .object({
    patientId: z.string().uuid().optional(),
    actorId: z.string().trim().min(1).max(200).optional(),
    action: z
      .string()
      .regex(/^[a-z][a-z0-9.-]{1,80}$/)
      .optional(),
    family: z
      .string()
      .regex(/^[a-z]{2,30}$/)
      .optional(),
    kind: z.enum(KINDS).optional(),
    from: day.optional(),
    to: day.optional(),
    before: z
      .string()
      .regex(/^\d{1,18}$/)
      .optional(),
    format: z.enum(["json", "csv"]).default("json"),
  })
  .refine((f) => Boolean(f.from) === Boolean(f.to), {
    message: "début et fin vont ensemble",
    path: ["to"],
  })
  .refine((f) => f.patientId !== undefined || f.from !== undefined, {
    message: "une période ou un patient est obligatoire",
    path: ["from"],
  })
  .refine((f) => !f.from || !f.to || f.to >= f.from, {
    message: "la fin précède le début",
    path: ["to"],
  })
  // Sans patient, la lecture parcourt toute la période : un an au plus.
  .refine((f) => f.patientId !== undefined || !f.from || !f.to || f.to <= addDays(f.from, 366), {
    message: "un an au plus",
    path: ["to"],
  });

export async function registerAuditRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const allowed = { preHandler: requirePermission("audit:read") };
  app.get("/api/audit", allowed, async (request, reply) => {
    const { before, format, ...filter } = parseWith(Filter, request.query);
    if (format === "json") return readAudit(db, contextOf(request), filter, before);
    const csv = await exportAudit(db, contextOf(request), filter);
    void reply.header("content-type", "text/csv; charset=utf-8");
    return reply.send(csv);
  });
  app.get("/api/audit/people", allowed, async () => ({ people: await auditPeople(db) }));
  app.get("/api/audit/patients/:id/visitors", allowed, async (request) => {
    const { id } = parseWith(z.object({ id: z.string().uuid() }), request.params);
    const { from, to } = parseWith(Filter, {
      ...(request.query as object),
      patientId: id,
    });
    return patientVisitors(db, contextOf(request), { patientId: id, from, to });
  });
}
