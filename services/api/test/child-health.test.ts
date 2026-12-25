import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import { DRUGS_CSV, makeCaller, newPatient, type Caller } from "./support/scenario.ts";
import { dueDoses } from "../src/modules/vaccination/due.ts";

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
let n = 0;
async function child(ageDays: number): Promise<string> {
  n += 1;
  const res = await call("reception", "POST", "/api/patients", {
    givenName: `Enfant${n}`,
    familyName: "Exemple",
    sex: "male",
    birthDate: day(-ageDays),
    confirmNotDuplicate: true,
  });
  assert.equal(res.status, 201, res.raw);
  return res.body.id;
}
const card = async (id: string) =>
  (await call("doctor", "GET", `/api/patients/${id}/child-health`)).body;
const vaccines = async (id: string) =>
  (await call("nurse", "GET", `/api/patients/${id}/vaccinations`)).body;

test("mesures : poids, taille, tour de tête ; une mesure qui diminue demande confirmation", async () => {
  const id = await child(90);
  const url = `/api/patients/${id}/child-health/visits`;
  const first = {
    visitedOn: day(-30),
    reason: "routine",
    weightG: 4200,
    heightCm: 55,
    headCm: 38.5,
  };
  assert.equal((await call("nurse", "POST", url, first)).status, 201);
  const less = { visitedOn: day(0), reason: "routine", headCm: 37 };
  const refused = await call("nurse", "POST", url, less);
  assert.equal(refused.status, 409);
  assert.deepEqual(refused.body.error.details.fields, ["headCm"]);
  const ok = await call("nurse", "POST", url, { ...less, confirm: true, nextVisitOn: day(3) });
  assert.equal(ok.status, 201, ok.raw);
  const c = await card(id);
  assert.equal(c.age.days, 90);
  assert.equal(c.visits[0].headCm, 38.5);
  assert.deepEqual(c.curves, [], "aucune courbe de référence livrée");
  const work = await call("nurse", "GET", "/api/child-health/worklist");
  assert.ok(work.body.visits.some((v: { patient: { id: string } }) => v.patient.id === id));
  const cancel = await call("nurse", "POST", `/api/child-health/visits/${ok.body.id}/void`, {
    reason: "Mauvais enfant",
  });
  assert.equal(cancel.status, 200, cancel.raw);
  assert.equal((await card(id)).visits[1].voidReason, "Mauvais enfant");
});

test("carnet réservé aux jeunes enfants, dates vérifiées", async () => {
  const adult = await newPatient(call, "Adulte");
  const body = { visitedOn: day(0), reason: "routine", weightG: 9000 };
  const url = (id: string) => `/api/patients/${id}/child-health/visits`;
  assert.equal(
    (await call("nurse", "POST", url(adult.id), body)).body.error.code,
    "not_a_young_child",
  );
  const five = await child(5 * 365 + 200); // 5 ans et demi : encore dans le carnet
  assert.equal((await call("nurse", "POST", url(five), body)).status, 201);
  const baby = await child(2);
  const before = await call("nurse", "POST", url(baby), { ...body, visitedOn: day(-5) });
  assert.equal(before.body.error.code, "before_birth");
  assert.equal(
    (await call("nurse", "POST", url(baby), { visitedOn: day(0), reason: "routine" })).status,
    400,
  );
});

test("examens, développement et prévention : réponses adaptées ; âges prévus vides puis validés", async () => {
  const id = await child(10);
  const url = `/api/patients/${id}/child-health/results`;
  const res = await call("nurse", "POST", url, {
    doneOn: day(0),
    results: [
      { itemCode: "birth_reflexes", result: "normal" },
      { itemCode: "screen_hearing", result: "recheck", detail: "Bruit dans la salle" },
      { itemCode: "prev_vitamin_k", result: "done" },
    ],
  });
  assert.equal(res.status, 201, res.raw);
  const wrong = { doneOn: day(0), results: [{ itemCode: "dev_smile", result: "normal" }] };
  assert.equal((await call("nurse", "POST", url, wrong)).body.error.code, "invalid_result");
  const none = { doneOn: day(0), results: [{ itemCode: "inconnu", result: "normal" }] };
  assert.equal((await call("nurse", "POST", url, none)).status, 404);
  let c = await card(id);
  assert.equal(c.results.length, 3);
  assert.ok(c.items.length > 60);
  assert.ok(
    c.items.every((i: { fromDays: number | null }) => i.fromDays === null),
    "aucun âge médical livré",
  );
  // Âge FICTIF, pour le test seulement.
  const age = { fromDays: 3, toDays: 5, validatedBy: "Pédiatre test", validatedOn: day(-1) };
  const put = { active: true, age };
  assert.equal((await call("doctor", "PUT", "/api/child-health/items/dev_smile", put)).status, 403);
  assert.equal((await call("admin", "PUT", "/api/child-health/items/dev_smile", put)).status, 200);
  c = await card(id);
  assert.equal(c.items.find((i: { code: string }) => i.code === "dev_smile").toDays, 5);
});

