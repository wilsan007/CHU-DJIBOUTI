import assert from "node:assert/strict";
import { test } from "node:test";
import { remoteKeys } from "../src/auth/jwt.ts";
import { allocate } from "../src/common/money.ts";
import { loadConfig } from "../src/config.ts";
import { pacsConfigFromEnv } from "../src/modules/imaging/pacs.ts";
import { portalConfigFromEnv } from "../src/modules/portal/service.ts";

const COMPLETE = {
  DATABASE_URL: "postgres://chu_app:x@localhost/chu",
  AUTH_ISSUER: "https://connexion.exemple.org/realms/chu",
  AUTH_AUDIENCE: "chu-api",
  AUTH_JWKS_URL: "https://connexion.exemple.org/certs",
};

test("configuration : valeurs par défaut, et textes de l'environnement convertis en nombres", () => {
  const config = loadConfig({ ...COMPLETE, DB_POOL_MAX: "25" });
  assert.equal(config.PORT, 3000);
  assert.equal(config.LOG_LEVEL, "info");
  assert.equal(config.DB_POOL_MAX, 25);
});

test("configuration incomplète : toutes les variables fautives sont nommées en une fois", () => {
  assert.throws(
    () => loadConfig({ ...COMPLETE, AUTH_ISSUER: "pas-une-adresse", PORT: "0", DATABASE_URL: "" }),
    (error: Error) =>
      ["AUTH_ISSUER", "PORT", "DATABASE_URL"].every((n) => error.message.includes(n)),
  );
});

test("serveur d'images : facultatif, mais jamais configuré à moitié", () => {
  assert.equal(pacsConfigFromEnv({}), null);
  assert.throws(() => pacsConfigFromEnv({ ORTHANC_URL: "http://orthanc" }), /ORTHANC_USER/);
  assert.deepEqual(
    pacsConfigFromEnv({
      ORTHANC_URL: "http://orthanc:8042/",
      ORTHANC_USER: "chu",
      ORTHANC_PASSWORD: "essai",
      IMAGING_WORKLIST_DIR: "/listes",
    }),
    {
      url: "http://orthanc:8042",
      user: "chu",
      password: "essai",
      worklistDir: "/listes",
      stationAet: "RADIO1",
    },
  );
});

test("espace patient : désactivé sans clé, refusé avec une clé trop courte", () => {
  const provider = { name: "essai", send: async () => {} } as unknown as Parameters<
    typeof portalConfigFromEnv
  >[1];
  assert.equal(portalConfigFromEnv({}, provider).secret, null);
  assert.equal(portalConfigFromEnv({}, provider).resultDelayHours, 24);
  assert.throws(() => portalConfigFromEnv({ PORTAL_JWT_SECRET: "court" }, provider), /32/);
  const config = portalConfigFromEnv(
    { PORTAL_JWT_SECRET: "x".repeat(32), PORTAL_RESULT_DELAY_HOURS: "0" },
    provider,
  );
  assert.equal(config.secret?.length, 32);
  assert.equal(config.resultDelayHours, 0);
});

test("répartition d'un montant sans aucun poids : tout sur la première part, rien de perdu", () => {
  assert.deepEqual(allocate(1000, [0, 0, 0]), [1000, 0, 0]);
  assert.deepEqual(allocate(1000, []), []);
});

test("clés de signature : l'adresse doit être valable", () => {
  assert.equal(typeof remoteKeys("https://connexion.exemple.org/certs"), "function");
  assert.throws(() => remoteKeys("pas-une-adresse"));
});
