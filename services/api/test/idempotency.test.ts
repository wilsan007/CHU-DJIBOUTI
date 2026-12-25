import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { purgeIdempotencyKeys } from "../src/idempotency.ts";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";

let db: TestDatabase;
let t: TestApp;
before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
});
after(async () => {
  await t.close();
  await db.drop();
});

const body = (familyName: string) => ({
  givenName: "Awa",
  familyName,
  sex: "female",
  birthDate: "1990-01-01",
  phone: "0055000001",
  confirmNotDuplicate: true,
});
async function send(key: string | null, payload: object, sub = "accueil-1") {
  const res = await t.app.inject({
    method: "POST",
    url: "/api/patients",
    headers: {
      authorization: `Bearer ${await t.token(["reception"], { sub })}`,
      ...(key ? { "idempotency-key": key } : {}),
    },
    payload,
  });
  return { status: res.statusCode, body: res.json(), headers: res.headers };
}
const count = async (familyName: string) =>
  (await db.owner.query("select 1 from identity.patients where family_name = $1", [familyName]))
    .rowCount;

test("même clé, même contenu : la première réponse est rendue, un seul dossier existe", async () => {
  const key = randomUUID();
  const first = await send(key, body("Rejeu"));
  const second = await send(key, body("Rejeu"));
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.deepEqual(second.body, first.body);
  assert.equal(second.headers["idempotency-replayed"], "true");
  assert.equal(await count("Rejeu"), 1);
});

test("deux envois simultanés de la même clé : un seul est enregistré", async () => {
  const key = randomUUID();
  const answers = await Promise.all([1, 2, 3, 4].map(() => send(key, body("Simultane"))));
  assert.equal(await count("Simultane"), 1);
  for (const a of answers)
    assert.ok(a.status === 201 || a.body.error.code === "already_done", JSON.stringify(a.body));
});

test("même clé, autre contenu : refusé ; même clé, autre personne : indépendant", async () => {
  const key = randomUUID();
  await send(key, body("Premier"));
  const other = await send(key, body("Second"));
  assert.equal(other.status, 422);
  assert.equal(other.body.error.code, "idempotency_key_reused");
  assert.equal((await send(key, body("Troisieme"), "accueil-2")).status, 201);
});

test("une action refusée ne consomme pas la clé : on corrige et on renvoie", async () => {
  const key = randomUUID();
  assert.equal((await send(key, { ...body("Refus"), sex: "x" })).status, 400);
  assert.equal((await send(key, body("Refus"))).status, 201);
});

test("sans clé, rien ne change ; clé mal formée : 400", async () => {
  assert.equal((await send(null, body("SansCle"))).status, 201);
  assert.equal((await send("abc", body("MalFormee"))).body.error.code, "invalid_idempotency_key");
});

test("réponse perdue (arrêt du serveur) : already_done, sans doublon ; purge après 48 heures", async () => {
  const key = randomUUID();
  await send(key, body("Perdue"));
  await db.owner.query("update requests.idempotency_keys set status = null where key = $1", [key]);
  assert.equal((await send(key, body("Perdue"))).body.error.code, "already_done");
  assert.equal(await count("Perdue"), 1);
  await db.owner.query(
    "update requests.idempotency_keys set created_at = now() - interval '49 hours' where key = $1",
    [key],
  );
  assert.equal(await purgeIdempotencyKeys(db.app), 1);
});
