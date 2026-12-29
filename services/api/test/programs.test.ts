import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";

/* Les programmes lancés en ligne de commande, comme en exploitation : préparation, migration, service. */
let empty: TestDatabase;
let ready: TestDatabase;
before(async () => {
  [empty, ready] = await Promise.all([
    createTestDatabase({ migrate: false }),
    createTestDatabase(),
  ]);
});
after(() => Promise.all([empty.drop(), ready.drop()]));

/** Environnement réduit : une variable du poste ne doit rien changer. La mesure de couverture est transmise. */
const environment = (extra: Record<string, string>): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH,
  ...(process.env.NODE_V8_COVERAGE ? { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE } : {}),
  ...extra,
});
function launch(program: string, extra: Record<string, string>) {
  const child: ChildProcess = spawn(
    process.execPath,
    [fileURLToPath(new URL(`../src/${program}.ts`, import.meta.url))],
    { env: environment(extra), stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  child.stdout?.on("data", (d) => (output += d));
  child.stderr?.on("data", (d) => (output += d));
  const end = new Promise<number | null>((r) => child.on("close", (code) => r(code)));
  return { child, end, output: () => output };
}
const run = async (program: string, extra: Record<string, string>) => {
  const p = launch(program, extra);
  return { code: await p.end, output: p.output() };
};
const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const a = s.address();
      s.close(() => resolve(typeof a === "object" && a ? a.port : 0));
    });
  });

const REMOTE = "postgres://chu:motdepasse@base.exemple.org/chu";

test("préparation et migration : variables manquantes ou base distante, refus sans rien toucher", async () => {
  const [bootstrap, migrate, remote] = await Promise.all([
    run("bootstrap-cli", {}),
    run("migrate-cli", {}),
    run("migrate-cli", { DATABASE_MIGRATOR_URL: REMOTE }),
  ]);
  assert.equal(bootstrap.code, 1);
  assert.match(bootstrap.output, /DATABASE_ADMIN_URL/);
  assert.equal(migrate.code, 1);
  assert.match(migrate.output, /DATABASE_MIGRATOR_URL est obligatoire/);
  assert.equal(remote.code, 1);
  assert.match(remote.output, /base\.exemple\.org/);
  assert.doesNotMatch(remote.output, /motdepasse/);
});

test("migration : appliquée une fois, sans effet la seconde", async () => {
  const first = await run("migrate-cli", { DATABASE_MIGRATOR_URL: empty.ownerUrl });
  assert.equal(first.code, 0, first.output);
  assert.match(first.output, /Migrations appliquées : 0001/);
  const second = await run("migrate-cli", { DATABASE_MIGRATOR_URL: empty.ownerUrl });
  assert.match(second.output, /Migrations appliquées : aucune/);
});

const service = (port: number, url: string) => ({
  PORT: String(port),
  HOST: "127.0.0.1",
  DATABASE_URL: url,
  AUTH_ISSUER: "http://127.0.0.1:1/realms/chu",
  AUTH_AUDIENCE: "chu-api",
  AUTH_JWKS_URL: "http://127.0.0.1:1/certs",
});

test("service : démarre, répond, travaille en fond, puis s'arrête proprement", async () => {
  const port = await freePort();
  const p = launch("server", {
    ...service(port, ready.appUrl),
    TRUST_PROXY: "true",
    KEYCLOAK_ADMIN_URL: "http://127.0.0.1:1",
    KEYCLOAK_ADMIN_CLIENT_SECRET: "essai",
    ORTHANC_URL: "http://127.0.0.1:1",
    ORTHANC_USER: "essai",
    ORTHANC_PASSWORD: "essai",
    IMAGING_WORKLIST_DIR: "/dossier/absent",
    DISPATCH_INTERVAL_MS: "20",
    REMINDER_INTERVAL_MS: "20",
    ESCALATION_INTERVAL_MS: "20",
    SECURITY_SCAN_INTERVAL_MS: "20",
    PACS_SYNC_INTERVAL_MS: "20",
  });
  try {
    let health: Response | null = null;
    for (let i = 0; i < 100 && !health?.ok; i += 1) {
      health = await fetch(`http://127.0.0.1:${port}/health`).catch(() => null);
      if (!health?.ok) await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(health?.status, 200, p.output());
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/me`)).status, 401);
    // Quelques passages du travail de fond, avec un annuaire et un serveur d'images muets : le service répond toujours.
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);
  } finally {
    p.child.kill("SIGTERM");
  }
  assert.equal(await p.end, 0, p.output());
  assert.match(p.output(), /arrêt demandé/);
});

test("service : refuse une base distante, et tout réglage d'essai en production", async () => {
  const [remote, production, incomplete] = await Promise.all([
    run("server", service(3999, REMOTE)),
    run("server", { ...service(3999, ready.appUrl), CHU_ENV: "prod" }),
    run("server", {}),
  ]);
  assert.equal(remote.code, 1);
  assert.match(remote.output, /Base distante/);
  assert.equal(production.code, 1);
  assert.match(production.output, /Démarrage refusé en production[\s\S]*https/);
  assert.notEqual(incomplete.code, 0);
  assert.match(incomplete.output, /Configuration invalide/);
});
