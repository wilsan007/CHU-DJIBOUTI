import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import {
  admitPatient,
  importCatalogs,
  importClinicalCatalogs,
  makeCaller,
  newPatient,
  openCash,
  startConsultation,
  type Caller,
} from "./support/scenario.ts";

// Compléments des catalogues (P1-07) : lits, modèles, interactions, posologies et seuils. Toutes les valeurs sont fictives.
process.env.CONSULTATION_PAYMENT_REQUIRED = "false";

let db: TestDatabase;
let t: TestApp;
let call: Caller;
const CASHIER = "caissier-cat";
const NURSE = "inf-cat";
const DR = "dr-cat";
const OTHERS = ["doctor", "nurse", "pharmacy", "reception", "cashier", "direction"] as const;

before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
  await importCatalogs(call);
  await importClinicalCatalogs(call);
  await openCash(call, CASHIER);
});
after(async () => {
  await t.close();
  await db.drop();
});

const audits = async (action: string, entityId: string) =>
  (
    await db.owner.query(
      "select detail from audit.log where action = $1 and entity_id = $2 order by id",
      [action, entityId],
    )
  ).rows.map((r) => r.detail);

async function occupy(bed: string): Promise<{ stayId: string }> {
  const patient = await newPatient(call, "Lit");
  const adm = await admitPatient(call, patient.id);
  const stay = await call(
    "doctor",
    "POST",
    "/api/stays",
    {
      patientId: patient.id,
      encounterId: adm.encounter.id,
      items: [{ actCode: "HOSP-1J", quantity: 1 }],
    },
    DR,
  );
  assert.equal(stay.status, 201, stay.raw);
  await t.dispatcher.drain();
  const invoices = await call(
    "cashier",
    "GET",
    `/api/billing/invoices?status=pending&orderNumber=${stay.body.order.number}`,
    undefined,
    CASHIER,
  );
  const paid = await call(
    "cashier",
    "POST",
    `/api/billing/invoices/${invoices.body.invoices[0].id}/pay`,
    { method: "cash", receivedAmount: 1_000_000 },
    CASHIER,
  );
  assert.equal(paid.status, 200, paid.raw);
  await t.dispatcher.drain();
  const admitted = await call(
    "nurse",
    "POST",
    `/api/stays/${stay.body.id}/admit`,
    { bedCode: bed },
    NURSE,
  );
  assert.equal(admitted.status, 200, admitted.raw);
  return { stayId: stay.body.id };
}

test("lits : modifier, désactiver, réactiver ; ancienne et nouvelle valeur au journal", async () => {
  const bed = { code: "CAT-1", ward: "Test", label: "Lit 1" };
  assert.equal((await call("admin", "POST", "/api/beds", bed)).status, 201);
  const renamed = await call("admin", "PUT", "/api/beds/CAT-1", { label: "Lit près de la porte" });
  assert.equal(renamed.status, 200, renamed.raw);
  assert.deepEqual(renamed.body, {
    code: "CAT-1",
    ward: "Test",
    label: "Lit près de la porte",
    active: true,
    floor: null,
    room: null,
    level: "ward",
  });
  const off = await call("admin", "PUT", "/api/beds/CAT-1", { active: false });
  assert.equal(off.body.active, false);
  assert.equal((await call("admin", "PUT", "/api/beds/CAT-1", { active: true })).body.active, true);
  const [first, second] = await audits("hosp.bed.update", "CAT-1");
  assert.equal(first.before.label, "Lit 1");
  assert.equal(first.after.label, "Lit près de la porte");
  assert.deepEqual([second.before.active, second.after.active], [true, false]);

  assert.equal((await call("admin", "PUT", "/api/beds/CAT-1", {})).status, 400);
  assert.equal((await call("admin", "PUT", "/api/beds/CAT-1", { ward: " " })).status, 400);
  assert.equal((await call("admin", "PUT", "/api/beds/ABSENT", { active: false })).status, 404);
  for (const role of OTHERS)
    assert.equal((await call(role, "PUT", "/api/beds/CAT-1", { active: false })).status, 403, role);
});

test("lits : un lit occupé ne se désactive pas, mais se renomme", async () => {
  await call("admin", "POST", "/api/beds", { code: "CAT-2", ward: "Test", label: "Lit 2" });
  await occupy("CAT-2");
  const refused = await call("admin", "PUT", "/api/beds/CAT-2", { active: false });
  assert.equal(refused.status, 409, refused.raw);
  assert.equal(refused.body.error.code, "bed_occupied");
  assert.equal((await call("admin", "PUT", "/api/beds/CAT-2", { label: "Lit deux" })).status, 200);
  const bed = (await call("admin", "GET", "/api/beds")).body.beds.find(
    (b: { code: string }) => b.code === "CAT-2",
  );
  assert.deepEqual([bed.active, bed.label, bed.occupied], [true, "Lit deux", true]);
});