test("courbes de référence : fichier tout ou rien", async () => {
  const head = "indicateur,sexe,age_jours,bas,mediane,haut,source,valide_par,date_validation";
  const post = (csv: string) => call("admin", "POST", "/api/child-health/curves/import", csv);
  // Valeurs FICTIVES.
  const good = `${head}\ntete,M,0,1,2,3,Source test,Pédiatre test,2026-01-01\ntete,M,30,2,3,4,Source test,Pédiatre test,2026-01-01\n`;
  const bad = await post(`${good}tete,M,60,5,4,6,Source test,Pédiatre test,2026-01-01\n`);
  assert.equal(bad.body.imported, 0);
  assert.equal(bad.body.rejected[0].line, 4);
  assert.equal((await post(good)).body.imported, 2);
  assert.equal((await post(good)).body.imported, 2, "rejouable");
  assert.equal((await card(await child(5))).curves.length, 2);
  assert.equal((await call("nurse", "GET", "/api/child-health/curves")).status, 403);
});

test("mère d'un enfant né ailleurs : contrôlée, posée une seule fois", async () => {
  const id = await child(20);
  const mother = await newPatient(call, "Mere");
  const father = await call("reception", "POST", "/api/patients", {
    givenName: "Pere",
    familyName: "Exemple",
    sex: "male",
    birthDate: "1980-01-01",
    confirmNotDuplicate: true,
  });
  const url = `/api/patients/${id}/mother`;
  const wrong = await call("nurse", "POST", url, { motherId: father.body.id });
  assert.equal(wrong.body.error.code, "invalid_mother");
  assert.equal((await call("nurse", "POST", url, { motherId: mother.id })).status, 200);
  const again = await call("nurse", "POST", url, { motherId: mother.id });
  assert.equal(again.body.error.code, "mother_known");
  assert.equal((await card(id)).mother.id, mother.id);
});

test("vaccin hors stock : lot obligatoire, périmé refusé, doublon refusé", async () => {
  const id = await child(40);
  const url = `/api/patients/${id}/vaccinations`;
  const dose = { vaccineCode: "BCG", doseNo: 1, givenOn: day(0), source: "here" };
  assert.equal((await call("nurse", "POST", url, dose)).body.error.code, "lot_required");
  const old = { ...dose, lotNumber: "L1", lotExpiresOn: day(-1) };
  assert.equal((await call("nurse", "POST", url, old)).body.error.code, "lot_expired");
  const good = { ...dose, lotNumber: "L1", lotExpiresOn: day(90), site: "left_arm" };
  const both = await Promise.all(["a", "b"].map((s) => call("nurse", "POST", url, good, s)));
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  // Dose recopiée d'un carnet : sans lot.
  const declared = { vaccineCode: "HEPB", doseNo: 1, givenOn: day(-39), source: "declared" };
  assert.equal((await call("nurse", "POST", url, declared)).status, 201);
  const early = { ...declared, doseNo: 2, givenOn: day(-60) };
  assert.equal((await call("nurse", "POST", url, early)).body.error.code, "before_birth");
  const c = await vaccines(id);
  assert.equal(c.doses.length, 2);
  assert.equal(c.scheduled, false);
  assert.deepEqual(c.due, [], "calendrier vide : aucune dose calculée");
});

