import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requirePermission } from "../../http.ts";
import {
  addNote,
  cancelRound,
  finishRound,
  getRound,
  listNotes,
  listRounds,
  planRound,
} from "./rounds.ts";
import { getSummary, OUTCOMES, printSummary, saveSummary, signSummary } from "./summary.ts";
import { administer, careRound, listTreatments, prescribe, stopTreatment } from "./treatments.ts";

const uuid = z.string().uuid();
const instant = z.iso.datetime({ offset: true });
const date = z.iso.date();
const reason = z.string().trim().min(3).max(500);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "heure attendue : HH:MM");

const schedule = {
  times: z.array(time).max(24).default([]),
  asNeeded: z.boolean().default(false),
  instructions: z.string().trim().max(500).optional(),
  startsAt: instant.optional(),
  endsAt: instant.optional(),
};
export const Treatment = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("medication"),
    drugCode: z.string().trim().min(1).max(40),
    dose: z.number().positive().max(1000).multipleOf(0.01),
    route: z.enum(["oral", "injectable", "cutaneous", "other"]),
    overrides: z
      .array(z.object({ key: z.string().min(1), justification: z.string().trim().min(5).max(500) }))
      .max(20)
      .default([]),
    ...schedule,
  }),
  z.object({ kind: z.literal("care"), label: z.string().trim().min(3).max(300), ...schedule }),
]);
const Administration = z.object({
  scheduledFor: instant.optional(),
  outcome: z.enum(["given", "refused", "withheld"]),
  doseGiven: z.number().positive().max(1000).multipleOf(0.01).optional(),
  reason: reason.optional(),
  givenAt: instant.optional(),
});
const Note = z
  .object({
    text: z.string().trim().min(3).max(5000),
    roundId: uuid.optional(),
    corrects: uuid.optional(),
    correctionReason: reason.optional(),
  })
  .refine((n) => (n.corrects === undefined) === (n.correctionReason === undefined), {
    message: "Une correction indique la note corrigée et son motif.",
  });
const Round = z.object({
  ward: z.string().trim().min(1).max(60),
  doctorId: z.string().min(1).max(100),
  nurseId: z.string().min(1).max(100).optional(),
  startsAt: instant,
  endsAt: instant,
});
const long = z.string().trim().max(10_000).default("");
const Summary = z.object({
  version: z.number().int().min(0),
  reason: long,
  course: long,
  conditionAtExit: long,
  treatmentAtExit: long,
  followUp: long,
  diagnosisCodes: z.array(z.string().min(1).max(20)).max(20).default([]),
  outcome: z.enum(OUTCOMES).optional(),
});

export async function registerInpatientRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const id = (request: { params: unknown }) => parseWith(z.object({ id: uuid }), request.params).id;
  const read = { preHandler: requirePermission("stay:read") };
  const prescriber = { preHandler: requirePermission("inpatient:prescribe") };
  const manage = { preHandler: requirePermission("stay:manage") };

  /* traitements et soins */
  app.get("/api/stays/:id/treatments", read, async (request) => ({
    treatments: await listTreatments(db, contextOf(request), id(request)),
  }));
  app.post("/api/stays/:id/treatments", prescriber, async (request, reply) =>
    reply
      .status(201)
      .send(
        await prescribe(db, contextOf(request), id(request), parseWith(Treatment, request.body)),
      ),
  );
  app.post("/api/treatments/:id/stop", prescriber, async (request) =>
    stopTreatment(
      db,
      contextOf(request),
      id(request),
      parseWith(z.object({ reason }), request.body).reason,
    ),
  );
  app.get("/api/stays/:id/care", read, async (request) =>
    careRound(
      db,
      contextOf(request),
      id(request),
      parseWith(z.object({ date }), request.query).date,
    ),
  );
  app.post(
    "/api/treatments/:id/administrations",
    { preHandler: requirePermission("inpatient:administer") },
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await administer(
            db,
            contextOf(request),
            id(request),
            parseWith(Administration, request.body),
          ),
        ),
  );

  /* notes d'évolution et tournées */
  app.get("/api/stays/:id/progress-notes", read, async (request) => ({
    notes: await listNotes(db, contextOf(request), id(request)),
  }));
  app.post("/api/stays/:id/progress-notes", prescriber, async (request, reply) =>
    reply
      .status(201)
      .send(await addNote(db, contextOf(request), id(request), parseWith(Note, request.body))),
  );
  app.get("/api/rounds", read, async (request) => ({
    rounds: await listRounds(db, parseWith(z.object({ date }), request.query).date),
  }));
  app.post("/api/rounds", manage, async (request, reply) =>
    reply.status(201).send(await planRound(db, contextOf(request), parseWith(Round, request.body))),
  );
  app.get("/api/rounds/:id", read, async (request) =>
    getRound(db, contextOf(request), id(request)),
  );
  app.post("/api/rounds/:id/finish", manage, async (request) =>
    finishRound(
      db,
      contextOf(request),
      id(request),
      parseWith(z.object({ note: reason.optional() }), request.body ?? {}).note,
    ),
  );
  app.post("/api/rounds/:id/cancel", manage, async (request) =>
    cancelRound(
      db,
      contextOf(request),
      id(request),
      parseWith(z.object({ reason }), request.body).reason,
    ),
  );

  /* compte rendu d'hospitalisation */
  app.get("/api/stays/:id/summary", read, async (request) => ({
    summary: await getSummary(db, contextOf(request), id(request)),
  }));
  app.put("/api/stays/:id/summary", prescriber, async (request) =>
    saveSummary(db, contextOf(request), id(request), parseWith(Summary, request.body)),
  );
  app.post("/api/stays/:id/summary/sign", prescriber, async (request) =>
    signSummary(
      db,
      contextOf(request),
      id(request),
      parseWith(z.object({ version: z.number().int().min(1) }), request.body).version,
    ),
  );
  app.get("/api/stays/:id/summary/print", read, async (request) => ({
    html: await printSummary(db, contextOf(request), id(request)),
  }));
}
