import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, beforeEach, before, test } from "node:test";
import { keycloakDirectory, type UserDirectory } from "../src/modules/admin/directory.ts";

/* Keycloak simulé : seulement les adresses que l'annuaire utilise ; chaque appel est gardé. */
interface Call {
  method: string;
  path: string;
  auth: string | undefined;
  body: unknown;
}
let server: Server;
let base = "";
let calls: Call[] = [];
let failures = new Map<string, number>();
let expiresIn = 300;
let location: string | null = "http://kc/users/u-1";
let assigned: { id: string; name: string }[] = [];
let directory: UserDirectory;

const seen = () => calls.map((c) => `${c.method} ${c.path}`).filter((c) => !c.endsWith("/token"));

before(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const path = (req.url ?? "").replace(/^\/admin\/realms\/chu/, "");
      const method = req.method ?? "";
      const json = req.headers["content-type"] === "application/json" && raw !== "";
      calls.push({
        method,
        path,
        auth: req.headers.authorization,
        body: json ? JSON.parse(raw) : raw,
      });
      const send = (body?: unknown) => {
        res.setHeader("content-type", "application/json");
        res.end(body === undefined ? "" : JSON.stringify(body));
      };
      const failure = failures.get(`${method} ${path}`);
      if (failure) {
        res.statusCode = failure;
        return send({ error: "refus simulé" });
      }
      if (path.endsWith("/token")) return send({ access_token: "jeton", expires_in: expiresIn });
      if (method === "POST" && path === "/users") {
        res.statusCode = 201;
        if (location) res.setHeader("location", location);
        return send();
      }
      if (path.startsWith("/roles/")) {
        const name = decodeURIComponent(path.slice("/roles/".length));
        return send({ id: `role-${name}`, name });
      }
      if (method === "GET" && path === "/users/u-1")
        return send({ id: "u-1", username: "essai", email: "essai@exemple.org", enabled: true });
      if (method === "GET" && path.endsWith("/credentials"))
        return send([
          { id: "c-1", type: "password" },
          { id: "c-2", type: "otp" },
          { id: "c-3", type: "webauthn" },
        ]);
      if (method === "GET" && path.endsWith("/role-mappings/realm")) return send(assigned);
      res.statusCode = 204;
      send();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());
beforeEach((t) => {
  calls = [];
  failures = new Map();
  expiresIn = 300;
  location = "http://kc/users/u-1";
  assigned = [];
  directory = keycloakDirectory({
    baseUrl: base,
    realm: "chu",
    clientId: "chu-admin-api",
    clientSecret: "essai",
  });
  // Le détail technique part au journal du service : silencieux pendant les tests.
  if ("mock" in t) t.mock.method(console, "error", () => {});
});

const account = {
  username: "essai",
  email: "essai@exemple.org",
  temporaryPassword: "temporaire-essai",
  role: "doctor",
} as unknown as Parameters<UserDirectory["createUser"]>[0];

test("création : compte avec mot de passe temporaire, puis son rôle ; le jeton sert plusieurs fois", async () => {
  assert.deepEqual(await directory.createUser(account), { id: "u-1" });
  assert.deepEqual(seen(), [
    "POST /users",
    "GET /roles/doctor",
    "POST /users/u-1/role-mappings/realm",
  ]);
  const created = calls.find((c) => c.path === "/users")?.body as {
    credentials: { temporary: boolean }[];
  };
  assert.equal(created.credentials[0]?.temporary, true);
  assert.deepEqual(calls.at(-1)?.body, [{ id: "role-doctor", name: "doctor" }]);
  assert.equal(calls.at(-1)?.auth, "Bearer jeton");
  assert.equal(calls.filter((c) => c.path.endsWith("/token")).length, 1);
});

test("un jeton presque expiré est redemandé", async () => {
  expiresIn = 5;
  await directory.setEnabled("u-1", true);
  assert.equal(calls.filter((c) => c.path.endsWith("/token")).length, 2);
});

test("création : si le rôle est refusé, le compte à moitié fait est retiré", async () => {
  failures.set("POST /users/u-1/role-mappings/realm", 500);
  await assert.rejects(directory.createUser(account), { code: "directory_error", status: 502 });
  assert.equal(seen().at(-1), "DELETE /users/u-1");
});

test("création : sans identifiant dans la réponse, l'erreur est claire", async () => {
  location = null;
  await assert.rejects(directory.createUser(account), /identifiant du compte créé introuvable/);
});

test("désactivation : le reste de la fiche est conservé et les sessions sont coupées", async () => {
  await directory.setEnabled("u-1", false);
  assert.deepEqual(seen(), ["GET /users/u-1", "PUT /users/u-1", "POST /users/u-1/logout"]);
  assert.deepEqual(calls.find((c) => c.method === "PUT")?.body, {
    id: "u-1",
    username: "essai",
    email: "essai@exemple.org",
    enabled: false,
  });
});

test("réactivation : aucune session à couper", async () => {
  await directory.setEnabled("u-1", true);
  assert.deepEqual(seen(), ["GET /users/u-1", "PUT /users/u-1"]);
});

test("double authentification remise à zéro : le mot de passe n'est pas touché", async () => {
  assert.equal(await directory.resetSecondFactor("u-1"), 2);
  assert.deepEqual(
    seen().filter((c) => c.startsWith("DELETE")),
    ["DELETE /users/u-1/credentials/c-2", "DELETE /users/u-1/credentials/c-3"],
  );
  assert.equal(seen().at(-1), "POST /users/u-1/logout");
});

test("changement de rôle : l'ancien rôle du CHU part, les rôles de Keycloak restent", async () => {
  assigned = [
    { id: "r-1", name: "nurse" },
    { id: "r-2", name: "default-roles-chu" },
  ];
  await directory.setRole("u-1", "doctor", ["doctor", "nurse"]);
  const mapping = calls.filter((c) => c.path.endsWith("/role-mappings/realm"));
  assert.deepEqual(
    mapping.map((c) => [c.method, c.body]),
    [
      ["GET", ""],
      ["DELETE", [{ id: "r-1", name: "nurse" }]],
      ["POST", [{ id: "role-doctor", name: "doctor" }]],
    ],
  );
});

test("changement de rôle : rien à faire si le rôle est déjà le bon", async () => {
  assigned = [{ id: "r-1", name: "doctor" }];
  await directory.setRole("u-1", "doctor", ["doctor", "nurse"]);
  assert.deepEqual(seen(), ["GET /users/u-1/role-mappings/realm"]);
});

test("compte supprimé dans Keycloak, jeton refusé, annuaire muet : trois messages différents", async () => {
  failures.set("GET /users/u-1", 404);
  await assert.rejects(directory.setEnabled("u-1", false), {
    code: "account_not_in_directory",
    status: 409,
  });

  const refused = keycloakDirectory({
    baseUrl: `${base}/panne`,
    realm: "chu",
    clientId: "x",
    clientSecret: "x",
  });
  failures.set("POST /panne/realms/chu/protocol/openid-connect/token", 401);
  await assert.rejects(refused.setEnabled("u-1", false), /jeton refusé \(401\)/);

  const silent = keycloakDirectory({
    baseUrl: "http://127.0.0.1:1",
    realm: "chu",
    clientId: "x",
    clientSecret: "x",
  });
  await assert.rejects(silent.setEnabled("u-1", false), {
    code: "directory_unreachable",
    status: 502,
  });
});
