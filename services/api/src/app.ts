import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { InvalidTokenError, type TokenVerifier } from "./auth/jwt.ts";
import { can, PERMISSIONS } from "./auth/permissions.ts";
import type { Db } from "./db.ts";
import { DomainError } from "./errors.ts";
import { databaseFailure, requestFailure } from "./failures.ts";
import { Metrics, registerMetrics } from "./metrics.ts";
import { registerEtag } from "./etag.ts";
import { registerIdempotency } from "./idempotency.ts";
import { registerAppointmentRoutes } from "./modules/appointments/routes.ts";
import { registerHistoryRoutes } from "./history.ts";
import { registerPatientFileRoutes } from "./patient-files.ts";
import { registerClinicalRoutes } from "./modules/clinical/routes.ts";
import { registerFormRoutes } from "./modules/clinical/form-routes.ts";
import type { UserDirectory } from "./modules/admin/directory.ts";
import { registerAssetRoutes } from "./modules/assets/routes.ts";
import { registerNursingRoutes } from "./modules/nursing/routes.ts";
import { registerIcuRoutes } from "./modules/nursing/icu-routes.ts";
import { registerIcuCatalogRoutes } from "./modules/catalog/icu-routes.ts";
import { registerEmergencyRoutes } from "./modules/emergency/routes.ts";
import { registerMaternityRoutes } from "./modules/maternity/routes.ts";
import { registerChildHealthRoutes } from "./modules/childhealth/routes.ts";
import { registerVaccinationRoutes } from "./modules/vaccination/routes.ts";
import { registerInpatientRoutes } from "./modules/inpatient/routes.ts";
import { registerTheatreRoutes } from "./modules/theatre/routes.ts";
import { registerSterilizationRoutes } from "./modules/sterilization/routes.ts";
import { registerRehabRoutes } from "./modules/rehab/routes.ts";
import { registerMealRoutes } from "./modules/meals/routes.ts";
import { registerAdminRoutes } from "./modules/admin/routes.ts";
import { checkAccount } from "./modules/admin/service.ts";
import { registerDashboardRoutes } from "./modules/dashboard/routes.ts";
import { registerHospitalizationRoutes } from "./modules/hospitalization/routes.ts";
import type { PacsConfig } from "./modules/imaging/pacs.ts";
import { registerPortalRoutes } from "./modules/portal/routes.ts";
import type { PortalConfig } from "./modules/portal/service.ts";
import { registerImagingRoutes } from "./modules/imaging/routes.ts";
import { agentName } from "./modules/staff/engagements.ts";
import { registerStaffRoutes } from "./modules/staff/routes.ts";
import { registerStockRoutes } from "./modules/stock/routes.ts";
import { registerLabRoutes } from "./modules/lab/routes.ts";
import { registerPharmacyRoutes } from "./modules/pharmacy/routes.ts";
import { registerPrescriptionRoutes } from "./modules/prescriptions/routes.ts";
import { registerAmbulanceRoutes } from "./modules/ambulance/routes.ts";
import { registerBiomedicalRoutes } from "./modules/biomedical/routes.ts";
import { registerAuditRoutes } from "./modules/audit/routes.ts";
import { registerQualityRoutes } from "./modules/quality/routes.ts";
import { registerMortuaryRoutes } from "./modules/mortuary/routes.ts";
import { registerBloodRoutes } from "./modules/blood/routes.ts";
import { registerSecurityRoutes } from "./modules/security/routes.ts";
import { registerSessionRoutes } from "./modules/sessions/routes.ts";
import { registerClaimRoutes } from "./modules/billing/claims-routes.ts";
import { registerDebtRoutes } from "./modules/billing/debts-routes.ts";
import { registerBillingRoutes } from "./modules/billing/routes.ts";
import { registerCatalogRoutes } from "./modules/catalog/routes.ts";
import { registerIdentityRoutes } from "./modules/identity/routes.ts";
import { registerOrderRoutes } from "./modules/orders/routes.ts";
import type { FhirConfig } from "./modules/fhir/config.ts";
import { registerFhirRoutes } from "./modules/fhir/routes.ts";
import { registerDowntimeRoutes } from "./modules/downtime/routes.ts";

