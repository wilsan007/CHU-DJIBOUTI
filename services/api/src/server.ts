import { buildApp } from "./app.ts";
import { createTokenVerifier, remoteKeys } from "./auth/jwt.ts";
import { loadConfig } from "./config.ts";
import { allConsumers } from "./consumers.ts";
import { createPool } from "./db.ts";
import { Dispatcher } from "./events/dispatcher.ts";
import { keycloakDirectory } from "./modules/admin/directory.ts";
import { escalateOverdue } from "./modules/lab/service.ts";
import { pacsConfigFromEnv, syncStudies, syncWorklists } from "./modules/imaging/pacs.ts";
import { portalConfigFromEnv } from "./modules/portal/service.ts";
import { every } from "./common/periodic.ts";
import { Metrics } from "./metrics.ts";
import { purgeIdempotencyKeys } from "./idempotency.ts";
import { refuseTarget } from "./migration-target.ts";
import { detectUnusualReading } from "./modules/security/alerts.ts";
import { isProduction, productionProblems } from "./production.ts";
import { fhirConfigFromEnv } from "./modules/fhir/config.ts";
import { providerFromEnv } from "./common/sms.ts";
import { sendDueReminders, type NotificationProvider } from "./modules/appointments/reminders.ts";

const config = loadConfig();
// `make api` lit le fichier `.env` : il ne doit pas ouvrir la base en ligne sans que la personne l'ait demandé.
const refusal = refuseTarget(config.DATABASE_URL, process.env);
if (refusal) {
  console.error(refusal);
  process.exit(1);
}
const problems = productionProblems(process.env);
if (problems.length > 0) {
  console.error(`Démarrage refusé en production :\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  process.exit(1);
}
const db = createPool(config.DATABASE_URL, config.DB_POOL_MAX, {
  connectMs: config.DB_CONNECT_TIMEOUT_MS,
  queryMs: config.DB_QUERY_TIMEOUT_MS,
});
const pacs = pacsConfigFromEnv(process.env);
// Rappels de rendez-vous et codes du portail patient : passerelle SMS HTTP configurable (SMS_GATEWAY_URL…) ; sans
// configuration, les messages sont seulement écrits dans le journal du service (aucun envoi réel). WhatsApp s'ajoutera
// comme second fournisseur. ATTENTION : sans passerelle, les codes de connexion apparaissent dans le journal.
// `app` n'existe pas encore : la fermeture ne sera appelée qu'après sa création.
let appLog: (m: string) => void = () => {};
const provider: NotificationProvider = providerFromEnv(process.env, (m) => appLog(m));
const metrics = new Metrics();
const app = await buildApp({
  db,
  metrics,
  pacs,
  portal: portalConfigFromEnv(process.env, provider),
  fhir: fhirConfigFromEnv(process.env),
  ...(process.env.TRUST_PROXY
    ? { trustProxy: process.env.TRUST_PROXY === "true" ? true : process.env.TRUST_PROXY }
    : {}),
  verifier: createTokenVerifier({
    issuer: config.AUTH_ISSUER,
    audience: config.AUTH_AUDIENCE,
    keys: remoteKeys(config.AUTH_JWKS_URL),
    refuseTestAccounts: isProduction(process.env),
  }),
  logger: config.LOG_LEVEL !== "silent",
  // Gestion des comptes par Keycloak : facultative (sans elle, seule la désactivation locale est possible).
  directory:
    process.env.KEYCLOAK_ADMIN_URL && process.env.KEYCLOAK_ADMIN_CLIENT_SECRET
      ? keycloakDirectory({
          baseUrl: process.env.KEYCLOAK_ADMIN_URL,
          realm: process.env.KEYCLOAK_REALM ?? "chu",
          clientId: process.env.KEYCLOAK_ADMIN_CLIENT_ID ?? "chu-admin-api",
          clientSecret: process.env.KEYCLOAK_ADMIN_CLIENT_SECRET,
        })
      : null,
});

// Le distributeur fait circuler les événements entre modules (ordonnance, paiement, ticket...).
const dispatchMs = Number(process.env.DISPATCH_INTERVAL_MS ?? 500);
const dispatching = metrics.task("evenements", dispatchMs);
const dispatcher = new Dispatcher({
  db,
  consumers: allConsumers(),
  onPass: dispatching.success,
  onError: (consumer, error) => {
    dispatching.failure();
    app.log.error({ consumer, err: error }, "échec d'un consommateur d'événements");
  },
  onDead: (info) => app.log.error(info, "ALERTE : événement abandonné, intervention nécessaire"),
});
dispatcher.start(dispatchMs);

appLog = (m) => app.log.info(m);
/** Tâche périodique suivie par la supervision : le nom apparaît dans l'alerte si elle s'arrête. */
const job = (name: string, intervalMs: number, run: () => Promise<unknown>, message: string) => {
  const followed = metrics.task(name, intervalMs);
  return every(
    intervalMs,
    async () => {
      await run();
      followed.success();
    },
    (error) => {
      followed.failure();
      app.log.error({ err: error }, message);
    },
  );
};
const jobs = [
  // Réponses conservées pour l'idempotence : elles contiennent des données de santé, purgées après 48 heures.
  job(
    "purge",
    3_600_000,
    () => purgeIdempotencyKeys(db),
    "échec de la purge des clés d'idempotence",
  ),
  job(
    "rappels",
    Number(process.env.REMINDER_INTERVAL_MS ?? 60_000),
    () => sendDueReminders(db, provider),
    "échec de l'envoi des rappels",
  ),
  // Valeurs critiques non acquittées : escalade vers le responsable désigné par le biologiste.
  job(
    "escalades",
    Number(process.env.ESCALATION_INTERVAL_MS ?? 60_000),
    () => escalateOverdue(db),
    "échec de l'escalade des valeurs critiques",
  ),
  // Nombre inhabituel de dossiers ouverts par une même personne. Réglage vide (.env.example copié) : valeur par défaut.
  job(
    "securite",
    Number(process.env.SECURITY_SCAN_INTERVAL_MS || 300_000),
    () =>
      detectUnusualReading(db, (alert) =>
        app.log.warn(
          alert,
          "ALERTE : lecture inhabituelle de dossiers, à regarder dans l'écran Sécurité",
        ),
      ),
    "échec de la surveillance des lectures",
  ),
];
// Serveur d'images DICOM (Orthanc), s'il est configuré : listes de travail pour les appareils, études rattachées aux examens.
if (pacs)
  jobs.push(
    job(
      "images",
      Number(process.env.PACS_SYNC_INTERVAL_MS ?? 15_000),
      async () => {
        await syncWorklists(db, pacs);
        await syncStudies(db, pacs);
      },
      "synchronisation du serveur d'images",
    ),
  );

/**
 * Arrêt propre : plus de nouvelles requêtes, celles en cours se terminent, le travail de fond finit son passage, puis la
 * base est fermée. Après le délai, le processus s'arrête quand même (les transactions ouvertes sont annulées par la base).
 */
let stopping = false;
const stop = async (signal: string) => {
  if (stopping) return;
  stopping = true;
  app.log.info({ signal }, "arrêt demandé");
  setTimeout(() => {
    app.log.error("arrêt forcé : le travail en cours n'a pas fini à temps");
    process.exit(1);
  }, config.SHUTDOWN_TIMEOUT_MS).unref();
  try {
    await app.close();
    await Promise.all([dispatcher.stop(), ...jobs.map((j) => j.stop())]);
    await db.end();
    process.exit(0);
  } catch (error) {
    app.log.error({ err: error }, "erreur pendant l'arrêt");
    process.exit(1);
  }
};
process.on("SIGTERM", () => void stop("SIGTERM"));
process.on("SIGINT", () => void stop("SIGINT"));

await app.listen({ port: config.PORT, host: config.HOST });
