import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Dispatcher } from "../src/events/dispatcher.ts";
import {
  closeQueueOnConsultation,
  queueOnAdmission,
} from "../src/modules/appointments/consumers.ts";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import {
  admitPatient,
  importCatalogs,
  importClinicalCatalogs,
  makeCaller,
  startConsultation,
  type Caller,
} from "./support/scenario.ts";

// La règle « consultation payée d'abord » a son propre test (consultation-payment.test.ts).
process.env.CONSULTATION_PAYMENT_REQUIRED = "false";

let db: TestDatabase;
let t: TestApp;
let call: Caller;

before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
  await importCatalogs(call);
  await importClinicalCatalogs(call);
});
after(async () => {
  await t.close();
  await db.drop();
});

interface Recent {
  id: string;
  patientId: string;
  encounterId: string;
  encounterOpen: boolean;
  openedAt: string;
  status: string;
  patient: { name: string; identifier: string };
}
const recent = async (sub: string, query = ""): Promise<Recent[]> => {
  const res = await call("doctor", "GET", `/api/consultations/recent${query}`, undefined, sub);
  assert.equal(res.status, 200, res.raw);
  return res.body.consultations;
};
const close = async (id: string, sub: string): Promise<void> => {
  const dx = await call(
    "doctor",
    "POST",
    `/api/consultations/${id}/diagnoses`,
    { code: "J06", primary: true },
    sub,
  );
  assert.equal(dx.status, 201, dx.raw);
  const res = await call("doctor", "POST", `/api/consultations/${id}/close`, undefined, sub);
  assert.equal(res.status, 200, res.raw);
};

test("P0-06 : seulement les consultations du praticien connecté, la plus récente d'abord", async () => {
  const a = await startConsultation(call, "dr-liste", "Premier");
  const b = await startConsultation(call, "dr-liste", "Second");
  const other = await startConsultation(call, "dr-autre", "Ailleurs");
  const mine = await recent("dr-liste");
  assert.deepEqual(
    mine.map((c) => c.id),
    [b.consultation.id, a.consultation.id],
  );
  assert.equal(mine[0]?.patient.identifier, b.patient.identifier);
  assert.match(mine[0]?.patient.name ?? "", /^Second /);
  assert.deepEqual(
    (await recent("dr-autre")).map((c) => c.id),
    [other.consultation.id],
  );
});

test("P0-06 : admission encore ouverte après la clôture, fermée par une nouvelle admission", async () => {
  const c = await startConsultation(call, "dr-admission", "Retour");
  await close(c.consultation.id, "dr-admission");
  const [before] = await recent("dr-admission");
  assert.equal(before?.status, "closed");
  assert.equal(before?.encounterId, c.encounterId);
  assert.equal(before?.encounterOpen, true);
  await admitPatient(call, c.patient.id);
  const [now] = await recent("dr-admission");
  assert.equal(now?.id, c.consultation.id);
  assert.equal(now?.encounterOpen, false);
});

test("P0-06 : hospitaliser un patient dont la consultation est close, avec son admission encore ouverte", async () => {
  const c = await startConsultation(call, "dr-sejour", "Séjour");
  await close(c.consultation.id, "dr-sejour");
  const [found] = await recent("dr-sejour");
  const stay = await call(
    "doctor",
    "POST",
    "/api/stays",
    {
      patientId: found?.patientId,
      encounterId: found?.encounterId,
      items: [{ actCode: "HOSP-1J", quantity: 1 }],
    },
    "dr-sejour",
  );
  assert.equal(stay.status, 201, stay.raw);
});

test("P0-06 : période de 7 jours par défaut, de 1 à 30 jours", async () => {
  const c = await startConsultation(call, "dr-periode");
  await db.owner.query(
    "update clinical.consultations set opened_at = now() - interval '10 days' where id = $1",
    [c.consultation.id],
  );
  assert.equal((await recent("dr-periode")).length, 0);
  assert.equal((await recent("dr-periode", "?days=30")).length, 1);
  for (const days of ["0", "31", "2.5", "abc"])
    assert.equal(
      (await call("doctor", "GET", `/api/consultations/recent?days=${days}`)).status,
      400,
      days,
    );
});

test("P0-06 : lecture tracée, sans contenu ; refusée hors des soins", async () => {
  await startConsultation(call, "dr-trace");
  await recent("dr-trace");
  const log = await db.owner.query(
    "select patient_id, detail from audit.log where action = 'consultation.recent' and actor_id = 'dr-trace'",
  );
  assert.equal(log.rows.length, 1);
  assert.equal(log.rows[0].patient_id, null);
  assert.deepEqual(log.rows[0].detail, { days: 7, count: 1 });
  for (const role of ["cashier", "reception", "lab"] as const)
    assert.equal((await call(role, "GET", "/api/consultations/recent")).status, 403, role);
});

test("file d'attente : une clôture traitée avant l'admission ne laisse pas le patient dans la file", async () => {
  const c = await startConsultation(call, "dr-file", "Rapide");
  await close(c.consultation.id, "dr-file");
  const alone = (consumer: typeof queueOnAdmission) =>
    new Dispatcher({ db: db.app, consumers: [consumer] }).drain();
  await alone(closeQueueOnConsultation);
  await alone(queueOnAdmission);
  const entry = await db.owner.query(
    "select status from appointments.queue_entries where encounter_id = $1",
    [c.encounterId],
  );
  assert.deepEqual(entry.rows, [{ status: "done" }]);
  // Consultation encore ouverte : le patient reste dans la file.
  const open = await startConsultation(call, "dr-file", "Ouvert");
  await alone(queueOnAdmission);
  const kept = await db.owner.query(
    "select status from appointments.queue_entries where encounter_id = $1",
    [open.encounterId],
  );
  assert.notEqual(kept.rows[0].status, "done");
});