test("modèles : l'administration les lit, retire et remet ; le médecin ne voit pas les retirés", async () => {
  const model = {
    specialty: "essai",
    name: "Modèle à retirer",
    reasonText: "Motif fictif",
    examText: "Examen fictif",
  };
  const put = (more: object) =>
    call("admin", "PUT", "/api/clinical/templates", { ...model, ...more });
  const created = await put({});
  assert.equal(created.status, 200, created.raw);
  const names = async (role: "admin" | "doctor", query = "") =>
    (await call(role, "GET", `/api/clinical/templates?specialty=essai${query}`)).body.templates.map(
      (x: { name: string; active: boolean }) => [x.name, x.active],
    );
  assert.deepEqual(await names("admin"), [[model.name, true]]);
  const off = await put({ active: false });
  assert.equal(off.body.id, created.body.id, "même modèle");
  assert.deepEqual(await names("doctor"), []);
  assert.deepEqual(await names("admin", "&all=true"), [[model.name, false]]);

  const patient = await newPatient(call, "Modele");
  const adm = await admitPatient(call, patient.id);
  const used = await call(
    "doctor",
    "POST",
    "/api/consultations",
    { patientId: patient.id, encounterId: adm.encounter.id, templateId: created.body.id },
    DR,
  );
  assert.ok(used.status >= 400, "un modèle retiré ne s'utilise plus");
  await put({});
  assert.deepEqual(await names("doctor"), [[model.name, true]]);
  assert.equal((await put({ departmentCode: "ABSENT" })).status, 404);
  assert.equal((await call("reception", "GET", "/api/clinical/templates")).status, 403);
});

test("interactions : liste, classes du catalogue, retrait ; l'alerte suit", async () => {
  const list = await call("admin", "GET", "/api/catalog/interactions");
  assert.equal(list.status, 200, list.raw);
  assert.deepEqual(list.body.classes, ["anticoagulant", "nsaid"]);
  const known = list.body.interactions[0];
  assert.deepEqual(
    [known.classA, known.classB, known.validatedBy, known.validatedOn],
    ["anticoagulant", "nsaid", "Comité test", "2026-11-01"],
  );
  const body = {
    messageFr: "Exemple de test",
    messageAr: "مثال اختبار",
    validatedBy: "Comité test",
    validatedOn: "2026-11-01",
  };
  // L'ordre de la base n'est pas celui de JavaScript : ces paires échouaient avant.
  for (const [classA, classB] of [
    ["Zeta", "alpha"],
    ["a_b", "aab"],
  ]) {
    const saved = await call("admin", "PUT", "/api/catalog/interactions", {
      ...body,
      classA,
      classB,
    });
    assert.equal(saved.status, 200, saved.raw);
    const back = await call("admin", "PUT", "/api/catalog/interactions", {
      ...body,
      classA: classB,
      classB: classA,
    });
    assert.equal(back.status, 200, back.raw);
  }
  assert.equal(
    (await call("admin", "GET", "/api/catalog/interactions")).body.interactions.length,
    3,
    "une paire dans les deux sens est la même",
  );
  const same = await call("admin", "PUT", "/api/catalog/interactions", {
    ...body,
    classA: "x",
    classB: "x",
  });
  assert.equal(same.body.error.code, "invalid_interaction");
  const future = await call("admin", "PUT", "/api/catalog/interactions", {
    ...body,
    classA: "x",
    classB: "y",
    validatedOn: "2999-01-01",
  });
  assert.equal(future.status, 400, "une validation n'est jamais dans le futur");

  const { patient } = await startConsultation(call, DR, "Interaction");
  const alerts = async () =>
    (
      await call(
        "doctor",
        "POST",
        "/api/prescriptions/check",
        {
          patientId: patient.id,
          lines: ["WAR-5", "IBU-400"].map((drugCode) => ({
            drugCode,
            dose: 1,
            perDay: 1,
            days: 1,
            route: "oral",
          })),
        },
        DR,
      )
    ).body.alerts.length;
  assert.equal(await alerts(), 1);
  const url = `/api/catalog/interactions/${known.id}`;
  for (const role of OTHERS) {
    assert.equal((await call(role, "DELETE", url)).status, 403, role);
    assert.equal((await call(role, "GET", "/api/catalog/interactions")).status, 403, role);
  }
  assert.equal((await call("admin", "DELETE", url)).status, 200);
  assert.equal(await alerts(), 0);
  assert.equal((await call("admin", "DELETE", url)).status, 404);
  assert.equal((await call("admin", "DELETE", "/api/catalog/interactions/abc")).status, 400);
  const [gone] = await audits("catalog.interaction.remove", "anticoagulant+nsaid");
  assert.equal(gone.validated_by, "Comité test", "le journal garde ce qui a été retiré");
});

