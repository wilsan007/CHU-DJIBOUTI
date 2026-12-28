import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../../db.ts";
import { contextOf, parseWith, requireAnyPermission, requirePermission } from "../../http.ts";
import * as bedside from "./bedside.ts";
import { addGroup, patientRecord, voidGroup } from "./patients.ts";
import * as requests from "./requests.ts";
import * as s from "./schemas.ts";
import * as settings from "./settings.ts";
import * as units from "./units.ts";

const Id = z.string().uuid();
const idOf = (request: { params: unknown }, key = "id"): string =>
  parseWith(Id, (request.params as Record<string, unknown>)[key]);

/** Banque du sang (P4-05). Livrée éteinte : lire les réglages reste possible, tout le reste répond « pas en service ». */
export async function registerBloodRoutes(app: FastifyInstance, db: Db): Promise<void> {
  const base = "/api/blood";
  const read = { preHandler: requirePermission("blood:read") };
  const prescribe = { preHandler: requirePermission("blood:prescribe") };
  const work = { preHandler: requirePermission("blood:work") };
  const release = { preHandler: requirePermission("blood:release") };
  const transfuse = { preHandler: requirePermission("blood:transfuse") };
  const configure = { preHandler: requirePermission("blood:configure") };

  // Réglages
  app.get(
    `${base}/settings`,
    { preHandler: requireAnyPermission("blood:read", "blood:configure") },
    async () => settings.readSettings(db),
  );
  app.put(`${base}/settings`, configure, async (r) =>
    settings.saveSettings(db, contextOf(r), parseWith(s.SettingsSchema, r.body)),
  );
  app.post(`${base}/service`, configure, async (r) =>
    settings.setService(db, contextOf(r), parseWith(s.ServiceSchema, r.body)),
  );
  const codeOf = (r: { params: unknown }): string =>
    parseWith(s.CodeSchema, (r.params as { code: string }).code);
  app.put(`${base}/products/:code`, configure, async (r) =>
    settings.saveProduct(db, contextOf(r), codeOf(r), parseWith(s.ProductSchema, r.body)),
  );
  app.put(`${base}/screening/:code`, configure, async (r) =>
    settings.saveScreening(db, contextOf(r), codeOf(r), parseWith(s.ScreeningSchema, r.body)),
  );
  const componentOf = (r: { params: unknown }) =>
    parseWith(s.CompatibilityComponent, (r.params as { component: string }).component);
  app.put(`${base}/compatibility/:component`, configure, async (r) =>
    settings.saveCompatibility(
      db,
      contextOf(r),
      componentOf(r),
      parseWith(s.CompatibilitySchema, r.body),
    ),
  );
  app.delete(`${base}/compatibility/:component`, configure, async (r) =>
    settings.saveCompatibility(db, contextOf(r), componentOf(r), null),
  );

  // Poches
  app.get(`${base}/units`, work, async (r) => ({
    units: await units.listUnits(db, parseWith(s.UnitListSchema, r.query).state),
  }));
  app.post(`${base}/units`, work, async (r, reply) =>
    reply
      .status(201)
      .send(await units.receiveUnit(db, contextOf(r), parseWith(s.UnitSchema, r.body))),
  );
  app.put(`${base}/units/:id`, work, async (r) =>
    units.correctUnit(db, contextOf(r), idOf(r), parseWith(s.UnitSchema, r.body)),
  );
  app.post(`${base}/units/:id/qualify`, release, async (r) =>
    units.qualifyUnit(db, contextOf(r), idOf(r)),
  );
  app.post(`${base}/units/:id/discard`, work, async (r) =>
    units.discardUnit(db, contextOf(r), idOf(r), parseWith(s.ReasonSchema, r.body).reason),
  );
  app.post(`${base}/units/:id/return`, work, async (r) =>
    units.returnUnit(db, contextOf(r), idOf(r), parseWith(s.ReasonSchema, r.body).reason),
  );
  app.post(`${base}/donation-tests`, work, async (r, reply) =>
    reply
      .status(201)
      .send(
        await units.recordDonationTest(db, contextOf(r), parseWith(s.DonationTestSchema, r.body)),
      ),
  );
  app.post(`${base}/donation-tests/:id/void`, release, async (r) =>
    units.voidDonationTest(db, contextOf(r), idOf(r), parseWith(s.ReasonSchema, r.body).reason),
  );
  app.get(`${base}/trace`, read, async (r) => ({
    units: await units.traceUnits(db, contextOf(r), parseWith(s.TraceSchema, r.query).q),
  }));

  // Rappel d'un don
  app.get(`${base}/recalls`, work, async (r) => ({
    recalls: await units.listRecalls(db, contextOf(r)),
  }));
  app.post(`${base}/recalls`, work, async (r, reply) => {
    const { donationNumber, reason } = parseWith(s.RecallSchema, r.body);
    return reply.status(201).send(await units.openRecall(db, contextOf(r), donationNumber, reason));
  });
  app.post(`${base}/recalls/:id/close`, release, async (r) =>
    units.closeRecall(db, contextOf(r), idOf(r), parseWith(s.RecallCloseSchema, r.body)),
  );

  // Patient
  app.get(`${base}/patients/:id`, read, async (r) => patientRecord(db, contextOf(r), idOf(r)));
  app.post(`${base}/patients/:id/groups`, work, async (r, reply) =>
    reply
      .status(201)
      .send(await addGroup(db, contextOf(r), idOf(r), parseWith(s.GroupSchema, r.body))),
  );
  app.post(`${base}/groups/:id/void`, release, async (r) =>
    voidGroup(db, contextOf(r), idOf(r), parseWith(s.ReasonSchema, r.body).reason),
  );

  // Demandes
  app.get(`${base}/requests`, read, async (r) => ({
    requests: await requests.requestRows(db, {
      open: parseWith(s.RequestListSchema, r.query).state === "open",
    }),
  }));
  app.post(`${base}/patients/:id/requests`, prescribe, async (r, reply) =>
    reply
      .status(201)
      .send(
        await requests.createRequest(db, contextOf(r), idOf(r), parseWith(s.RequestSchema, r.body)),
      ),
  );
  app.get(`${base}/requests/:id`, read, async (r) =>
    requests.requestDetail(db, contextOf(r), idOf(r)),
  );
  app.get(`${base}/requests/:id/candidates`, work, async (r) => requests.candidates(db, idOf(r)));
  app.post(`${base}/requests/:id/vital`, prescribe, async (r) =>
    requests.decideVital(db, contextOf(r), idOf(r), parseWith(s.VitalSchema, r.body).vitalReason),
  );
  app.post(`${base}/requests/:id/cancel`, prescribe, async (r) =>
    requests.cancelRequest(db, contextOf(r), idOf(r), parseWith(s.ReasonSchema, r.body).reason),
  );
  app.post(`${base}/requests/:id/unblock`, release, async (r) =>
    requests.unblockRequest(db, contextOf(r), idOf(r), parseWith(s.ReasonSchema, r.body).reason),
  );
  app.post(`${base}/requests/:id/units`, work, async (r, reply) =>
    reply
      .status(201)
      .send(
        await requests.reserveUnit(
          db,
          contextOf(r),
          idOf(r),
          parseWith(s.ReserveSchema, r.body).unitId,
        ),
      ),
  );
  app.post(`${base}/requests/:id/units/:unitId/release`, work, async (r) =>
    requests.releaseUnit(
      db,
      contextOf(r),
      idOf(r),
      idOf(r, "unitId"),
      parseWith(s.ReasonSchema, r.body).reason,
    ),
  );
  app.post(`${base}/requests/:id/units/:unitId/issue`, work, async (r) =>
    requests.issueUnit(
      db,
      contextOf(r),
      idOf(r),
      idOf(r, "unitId"),
      parseWith(s.IssueSchema, r.body).issuedTo,
    ),
  );
  app.post(`${base}/requests/:id/crossmatches`, work, async (r, reply) =>
    reply
      .status(201)
      .send(
        await requests.recordCrossmatch(
          db,
          contextOf(r),
          idOf(r),
          parseWith(s.CrossmatchSchema, r.body),
        ),
      ),
  );
  app.post(`${base}/crossmatches/:id/void`, release, async (r) =>
    requests.voidCrossmatch(db, contextOf(r), idOf(r), parseWith(s.ReasonSchema, r.body).reason),
  );

  // Au lit
  app.get(`${base}/bedside`, transfuse, async () => bedside.bedsideBoard(db));
  app.post(`${base}/bedside/check`, transfuse, async (r, reply) =>
    reply
      .status(201)
      .send(await bedside.firstCheck(db, contextOf(r), parseWith(s.ScanSchema, r.body))),
  );
  app.post(`${base}/transfusions/:id/confirm`, transfuse, async (r) =>
    bedside.secondCheck(db, contextOf(r), idOf(r), parseWith(s.ScanSchema, r.body)),
  );
  app.post(`${base}/transfusions/:id/cancel`, transfuse, async (r) =>
    bedside.cancelCheck(db, contextOf(r), idOf(r), parseWith(s.ReasonSchema, r.body).reason),
  );
  app.post(`${base}/transfusions/:id/notes`, transfuse, async (r, reply) =>
    reply
      .status(201)
      .send(await bedside.addNote(db, contextOf(r), idOf(r), parseWith(s.NoteSchema, r.body).note)),
  );
  app.post(`${base}/transfusions/:id/end`, transfuse, async (r) =>
    bedside.endTransfusion(db, contextOf(r), idOf(r), parseWith(s.EndSchema, r.body)),
  );
  app.post(`${base}/transfusions/:id/reactions`, transfuse, async (r, reply) =>
    reply
      .status(201)
      .send(
        await bedside.reportReaction(
          db,
          contextOf(r),
          idOf(r),
          parseWith(s.ReactionSchema, r.body),
        ),
      ),
  );
}
