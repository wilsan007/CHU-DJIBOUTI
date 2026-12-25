import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import { makeCaller, newPatient, type Caller } from "./support/scenario.ts";

let db: TestDatabase;
let t: TestApp;
let call: Caller;

before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
});
after(async () => {
  await t.close();
  await db.drop();
});

const day = (offset: number): string =>
  new Date(Date.now() + 3 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
const hoursAgo = (h: number): string => new Date(Date.now() - h * 3_600_000).toISOString();
const DELIVERY = {
  mode: "vaginal",
  motherOutcome: "well",
  practitioner: "Sage-femme test",
};
// Mesures FICTIVES, sans valeur médicale.
const GIRL = {
  vitalStatus: "alive",
  sex: "female",
  weightG: 3100,
  lengthCm: 49.5,
  headCm: 34,
  apgar1: 8,
};

async function open(name = "Maman", details: object = {}) {
  const mother = await newPatient(call, name);
  const res = await call("nurse", "POST", `/api/patients/${mother.id}/pregnancies`, details);
  assert.equal(res.status, 201, res.raw);
  return { mother, id: res.body.id as string };
}
const read = async (patientId: string) => {
  const res = await call("doctor", "GET", `/api/patients/${patientId}/pregnancies`);
  assert.equal(res.status, 200, res.raw);
  return res.body.pregnancies;
};

test("grossesse : ouverture, visites, version, une seule en cours", async () => {
  const { mother, id } = await open("Suivi", { gravidity: 2, parity: 1, lastPeriodOn: day(-100) });
  const twice = await call("nurse", "POST", `/api/patients/${mother.id}/pregnancies`, {});
  assert.equal(twice.body.error.code, "pregnancy_ongoing");
  const visit = await call("nurse", "POST", `/api/pregnancies/${id}/visits`, {
    visitedOn: day(0),
    weeks: 14,
    weightG: 61_500,
    systolic: 110,
    diastolic: 70,
    fundalHeightCm: 12.5,
    nextVisitOn: day(28),
  });
  assert.equal(visit.status, 201, visit.raw);
  const update = { expectedVersion: 1, details: { dueOn: day(180), bloodGroup: "O+" } };
  const ok = await call("doctor", "PUT", `/api/pregnancies/${id}`, update);
  assert.equal(ok.body.version, 2, ok.raw);
  const stale = await call("doctor", "PUT", `/api/pregnancies/${id}`, update);
  assert.equal(stale.body.error.code, "version_conflict");
  const [p] = await read(mother.id);
  assert.equal(p.bloodGroup, "O+");
  assert.equal(p.version, 2);
  assert.equal(p.visits[0].fundalHeightCm, 12.5);
  assert.equal(p.visits[0].recordedByName !== undefined, true);
  const list = await call("nurse", "GET", "/api/maternity/worklist");
  const row = list.body.ongoing.find((x: { id: string }) => x.id === id);
  assert.equal(row.nextVisitOn, day(28));
  assert.equal(row.patient.id, mother.id);
});

test("grossesse : deux ouvertures simultanées, une seule réussit", async () => {
  const mother = await newPatient(call, "Course");
  const both = await Promise.all(
    [1, 2].map(() => call("nurse", "POST", `/api/patients/${mother.id}/pregnancies`, {})),
  );
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
});

test("saisies refusées : homme, dates, tension, relevé vide", async () => {
  const man = await call("reception", "POST", "/api/patients", {
    givenName: "Papa",
    familyName: "Exemple",
    sex: "male",
    birthDate: "1980-01-01",
    confirmNotDuplicate: true,
  });
  const res = await call("nurse", "POST", `/api/patients/${man.body.id}/pregnancies`, {});
  assert.equal(res.body.error.code, "pregnancy_sex");
  const { id } = await open("Refus");
  for (const bad of [
    { visitedOn: day(0) },
    { visitedOn: day(0), nextVisitOn: day(5) },
    { visitedOn: day(1), weeks: 10 },
    { visitedOn: day(0), systolic: 70, diastolic: 110 },
    { visitedOn: day(0), weeks: 10, nextVisitOn: day(0) },
    { visitedOn: day(0), weeks: 10, inconnu: 1 },
  ]) {
    const r = await call("nurse", "POST", `/api/pregnancies/${id}/visits`, bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
});

test("travail puis accouchement : l'enfant a un dossier lié à sa mère", async () => {
  const { mother, id } = await open("Naissance", { lastPeriodOn: day(-275) });
  const labour = await call("nurse", "POST", `/api/pregnancies/${id}/labour`, {
    observedAt: hoursAgo(3),
    dilatationCm: 6.5,
    contractions: 3,
    fetalHeartRate: 140,
  });
  assert.equal(labour.status, 201, labour.raw);
  const early = await call("nurse", "POST", `/api/pregnancies/${id}/postnatal`, {
    visitedOn: day(0),
    pulse: 80,
  });
  assert.equal(early.body.error.code, "not_delivered");
  const res = await call("nurse", "POST", `/api/pregnancies/${id}/delivery`, {
    ...DELIVERY,
    deliveredAt: hoursAgo(1),
    newborns: [GIRL],
  });
  assert.equal(res.status, 201, res.raw);
  const [born] = res.body.newborns;
  const child = await call("reception", "GET", `/api/patients/${born.patientId}`);
  assert.equal(child.body.sex, "female");
  assert.match(child.body.familyName, /^de Naissance/);
  const found = await call("reception", "GET", `/api/patients?q=${born.identifier}`);
  assert.equal(found.body.results[0].id, born.patientId);

  const [p] = await read(mother.id);
  assert.equal(p.status, "delivered");
  assert.equal(p.labour[0].dilatationCm, 6.5);
  assert.equal(p.delivery.newborns[0].lengthCm, 49.5);
  assert.equal(p.delivery.newborns[0].patient.id, born.patientId);

  const card = await call("nurse", "GET", `/api/patients/${born.patientId}/child-health`);
  assert.equal(card.body.mother.id, mother.id);
  assert.equal(card.body.birth.weightG, 3100);
  assert.equal(card.body.provisionalName, true);

  // Prénom déclaré ensuite, une seule fois.
  const name = { givenName: "Amina", familyName: "Exemple" };
  const url = `/api/patients/${born.patientId}/newborn-name`;
  assert.equal((await call("reception", "POST", url, name)).status, 200);
  assert.equal((await call("reception", "POST", url, name)).body.error.code, "name_known");
  const byName = await call("reception", "GET", "/api/patients?q=amina");
  assert.equal(byName.body.results[0].id, born.patientId);

  const post = await call("nurse", "POST", `/api/pregnancies/${id}/postnatal`, {
    visitedOn: day(0),
    pulse: 80,
    breastfeeding: "exclusive",
  });
  assert.equal(post.status, 201, post.raw);
  const before = await call("nurse", "POST", `/api/pregnancies/${id}/postnatal`, {
    visitedOn: day(-3),
    pulse: 80,
  });
  assert.equal(before.body.error.code, "before_delivery");
  const late = await call("nurse", "POST", `/api/pregnancies/${id}/visits`, {
    visitedOn: day(0),
    weeks: 39,
  });
  assert.equal(late.body.error.code, "pregnancy_closed");
  const amend = await call("doctor", "POST", `/api/deliveries/${p.delivery.id}/amendments`, {
    note: "Heure de naissance corrigée d'après le registre.",
  });
  assert.equal(amend.status, 201, amend.raw);
  assert.equal((await read(mother.id))[0].delivery.amendments.length, 1);
  // Une nouvelle grossesse peut être ouverte après l'accouchement.
  const next = await call("nurse", "POST", `/api/patients/${mother.id}/pregnancies`, {});
  assert.equal(next.status, 201);
});

test("jumeaux, enfant mort-né, troisième enfant ajouté ensuite", async () => {
  const { id } = await open("Jumeaux");
  const res = await call("doctor", "POST", `/api/pregnancies/${id}/delivery`, {
    ...DELIVERY,
    mode: "caesarean",
    deliveredAt: hoursAgo(2),
    newborns: [GIRL, { vitalStatus: "stillborn", sex: "male" }],
  });
  assert.equal(res.status, 201, res.raw);
  assert.equal(res.body.newborns[1].patientId, null, "un mort-né n'a pas de dossier de patient");
  const first = await call("doctor", "GET", `/api/patients/${res.body.newborns[0].patientId}`);
  assert.equal(first.body.givenName, "Bébé 1");
  const third = await call("doctor", "POST", `/api/deliveries/${res.body.id}/newborns`, {
    vitalStatus: "alive",
    sex: "undetermined",
  });
  assert.equal(third.status, 201, third.raw);
  assert.equal(third.body.rank, 3);
  assert.match(third.body.identifier, /^U-/);
});

test("accouchement : tout ou rien, et un seul par grossesse", async () => {
  const { mother, id } = await open("Atomique", { lastPeriodOn: day(-10) });
  const count = async () =>
    Number((await db.app.query("select count(*) as n from identity.patients")).rows[0].n);
  const n = await count();
  const body = { ...DELIVERY, deliveredAt: hoursAgo(1), newborns: [GIRL, { ...GIRL, apgar1: 11 }] };
  assert.equal((await call("nurse", "POST", `/api/pregnancies/${id}/delivery`, body)).status, 400);
  const dates = await call("nurse", "POST", `/api/pregnancies/${id}/delivery`, {
    ...body,
    deliveredAt: hoursAgo(24 * 20),
    newborns: [GIRL],
  });
  assert.equal(dates.body.error.code, "delivery_before_pregnancy");
  assert.equal(await count(), n);
  assert.equal((await read(mother.id))[0].status, "ongoing");
  const both = await Promise.all(
    ["a", "b"].map((s) =>
      call("nurse", "POST", `/api/pregnancies/${id}/delivery`, { ...body, newborns: [GIRL] }, s),
    ),
  );
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  assert.equal(await count(), n + 1);
});

test("fin sans accouchement et annulation d'un relevé avec motif", async () => {
  const { mother, id } = await open("Fin");
  const v = await call("nurse", "POST", `/api/pregnancies/${id}/visits`, {
    visitedOn: day(0),
    weeks: 41,
    nextVisitOn: day(9),
  });
  const url = `/api/maternity/visits/${v.body.id}/void`;
  assert.equal((await call("nurse", "POST", url, { reason: "" })).status, 400);
  assert.equal((await call("nurse", "POST", url, { reason: "Erreur de patiente" })).status, 200);
  assert.equal((await call("nurse", "POST", url, { reason: "Erreur de patiente" })).status, 404);
  assert.equal(
    (await call("nurse", "POST", `/api/maternity/autre/${v.body.id}/void`, { reason: "Erreur" }))
      .status,
    400,
  );
  const [p] = await read(mother.id);
  assert.equal(p.visits[0].voidReason, "Erreur de patiente", "le relevé annulé reste lisible");
  const list = await call("nurse", "GET", "/api/maternity/worklist");
  assert.equal(list.body.ongoing.find((x: { id: string }) => x.id === id).nextVisitOn, null);
  const end = { endedOn: day(0), reason: "miscarriage" };
  assert.equal((await call("doctor", "POST", `/api/pregnancies/${id}/end`, end)).status, 200);
  const again = await call("doctor", "POST", `/api/pregnancies/${id}/end`, end);
  assert.equal(again.body.error.code, "pregnancy_closed");
});

test("dossiers fusionnés : le suivi et la mère restent retrouvés", async () => {
  const { mother, id } = await open("Doublon");
  const kept = await newPatient(call, "Gardé");
  const merge = await call("admin", "POST", "/api/patients/merge", {
    survivorId: kept.id,
    mergedId: mother.id,
    reason: "Doublon de test",
  });
  assert.equal(merge.status, 200, merge.raw);
  assert.equal((await read(kept.id))[0].id, id);
  const second = await call("nurse", "POST", `/api/patients/${kept.id}/pregnancies`, {});
  assert.equal(second.body.error.code, "pregnancy_ongoing");
  const res = await call("nurse", "POST", `/api/pregnancies/${id}/delivery`, {
    ...DELIVERY,
    deliveredAt: hoursAgo(1),
    newborns: [GIRL],
  });
  assert.equal(res.status, 201, res.raw);
  const card = await call(
    "nurse",
    "GET",
    `/api/patients/${res.body.newborns[0].patientId}/child-health`,
  );
  assert.equal(card.body.mother.id, kept.id);
});

test("droits : l'accueil, la caisse et la direction ne lisent pas la maternité ; inconnu = 404", async () => {
  const { mother, id } = await open("Droits");
  for (const role of ["reception", "cashier", "direction", "admin", "pharmacy", "lab"] as const) {
    for (const url of ["/api/maternity/worklist", `/api/patients/${mother.id}/pregnancies`])
      assert.equal((await call(role, "GET", url)).status, 403, `${role} ${url}`);
    const w = await call(role, "POST", `/api/pregnancies/${id}/visits`, { visitedOn: day(0) });
    assert.equal(w.status, 403, role);
  }
  const none = "00000000-0000-4000-8000-000000000000";
  const v = { visitedOn: day(0), weeks: 5 };
  assert.equal((await call("nurse", "POST", `/api/pregnancies/${none}/visits`, v)).status, 404);
  assert.equal(
    (await call("nurse", "POST", `/api/deliveries/${none}/amendments`, { note: "x" })).status,
    404,
  );
  await assert.rejects(db.app.query("delete from maternity.antenatal_visits"), /permission denied/);
  await assert.rejects(
    db.app.query("update maternity.deliveries set mode = 'vaginal'"),
    /permission denied/,
  );
  const log = await db.app
    .query("select detail::text as d from audit.audit_log where action like 'maternity.%'")
    .catch(() => null);
  if (log)
    assert.ok(
      log.rows.every((r: { d: string | null }) => !/fetalHeartRate|weightG/.test(r.d ?? "")),
    );
});