test("posologies : pas de doublon, pas d'arrondi caché, retrait", async () => {
  const url = "/api/catalog/drugs/PAR-500/standard-dosages";
  const dosage = {
    dose: 1,
    perDay: 2,
    days: 4,
    route: "oral",
    validatedBy: "Pharmacien test",
    validatedOn: "2026-11-01",
  };
  assert.equal((await call("admin", "POST", url, dosage)).status, 201);
  const twice = await call("admin", "POST", url, dosage);
  assert.equal(twice.status, 409);
  assert.equal(twice.body.error.code, "dosage_exists");
  assert.equal((await call("admin", "POST", url, { ...dosage, dose: 0.125 })).status, 400);
  assert.equal((await call("admin", "POST", url, { ...dosage, dose: 0.25 })).status, 201);
  assert.equal(
    (await call("admin", "POST", "/api/catalog/drugs/ABSENT/standard-dosages", dosage)).status,
    404,
  );
  const list = (await call("admin", "GET", url)).body.dosages;
  const mine = list.find((d: { perDay: number; dose: number }) => d.perDay === 2 && d.dose === 1);
  assert.equal(
    (await call("admin", "DELETE", `/api/catalog/drugs/MET-500/standard-dosages/${mine.id}`))
      .status,
    404,
    "la posologie d'un autre médicament",
  );
  for (const role of OTHERS)
    assert.equal((await call(role, "DELETE", `${url}/${mine.id}`)).status, 403, role);
  assert.equal((await call("admin", "DELETE", `${url}/${mine.id}`)).status, 200);
  assert.equal((await call("admin", "GET", url)).body.dosages.length, list.length - 1);
  const [gone] = await audits("catalog.dosage.remove", "PAR-500");
  assert.deepEqual([gone.dose, gone.perDay, gone.days], [1, 2, 4]);
});

test("seuils : ordre imposé, validation nommée, effet sur la mesure suivante", async () => {
  const url = "/api/catalog/vital-limits/temperature";
  const limits = async () =>
    (await call("doctor", "GET", "/api/catalog/vital-limits")).body.limits.find(
      (l: { kind: string }) => l.kind === "temperature",
    );
  const before = await limits();
  assert.deepEqual([before.validated, before.validatedBy, before.validatedOn], [false, null, null]);
  const next = {
    hardMin: 26,
    hardMax: 44,
    warnMin: 35,
    warnMax: 37,
    validatedBy: "Médecin test",
    validatedOn: "2026-11-02",
  };
  for (const wrong of [
    { hardMin: 36 },
    { warnMin: 37 },
    { warnMin: 38 },
    { warnMax: 45 },
    { hardMin: 50 },
  ]) {
    const r = await call("admin", "PUT", url, { ...next, ...wrong });
    assert.equal(r.status, 400, JSON.stringify(wrong));
    assert.equal(r.body.error.code, "invalid_limits");
  }
  assert.equal((await call("admin", "PUT", url, { ...next, validatedBy: "" })).status, 400);
  assert.equal(
    (await call("admin", "PUT", url, { ...next, validatedOn: "2999-01-01" })).status,
    400,
  );
  for (const role of OTHERS) assert.equal((await call(role, "PUT", url, next)).status, 403, role);
  assert.equal((await call("admin", "PUT", "/api/catalog/vital-limits/autre", next)).status, 404);
  assert.deepEqual(await limits(), before, "aucun refus ne laisse de trace");

  const { consultation } = await startConsultation(call, DR, "Seuil");
  const measure = () =>
    call(
      "doctor",
      "POST",
      `/api/consultations/${consultation.id}/vitals`,
      { kind: "temperature", value: 38 },
      DR,
    );
  assert.equal((await measure()).status, 201);
  const saved = await call("admin", "PUT", url, next);
  assert.equal(saved.status, 200, saved.raw);
  assert.deepEqual(await limits(), { ...before, ...next, validated: true });
  assert.ok((await measure()).status >= 400, "38 demande maintenant une confirmation");
  const [log] = await audits("catalog.vital-limits", "temperature");
  assert.deepEqual([log.before.warnMax, log.after.warnMax], [before.warnMax, 37]);
});
