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