export interface AppDeps {
  db: Db;
  verifier: TokenVerifier;
  /** Annuaire des comptes (Keycloak) ; absent : la création de comptes est refusée, la désactivation reste locale. */
  directory?: UserDirectory | null;
  logger?: boolean;
  /** Mesures partagées avec les tâches de fond ; absentes : l'application crée les siennes. */
  metrics?: Metrics;
  /** Serveur d'images DICOM (Orthanc) ; absent ou null : les routes d'images DICOM répondent « non configuré ». */
  pacs?: PacsConfig | null;
  /** Portail patient (code par SMS) ; absent : les routes `/api/portal/` ne sont pas ouvertes. */
  portal?: PortalConfig | null;
  /** Export FHIR en lecture ; absent : les routes `/api/fhir/` n'existent pas. */
  fhir?: FhirConfig | null;
  /**
   * Mandataire de confiance (Nginx) : l'adresse du client vient alors de X-Forwarded-For. Sans cela, derrière Nginx, tous
   * les patients partageraient l'adresse du mandataire et les limites par adresse du portail seraient communes.
   * Ne l'activer que si l'API n'est joignable QUE par le mandataire (sinon l'en-tête peut être falsifié).
   */
  trustProxy?: boolean | string;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: deps.logger ?? false,
    genReqId: () => randomUUID(),
    ...(deps.trustProxy !== undefined ? { trustProxy: deps.trustProxy } : {}),
  });
  app.decorateRequest("user", null);
  app.decorateRequest("requestId", "");

  app.addHook("onRequest", async (request, reply) => {
    request.requestId = request.id;
    void reply.header("x-request-id", request.id);
    if (!request.url.startsWith("/api/")) return;
    // Portail patient : son authentification (code par SMS, session de patient) est faite par ses propres routes.
    if (request.url.startsWith("/api/portal/")) return;
    const header = request.headers.authorization;
    if (!header?.startsWith("Bearer ")) {
      throw new DomainError("unauthenticated", "Connectez-vous pour continuer.", 401);
    }
    try {
      request.user = await deps.verifier(header.slice("Bearer ".length));
      await checkAccount(deps.db, request.user);
      // Les actes se signent du nom de l'agent ; l'identifiant de connexion ne sert que si le compte n'a pas de fiche.
      const name = await agentName(deps.db, request.user.id);
      if (name) request.user = { ...request.user, name };
    } catch (error) {
      if (error instanceof InvalidTokenError) {
        throw new DomainError(
          "unauthenticated",
          "Session invalide ou expirée. Reconnectez-vous.",
          401,
        );
      }
      throw error;
    }
  });

  registerMetrics(app, deps.db, deps.metrics ?? new Metrics());
  registerIdempotency(app, deps.db);
  registerEtag(app);

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof DomainError) {
      const wait = (error.details as { retryAfter?: number } | undefined)?.retryAfter;
      if (error.status === 429 && wait) void reply.header("retry-after", String(wait));
      return reply.status(error.status).send({
        error: { code: error.code, message: error.message, details: error.details },
      });
    }
    if (error instanceof ZodError) {
      return reply.status(400).send({
        error: { code: "validation_error", message: "Les données envoyées sont invalides." },
      });
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.status(status).send({
        error: { code: "bad_request", message: requestFailure(status) },
      });
    }
    const known = databaseFailure(error);
    if (known) {
      // Journalisé : un refus répété de la base signale un contrôle manquant dans un module.
      request.log[known.status === 503 ? "error" : "warn"]({ err: error }, "refus de la base");
      if (known.status === 503) void reply.header("retry-after", "2");
      return reply.status(known.status).send({
        error: { code: known.code, message: known.message, requestId: request.requestId },
      });
    }
    request.log.error(error);
    if (process.env.CHU_DEBUG_ERRORS) console.error(error);
    // Aucun détail technique pour l'utilisateur ; l'identifiant de requête permet de retrouver le journal.
    return reply.status(500).send({
      error: {
        code: "internal_error",
        message: "Une erreur s'est produite. Vos saisies sont conservées, vous pouvez réessayer.",
        requestId: request.requestId,
      },
    });
  });

  app.setNotFoundHandler((_request, reply) =>
    reply.status(404).send({ error: { code: "not_found", message: "Adresse inconnue." } }),
  );

  app.get("/health", async (_request, reply) => {
    try {
      await deps.db.query("select 1");
      return { status: "ok", db: "ok" };
    } catch {
      return reply.status(503).send({ status: "degraded", db: "unavailable" });
    }
  });

  // Qui suis-je : le portail adapte ses écrans aux droits de la personne connectée.
  app.get("/api/me", async (request) => {
    const user = request.user;
    if (!user) throw new DomainError("unauthenticated", "Connectez-vous pour continuer.", 401);
    const permissions = PERMISSIONS.filter((p) => can(user.roles, p));
    return { id: user.id, name: user.name, roles: user.roles, permissions };
  });

  await registerIdentityRoutes(app, deps.db);
  await registerCatalogRoutes(app, deps.db);
  await registerBillingRoutes(app, deps.db);
  await registerClaimRoutes(app, deps.db);
  await registerDebtRoutes(app, deps.db);
  await registerBiomedicalRoutes(app, deps.db);
  await registerAmbulanceRoutes(app, deps.db);
  await registerQualityRoutes(app, deps.db);
  await registerMortuaryRoutes(app, deps.db);
  await registerBloodRoutes(app, deps.db);
  await registerSecurityRoutes(app, deps.db);
  await registerAuditRoutes(app, deps.db);
  await registerSessionRoutes(app, deps.db);
  await registerOrderRoutes(app, deps.db);
  await registerAppointmentRoutes(app, deps.db);
  await registerClinicalRoutes(app, deps.db);
  await registerFormRoutes(app, deps.db);
  await registerPrescriptionRoutes(app, deps.db);
  await registerPharmacyRoutes(app, deps.db);
  await registerStockRoutes(app, deps.db);
  await registerAssetRoutes(app, deps.db);
  await registerLabRoutes(app, deps.db);
  await registerImagingRoutes(app, deps.db, deps.pacs ?? null);
  if (deps.portal) await registerPortalRoutes(app, deps.db, deps.portal);
  await registerHospitalizationRoutes(app, deps.db);
  await registerNursingRoutes(app, deps.db);
  await registerIcuCatalogRoutes(app, deps.db);
  await registerIcuRoutes(app, deps.db);
  await registerEmergencyRoutes(app, deps.db);
  await registerMaternityRoutes(app, deps.db);
  await registerVaccinationRoutes(app, deps.db);
  await registerChildHealthRoutes(app, deps.db);
  await registerInpatientRoutes(app, deps.db);
  await registerTheatreRoutes(app, deps.db);
  await registerSterilizationRoutes(app, deps.db);
  await registerRehabRoutes(app, deps.db);
  await registerMealRoutes(app, deps.db);
  await registerAdminRoutes(app, deps.db, deps.directory ?? null);
  await registerStaffRoutes(app, deps.db, deps.directory ?? null);
  await registerDashboardRoutes(app, deps.db);
  await registerHistoryRoutes(app, deps.db);
  await registerPatientFileRoutes(app, deps.db);
  if (deps.fhir) await registerFhirRoutes(app, deps.db, deps.fhir);
  await registerDowntimeRoutes(app, deps.db);
  return app;
}