test("réaction grave : avertissement avant la dose suivante, déclaration suivie", async () => {
  const id = await child(200);
  const url = `/api/patients/${id}/vaccinations`;
  const dose = (doseNo: number, givenOn: string) => ({
    vaccineCode: "PENTA",
    doseNo,
    givenOn,
    source: "here",
    lotNumber: "P1",
    lotExpiresOn: day(90),
  });
  const first = await call("nurse", "POST", url, dose(1, day(-60)));
  assert.equal(first.status, 201, first.raw);
  const react = `/api/vaccination/doses/${first.body.id}/reactions`;
  const before = await call("nurse", "POST", react, {
    startedOn: day(-61),
    kinds: ["fever"],
    severity: "mild",
  });
  assert.equal(before.body.error.code, "before_dose");
  const other = await call("nurse", "POST", react, {
    startedOn: day(-60),
    kinds: ["other"],
    severity: "mild",
  });
  assert.equal(other.status, 400, "« autre » se décrit");
  const severe = await call("nurse", "POST", react, {
    startedOn: day(-60),
    kinds: ["seizure", "fever"],
    severity: "severe",
  });
  assert.equal(severe.status, 201, severe.raw);
  const refused = await call("nurse", "POST", url, dose(2, day(0)));
  assert.deepEqual(refused.body.error.details.warnings, ["severe_reaction"]);
  const ok = await call("nurse", "POST", url, { ...dose(2, day(0)), confirm: ["severe_reaction"] });
  assert.equal(ok.status, 201, ok.raw);
  const open = async () =>
    (await call("doctor", "GET", "/api/vaccination/reactions/open")).body.reactions.length;
  assert.equal(await open(), 1);
  const follow = { outcome: "recovered", reportedOn: day(0) };
  assert.equal(
    (await call("doctor", "PUT", `/api/vaccination/reactions/${severe.body.id}`, follow)).status,
    200,
  );
  assert.equal(await open(), 0);
  const kept = await call("nurse", "POST", `/api/vaccination/doses/${first.body.id}/void`, {
    reason: "Erreur de saisie",
  });
  assert.equal(kept.body.error.code, "dose_has_reaction");
  // Dose annulée : elle peut être saisie de nouveau.
  const cancel = await call("nurse", "POST", `/api/vaccination/doses/${ok.body.id}/void`, {
    reason: "Erreur de saisie",
  });
  assert.equal(cancel.status, 200);
  const redo = await call("nurse", "POST", url, {
    ...dose(2, day(-1)),
    confirm: ["severe_reaction"],
  });
  assert.equal(redo.status, 201, redo.raw);
});

test("vaccin suivi en stock : le lot choisi sort du stock", async () => {
  const drugs = await call(
    "admin",
    "POST",
    "/api/catalog/drugs/import",
    `${DRUGS_CSV}VAC-RR,Vaccin rougeole (test),Injection,1 dose,,,,Pharmacien test,2026-11-01\n`,
  );
  assert.equal(drugs.body.rejected.length, 0, drugs.raw);
  await t.dispatcher.drain();
  const depots = (await call("pharmacy", "GET", "/api/stock/depots")).body.depots;
  const depot = depots.find((d: { kind: string }) => d.kind === "pharmacy").code;
  const receipt = await call("pharmacy", "POST", "/api/stock/receipts", {
    depot,
    lines: [
      { itemCode: "VAC-RR", lotNumber: "PROCHE", expiresOn: day(60), quantity: 5 },
      { itemCode: "VAC-RR", lotNumber: "LOIN", expiresOn: day(400), quantity: 1 },
    ],
  });
  assert.equal(receipt.status, 201, receipt.raw);
  const link = await call("admin", "PUT", "/api/vaccination/vaccines/RR", {
    labelFr: "Rougeole et rubéole",
    labelAr: "الحصبة",
    itemCode: "VAC-RR",
  });
  assert.equal(link.status, 200, link.raw);
  const lots = (await call("nurse", "GET", "/api/vaccination/vaccines/RR/lots")).body;
  assert.equal(lots.tracked, true);
  const far = lots.lots.find((l: { lotNumber: string }) => l.lotNumber === "LOIN");
  const dose = { vaccineCode: "RR", doseNo: 1, givenOn: day(0), source: "here" };
  const url = `/api/patients/${await child(300)}/vaccinations`;
  assert.equal((await call("nurse", "POST", url, dose)).body.error.code, "lot_required");
  const body = { ...dose, stockLot: { lotId: far.lotId, depot } };
  assert.equal((await call("nurse", "POST", url, body)).status, 201);
  const other = `/api/patients/${await child(301)}/vaccinations`;
  assert.equal((await call("nurse", "POST", other, body)).body.error.code, "insufficient_stock");
  const left = (await call("nurse", "GET", "/api/vaccination/vaccines/RR/lots")).body.lots;
  assert.deepEqual(
    left.map((l: { lotNumber: string; quantity: number }) => [l.lotNumber, l.quantity]),
    [["PROCHE", 5]],
  );
});

