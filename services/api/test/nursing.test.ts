import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import {
  admitPatient,
  importCatalogs,
  makeCaller,
  newPatient,
  type Caller,
} from "./support/scenario.ts";

let db: TestDatabase;
let t: TestApp;
let call: Caller;
let url: string;
let patientId: string;

before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
  await importCatalogs(call);
  const patient = await newPatient(call, "Soins");
  patientId = patient.id;
  const adm = await admitPatient(call, patient.id);
  const stay = await call("doctor", "POST", "/api/stays", {
    patientId: patient.id,
    encounterId: adm.encounter.id,
    items: [{ actCode: "HOSP-1J", quantity: 1 }],
    emergency: { justification: "Entrée immédiate pour le test des soins" },
  });
  assert.equal(stay.status, 201, stay.raw);
  await t.dispatcher.drain();
  await call("admin", "POST", "/api/beds", { code: "SOIN-1", ward: "Test", label: "Lit 1" });
  url = `/api/stays/${stay.body.id}/nursing-records`;
  const early = await call("nurse", "POST", url, { note: "Avant l'entrée au lit" });
  assert.equal(early.body.error.code, "stay_not_admitted");
  const bed = await call("nurse", "POST", `/api/stays/${stay.body.id}/admit`, {
    bedCode: "SOIN-1",
  });
  assert.equal(bed.status, 200, bed.raw);
});
after(async () => {
  await t.close();
  await db.drop();
});

test("relevé : constantes et transmission, relues par le médecin", async () => {
  const res = await call("nurse", "POST", url, {
    note: "Patient calme",
    vitals: [{ kind: "temperature", value: 37 }],
  });
  assert.equal(res.status, 201, res.raw);
  const list = await call("doctor", "GET", url);
  assert.equal(list.body.records[0].note, "Patient calme");
  assert.equal(list.body.records[0].vitals[0].value, 37);
});

test("constante impossible refusée ; inhabituelle à confirmer", async () => {
  const send = (value: number, confirm = false) =>
    call("nurse", "POST", url, { vitals: [{ kind: "temperature", value }], confirm });
  assert.equal((await send(400)).body.error.code, "vital_impossible");
  const unusual = await send(44);
  assert.equal(unusual.status, 409);
  assert.equal(unusual.body.error.code, "value_needs_confirmation");
  assert.equal((await send(44, true)).status, 201);
});

test("correction : l'ancien relevé reste lisible, une seule correction par relevé", async () => {
  const wrong = await call("nurse", "POST", url, { note: "Erreur de patient" });
  const fix = {
    note: "Note corrigée",
    corrects: wrong.body.id,
    correctionReason: "Erreur de saisie",
  };
  assert.equal(
    (await call("nurse", "POST", url, { note: "x", corrects: wrong.body.id })).status,
    400,
    "motif obligatoire",
  );
  assert.equal((await call("nurse", "POST", url, fix)).status, 201);
  assert.equal((await call("nurse", "POST", url, fix)).body.error.code, "already_corrected");
  const list = await call("nurse", "GET", url);
  const old = list.body.records.find((r: { id: string }) => r.id === wrong.body.id);
  assert.equal(old.superseded, true);
  assert.equal(old.note, "Erreur de patient");
});

test("heure du soin : ni future, ni avant l'entrée au lit", async () => {
  const at = (ms: number) => ({
    note: "Soin",
    observedAt: new Date(Date.now() + ms).toISOString(),
  });
  assert.equal(
    (await call("nurse", "POST", url, at(3_600_000))).body.error.code,
    "observed_in_future",
  );
  assert.equal(
    (await call("nurse", "POST", url, at(-86_400_000))).body.error.code,
    "observed_before_stay",
  );
});

test("droits, audit sans contenu médical, et ajout seul garanti par la base", async () => {
  for (const role of ["cashier", "reception", "direction", "storekeeper", "lab"] as const)
    assert.equal((await call(role, "GET", url)).status, 403, role);
  const audit = await db.owner.query<{ detail: object }>(
    "select detail from audit.log where action = 'nursing.record' and patient_id = $1",
    [patientId],
  );
  assert.ok((audit.rowCount ?? 0) > 0);
  assert.ok(!JSON.stringify(audit.rows).includes("Patient calme"));
  await assert.rejects(db.app.query("update nursing.records set note = 'x'"), /permission denied/);
  await assert.rejects(db.app.query("delete from nursing.records"), /permission denied/);
});
