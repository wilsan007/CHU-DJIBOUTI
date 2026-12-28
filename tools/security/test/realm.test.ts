import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  isTestAccount,
  productionRealm,
  SECOND_FACTOR_FOR,
  SECOND_FACTOR_ROLE,
  type Realm,
} from "../src/realm.ts";

const source = JSON.parse(
  readFileSync(new URL("../../../infra/keycloak/realm-chu.json", import.meta.url), "utf8"),
) as Realm;

test("domaine de production : ni compte ni client d'essai, comptes de service gardés, adresse du CHU seule", () => {
  const before = JSON.stringify(source);
  const realm = productionRealm(source, "https://sih.chu.example/");
  assert.equal(JSON.stringify(source), before, "l'original n'est pas modifié");
  const text = JSON.stringify(realm);
  assert.equal(/chu-dev-cli|"dev-|CHU_DEV_USER_PASSWORD|localhost/.test(text), false);
  assert.deepEqual(realm.users.map((u) => u.username).sort(), [
    "service-account-chu-admin-api",
    "service-account-chu-fhir-export",
    "service-account-chu-lab-bridge",
  ]);
  const web = realm.clients.find((c) => c.clientId === "chu-web");
  assert.deepEqual(web?.redirectUris, ["https://sih.chu.example/*"]);
  assert.deepEqual(web?.webOrigins, ["https://sih.chu.example"]);
});

test("adresse publique : https obligatoire, sans chemin", () => {
  for (const bad of ["http://sih.chu.example", "https://sih.chu.example/portail", "sih"])
    assert.throws(() => productionRealm(source, bad), bad);
});

test("le domaine livré exige déjà le second facteur pour les rôles sensibles, et des mots de passe longs", () => {
  for (const name of SECOND_FACTOR_FOR) {
    const role = source.roles.realm.find((r) => r.name === name);
    assert.deepEqual(role?.composites?.realm, [SECOND_FACTOR_ROLE], name);
  }
  const others = source.roles.realm.filter(
    (r) =>
      r.composites?.realm?.includes(SECOND_FACTOR_ROLE) &&
      !SECOND_FACTOR_FOR.some((n) => n === r.name),
  );
  assert.deepEqual(others, []);
  assert.match(source.passwordPolicy ?? "", /length\(12\)/);
});

test("compte d'essai : reconnu par son préfixe seulement", () => {
  assert.equal(isTestAccount("dev-doctor"), true);
  assert.equal(isTestAccount("DEV-admin"), true);
  assert.equal(isTestAccount("deva.exemple"), false);
});

test("export FHIR : client livré désactivé, sans secret dans le fichier, avec le seul rôle fhir", () => {
  const realm = productionRealm(source, "https://sih.chu.example");
  const client = realm.clients.find((c) => c.clientId === "chu-fhir-export") as unknown as Record<
    string,
    unknown
  >;
  assert.equal(client.enabled, false);
  assert.equal("secret" in client, false, "Keycloak en fabrique un à l'import");
  assert.equal(client.fullScopeAllowed, false);
  const withRole = (realm.users as { username: string; realmRoles?: string[] }[]).filter((u) =>
    u.realmRoles?.includes("fhir"),
  );
  assert.deepEqual(
    withRole.map((u) => [u.username, u.realmRoles]),
    [["service-account-chu-fhir-export", ["fhir"]]],
  );
  const scopes = realm.scopeMappings as { client?: string; roles: string[] }[];
  assert.deepEqual(
    scopes.filter((m) => m.roles.includes("fhir")).map((m) => m.client),
    ["chu-fhir-export"],
  );
});