test("calendrier validé : doses à faire, trop tôt = avertissement", async () => {
  // Calendrier FICTIF : aucun rapport avec un calendrier réel.
  const url = "/api/vaccination/vaccines/PCV/schedule";
  const plan = {
    validatedBy: "Ministère test",
    validatedOn: day(-1),
    doses: [
      { minAgeDays: 10, maxAgeDays: 100 },
      { minAgeDays: 20, minIntervalDays: 15 },
    ],
  };
  assert.equal((await call("nurse", "PUT", url, plan)).status, 403);
  assert.equal((await call("admin", "PUT", url, plan)).status, 200);
  const id = await child(30);
  let c = await vaccines(id);
  const pcv = (x: typeof c) =>
    x.due.filter((d: { vaccineCode: string }) => d.vaccineCode === "PCV");
  assert.deepEqual(
    pcv(c).map((d: { status: string }) => d.status),
    ["due", "waiting"],
  );
  const dose = (doseNo: number, givenOn: string) => ({
    vaccineCode: "PCV",
    doseNo,
    givenOn,
    source: "here",
    lotNumber: "C1",
    lotExpiresOn: day(90),
  });
  const post = `/api/patients/${id}/vaccinations`;
  assert.equal((await call("nurse", "POST", post, dose(1, day(-5)))).status, 201);
  c = await vaccines(id);
  assert.deepEqual(
    pcv(c).map((d: { status: string; from: string }) => [d.status, d.from]),
    [["upcoming", day(10)]],
  );
  const soon = await call("nurse", "POST", post, dose(2, day(0)));
  assert.deepEqual(soon.body.error.details.warnings, ["too_early"]);
  const empty = await call("admin", "PUT", url, { ...plan, doses: [] });
  assert.equal(empty.body.schedule.length, 0);
});

test("calcul des doses : retard, attente, ordre", () => {
  const row = (doseNo: number, minAgeDays: number, maxAgeDays: number | null = null) => ({
    vaccineCode: "X",
    doseNo,
    minAgeDays,
    maxAgeDays,
    minIntervalDays: 28,
  });
  const due = dueDoses([row(1, 0, 30), row(2, 40)], [], "2026-01-01", "2026-03-01");
  assert.deepEqual(
    due.map((d) => d.status),
    ["late", "waiting"],
  );
  const next = dueDoses(
    [row(1, 0), row(2, 40)],
    [{ vaccineCode: "X", doseNo: 1, givenOn: "2026-02-20" }],
    "2026-01-01",
    "2026-03-01",
  );
  assert.deepEqual(next, [
    { vaccineCode: "X", doseNo: 2, from: "2026-03-20", until: null, status: "upcoming" },
  ]);
});

test("carnet imprimable : bilingue, échappé, sans les lignes annulées ; droits", async () => {
  const id = await child(50);
  await call("nurse", "POST", `/api/patients/${id}/child-health/visits`, {
    visitedOn: day(0),
    reason: "routine",
    weightG: 4800,
    observations: "<script>alert(1)</script>",
  });
  const print = await call("nurse", "GET", `/api/patients/${id}/child-health/print`);
  assert.equal(print.status, 200, print.raw);
  assert.match(print.body.html, /4\.8 kg/);
  assert.match(print.body.html, /الدفتر الصحي/);
  assert.doesNotMatch(print.body.html, /<script>/);
  for (const role of ["reception", "cashier", "direction", "admin", "pharmacy"] as const)
    for (const path of ["child-health", "child-health/print", "vaccinations"])
      assert.equal((await call(role, "GET", `/api/patients/${id}/${path}`)).status, 403, role);
});
