import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RequestContext } from "./audit/audit.ts";
import { withTransaction, type Db } from "./db.ts";
import { DomainError } from "./errors.ts";
import { contextOf, parseWith, requirePermission } from "./http.ts";
import { consultationSummaries } from "./modules/clinical/service.ts";
import { currentStays } from "./modules/hospitalization/service.ts";
import { relatedPatientIds } from "./modules/identity/interface.ts";
import { MergeSchema, type MergeInput } from "./modules/identity/schemas.ts";
import { getPatient, mergePatientsIn } from "./modules/identity/service.ts";
import type { Patient } from "./modules/identity/types.ts";
import { listOrders } from "./modules/orders/service.ts";
import { prescriptionSummaries } from "./modules/prescriptions/service.ts";

/**
 * Fusion de deux dossiers (F1-4) : elle a besoin de plusieurs modules, chacun par son interface. Des nombres et des dates
 * seulement : la personne qui fusionne n'a pas à lire le contenu médical.
 */
interface FileOverview extends Patient {
  consultations: number;
  prescriptions: number;
  orders: number;
  lastActivity: string | null;
  inBed: boolean;
}

async function overview(db: Db, ctx: RequestContext, ref: string): Promise<FileOverview> {
  const patient = await getPatient(db, ctx, ref); // suit les fusions et trace la lecture
  return withTransaction(db, async (tx) => {
    const ids = await relatedPatientIds(tx, patient.id);
    const consultations = await consultationSummaries(tx, ids);
    const prescriptions = await prescriptionSummaries(tx, ids);
    const orders = await listOrders(tx, { patientId: patient.id, limit: 200 });
    const dates = [
      ...consultations.map((c) => c.date),
      ...prescriptions.map((p) => p.signedAt),
      ...orders.map((o) => o.placedAt),
    ].sort();
    return {
      ...patient,
      consultations: consultations.length,
      prescriptions: prescriptions.length,
      orders: orders.length,
      lastActivity: dates.at(-1) ?? null,
      inBed: (await currentStays(tx, ids)).length > 0,
    };
  });
}

async function mergeFiles(db: Db, ctx: RequestContext, input: MergeInput): Promise<Patient> {
  return withTransaction(db, async (tx) => {
    const inBed = async (id: string): Promise<boolean> =>
      (await currentStays(tx, await relatedPatientIds(tx, id))).length > 0;
    // Une personne n'occupe pas deux lits : soit ce sont deux patients, soit un séjour doit d'abord être terminé.
    if (
      input.survivorId !== input.mergedId &&
      (await inBed(input.survivorId)) &&
      (await inBed(input.mergedId))
    )
      throw new DomainError(
        "both_in_bed",
        "Ces deux dossiers ont chacun un séjour en cours. Vérifiez qu'il s'agit d'une seule personne, puis terminez l'un des séjours.",
        409,
      );
    return mergePatientsIn(tx, ctx, input);
  });
}

const CompareSchema = z.object({
  a: z.string().trim().min(1).max(64),
  b: z.string().trim().min(1).max(64),
});

export async function registerPatientFileRoutes(app: FastifyInstance, db: Db): Promise<void> {
  app.get(
    "/api/patients/compare",
    { preHandler: requirePermission("patient:merge") },
    async (request) => {
      const { a, b } = parseWith(CompareSchema, request.query);
      const ctx = contextOf(request);
      return { patients: [await overview(db, ctx, a), await overview(db, ctx, b)] };
    },
  );

  // F1-4 : fusion, administration seulement.
  app.post(
    "/api/patients/merge",
    { preHandler: requirePermission("patient:merge") },
    async (request) => mergeFiles(db, contextOf(request), parseWith(MergeSchema, request.body)),
  );
}
