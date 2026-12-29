import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { harden, connect, useDefaultFlow } from "../src/keycloak.ts";
import { checkSite } from "../src/site.ts";

/* Keycloak d'essai mal réglé, et un site mal protégé. Le vrai Keycloak est éprouvé par le scénario double-authentification. */
let server: Server;
let base = "";
let calls: string[] = [];
const realm = {
  browserFlow: "browser",
  bruteForceProtected: false,
  registrationAllowed: true,
  sslRequired: "none",
  passwordPolicy: "length(8)",
  eventsEnabled: false,
  adminEventsEnabled: false,
};
const answers: Record<string, unknown> = {
  "": realm,
  "/authentication/flows": [{ id: "f-1", alias: "browser" }],
  "/roles?max=1000": [{ name: "admin" }],
  "/users?search=dev-&max=1000&briefRepresentation=true": [
    { id: "u-1", username: "dev-doctor", enabled: true },
    { id: "u-2", username: "vrai.dev-ops", enabled: true },
  ],
  "/clients?max=1000": [
    { id: "c-1", clientId: "chu-dev-cli", enabled: true, directAccessGrantsEnabled: true },
    { id: "c-2", clientId: "admin-cli", enabled: true, directAccessGrantsEnabled: true },
    { id: "c-3", clientId: "ancien", enabled: true, directAccessGrantsEnabled: true },
    {
      id: "c-4",
      clientId: "chu-web",
      enabled: true,
      directAccessGrantsEnabled: false,
      redirectUris: ["http://localhost:8080/*"],
    },
  ],
};
before(async () => {
  server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const url = req.url ?? "";
      res.setHeader("content-type", "application/json");
      if (url === "/realms/master/protocol/openid-connect/token")
        return res.end(JSON.stringify({ access_token: "jeton" }));
      if (url.startsWith("/refus/")) {
        res.statusCode = 401;
        return res.end("{}");
      }
      if (url.startsWith("/admin/realms/chu")) {
        const path = url.slice("/admin/realms/chu".length);
        calls.push(`${req.method} ${path}`);
        if (/\/roles\/[^/]+\/composites$/.test(path)) return res.end("[]");
        const found = answers[path];
        if (found === undefined) res.statusCode = 404;
        return res.end(JSON.stringify(found ?? { error: "absent" }));
      }
      return res.end("{}"); // site d'essai : tout est ouvert, sans en-tête de sécurité
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

const run = (args: string[], env: Record<string, string> = {}) =>
  new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL("../src/cli.ts", import.meta.url)), ...args],
      {
        env: {
          PATH: process.env.PATH,
          ...(process.env.NODE_V8_COVERAGE
            ? { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE }
            : {}),
          ...env,
        },
      },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code, out, err }));
  });
const access = () => ({
  KEYCLOAK_URL: `${base}/`,
  KEYCLOAK_ADMIN: "admin",
  KEYCLOAK_ADMIN_PASSWORD: "essai",
});

test("sans commande ou sans réglage : mode d'emploi, ou nom de la variable qui manque", async () => {
  const [usage, missing] = await Promise.all([run([]), run(["controler"])]);
  assert.equal(usage.code, 2);
  assert.match(usage.err, /Usage/);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /KEYCLOAK_URL est obligatoire/);
});

test("domaine : la version de production n'a aucun compte d'essai", async () => {
  const { code, out } = await run(["domaine", "https://portail.exemple.org"]);
  assert.equal(code, 0);
  assert.doesNotMatch(out, /"username": "dev-/);
  assert.match(out, /https:\/\/portail\.exemple\.org/);
});

test("contrôle d'un Keycloak mal réglé : chaque point est nommé, rien n'est modifié", async () => {
  calls = [];
  const { code, out } = await run(["controler"], access());
  assert.equal(code, 1, out);
  for (const text of [
    "le parcours n'existe pas",
    "dev-doctor",
    "il existe encore",
    "ancien",
    "http://localhost:8080/*",
    "inscription ouverte",
    "length(8)",
    "sslRequired = none",
  ])
    assert.ok(out.includes(text), `${text}\n${out}`);
  assert.doesNotMatch(out, /vrai\.dev-ops|: admin-cli/);
  assert.match(out, /point\(s\) à corriger/);
  assert.deepEqual(
    calls.filter((c) => !c.startsWith("GET")),
    [],
  );
});

test("connexion refusée ou réponse d'erreur : le message dit laquelle", async () => {
  const refused = connect({ url: `${base}/refus`, username: "x", password: "x" });
  await assert.rejects(refused.get("/roles"), /Connexion à Keycloak refusée \(401\)/);
  const kc = connect({ url: base, username: "x", password: "x" });
  await assert.rejects(kc.get("/inconnu"), /Keycloak GET \/inconnu : 404/);
  // Rôle à créer, puis introuvable : l'application s'arrête au lieu de continuer à moitié.
  await assert.rejects(harden(kc), /404/);
  calls = [];
  await useDefaultFlow(kc);
  assert.deepEqual(calls, ["PUT "]);
});

test("site mal protégé : pas de https, en-têtes absents, adresses internes et API ouvertes", async () => {
  const checks = await checkSite(base);
  const bad = (name: string) => checks.find((c) => c.name === name)?.detail ?? "";
  assert.equal(bad("Portail joignable en https"), "200");
  assert.match(bad("En-têtes de sécurité"), /content-security-policy/);
  assert.match(bad("Adresses internes cachées"), /\/metrics \(200\)/);
  assert.match(bad("API fermée sans connexion"), /répond/);
});
