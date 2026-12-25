import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  checkAnswers,
  describeAnswers,
  FormDefinitionSchema,
} from "../src/modules/clinical/form-definition.ts";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import {
  ACTS_CSV,
  admitPatient,
  importCatalogs,
  importClinicalCatalogs,
  makeCaller,
  newPatient,
  openCash,
  type Caller,
} from "./support/scenario.ts";

process.env.CONSULTATION_PAYMENT_REQUIRED = "false";

let db: TestDatabase;
let t: TestApp;
let call: Caller;
const DR = "dr-oph";

// Formulaires FICTIFS : ils servent seulement à essayer le moteur.
const EYE = {
  code: "OPH-EXAM",
  fr: "Examen des yeux",
  ar: "فحص العيون",
  departments: ["OPH"],
  sections: [
    {
      fr: "Mesures",
      ar: "القياسات",
      fields: [
        {
          code: "pressure",
          type: "number",
          fr: "Pression",
          ar: "الضغط",
          unit: "mmHg",
          min: 0,
          sides: true,
        },
        {
          code: "lens",
          type: "choice",
          fr: "Cristallin",
          ar: "العدسة",
          sides: true,
          options: [
            { code: "clear", fr: "Clair", ar: "صافية" },
            { code: "opaque", fr: "Opaque", ar: "معتمة" },
          ],
        },
        { code: "glasses", type: "bool", fr: "Porte des lunettes", ar: "يرتدي نظارات" },
        { code: "comment", type: "text", fr: "Commentaire", ar: "ملاحظة" },
      ],
    },
  ],
};
const FUNDUS = {
  code: "OPH-FO-CR",
  fr: "Fond d'œil",
  ar: "قاع العين",
  acts: ["OPH-FO"],
  sections: [
    {
      fr: "Résultat",
      ar: "النتيجة",
      fields: [
        { code: "conclusion", type: "text", fr: "Conclusion", ar: "الخلاصة", required: true },
      ],
    },
  ],
};
const EXTRA = `${ACTS_CSV}CONS-OPH,Consultation d'ophtalmologie,استشارة عيون,3000,OPH,consultation,Responsable test,2026-11-01
OPH-FO,Fond d'œil,فحص قاع العين,3000,OPH,autre,Responsable test,2026-11-01
`;

before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
  await importCatalogs(call);
  await importClinicalCatalogs(call);
  const dept = await call("admin", "POST", "/api/catalog/departments", {
    code: "OPH",
    nameFr: "Ophtalmologie",
    nameAr: "طب العيون",
  });
  assert.equal(dept.status, 201, dept.raw);
  const acts = await call("admin", "POST", "/api/catalog/acts/import", EXTRA);
  assert.deepEqual(acts.body.rejected, [], acts.raw);
  for (const form of [EYE, FUNDUS]) {
    const r = await call("admin", "PUT", "/api/clinical/forms", form);
    assert.equal(r.status, 200, r.raw);
  }
});
after(async () => {
  await t.close();
  await db.drop();
});

async function eyeConsultation() {
  const patient = await newPatient(call, "Yeux");
  const adm = await admitPatient(call, patient.id, { department: "OPH", act: "CONS-OPH" });
  const c = await call(
    "doctor",
    "POST",
    "/api/consultations",
    { patientId: patient.id, encounterId: adm.encounter.id },
    DR,
  );
  assert.equal(c.status, 201, c.raw);
  return { patient, encounterId: adm.encounter.id, path: `/api/consultations/${c.body.id}` };
}

/* ------------------------------------------------------------------ fonctions pures */

test("réponses : chaque type est contrôlé, un champ vidé n'est pas gardé", () => {
  const options = [
    { code: "caries", fr: "Carie", ar: "تسوس" },
    { code: "missing", fr: "Absente", ar: "مفقودة" },
  ];
  const f = (code: string, type: string, more = {}) => ({
    code,
    type,
    fr: code,
    ar: "حقل",
    ...more,
  });
  const form = FormDefinitionSchema.parse({
    code: "ESSAI",
    fr: "Essai",
    ar: "تجربة",
    departments: ["X"],
    sections: [
      {
        fr: "S",
        ar: "ق",
        fields: [
          f("score", "number", { min: 3, max: 15 }),
          f("signs", "multi", { options }),
          f("seen_on", "date"),
          f("teeth", "teeth", { options }),
          f("note", "text"),
          f("pain", "number", { sides: true }),
        ],
      },
    ],
  });
  const ok = checkAnswers(form, {
    score: 3,
    signs: ["caries", "caries"],
    seen_on: "2026-11-01",
    teeth: { "16": ["caries"], "85": ["missing"], "21": [] },
    note: "   ",
    pain: { right: 0, left: null },
  });
  assert.deepEqual(ok, {
    score: 3,
    signs: ["caries"],
    seen_on: "2026-11-01",
    teeth: { "16": ["caries"], "85": ["missing"] },
    pain: { right: 0 },
  });
  assert.equal(describeAnswers(form, ok).at(-1)?.valueFr, "droite : 0");
  const bad: [Record<string, unknown>, string][] = [
    [{ score: 16 }, "score"],
    [{ score: "12" }, "score"],
    [{ signs: ["autre"] }, "signs"],
    [{ seen_on: "2026-02-30" }, "seen_on"],
    [{ teeth: { "19": ["caries"] } }, "teeth"],
    [{ teeth: { "56": ["caries"] } }, "teeth"],
    [{ pain: 4 }, "pain"],
    [{ pain: { middle: 1 } }, "pain"],
    [{ inconnu: 1 }, "inconnu"],
  ];
  for (const [answers, path] of bad)
    assert.throws(
      () => checkAnswers(form, answers),
      (e: { code: string; details: { issues: { path: string }[] } }) =>
        e.code === "validation_error" && e.details.issues.some((i) => i.path === path),
      JSON.stringify(answers),
    );
  assert.throws(() => checkAnswers(form, { note: "" }), { code: "empty_form" });
});

test("définition : incohérences refusées", async () => {
  const field = EYE.sections[0]!.fields[0]!;
  const withFields = (...fields: unknown[]) => ({
    ...EYE,
    sections: [{ fr: "S", ar: "ق", fields }],
  });
  const wrong = [
    { ...EYE, departments: [] },
    withFields(field, field),
    withFields({ code: "x", type: "choice", fr: "x", ar: "س" }),
    withFields({ code: "x", type: "text", fr: "x", ar: "س", unit: "kg" }),
    withFields({ code: "x", type: "number", fr: "x", ar: "س", min: 5, max: 5 }),
    withFields({ code: "x", type: "date", fr: "x", ar: "س", sides: true }),
  ];
  for (const form of wrong) {
    const r = await call("admin", "PUT", "/api/clinical/forms", form);
    assert.equal(r.body.error?.code, "validation_error", r.raw);
  }
  const target = await call("admin", "PUT", "/api/clinical/forms", {
    ...EYE,
    departments: ["ZZZ"],
  });
  assert.equal(target.body.error.code, "unknown_target", target.raw);
});

/* ------------------------------------------------------------------ consultation */

test("examen de consultation : proposé dans son service seulement, corrigé par révision, repris au compte rendu", async () => {
  const c = await eyeConsultation();
  const list = await call("doctor", "GET", `${c.path}/forms`, undefined, DR);
  assert.deepEqual(
    list.body.forms.map((f: { definition: { code: string } }) => f.definition.code),
    ["OPH-EXAM"],
  );
  assert.equal(list.body.forms[0].validated, false);

  const send = (expectedRevision: number, answers: unknown) =>
    call("doctor", "POST", `${c.path}/forms/OPH-EXAM`, { expectedRevision, answers }, DR);
  const first = await send(0, { pressure: { right: 14 }, glasses: false, comment: "a < b" });
  assert.equal(first.status, 201, first.raw);
  assert.equal((await send(0, { glasses: true })).body.error.code, "record_conflict");
  const race = await Promise.all([send(1, { glasses: true }), send(1, { glasses: false })]);
  assert.deepEqual(
    race.map((r) => r.status).sort(),
    [201, 409],
    "une seule saisie simultanée passe",
  );
  const last = await send(2, {
    pressure: { right: 14, left: 17 },
    lens: { left: "opaque" },
    comment: "a < b",
  });
  assert.equal(last.body.revision, 3, last.raw);

  // Une nouvelle version publiée pendant la consultation ne change pas l'examen déjà commencé.
  const v2 = structuredClone(EYE);
  v2.fr = "Examen des yeux (nouveau)";
  const published = await call("admin", "PUT", "/api/clinical/forms", v2);
  assert.deepEqual([published.body.version, published.body.created], [2, true], published.raw);
  assert.equal((await call("admin", "PUT", "/api/clinical/forms", v2)).body.created, false);
  const again = await call("doctor", "GET", `${c.path}/forms`, undefined, DR);
  assert.deepEqual([again.body.forms.length, again.body.forms[0].version], [1, 1]);

  await call("doctor", "POST", `${c.path}/diagnoses`, { code: "E11" }, DR);
  assert.equal((await call("doctor", "POST", `${c.path}/close`, undefined, DR)).status, 200);
  assert.equal((await send(3, { glasses: true })).body.error.code, "consultation_closed");
  const report = await call("doctor", "GET", `${c.path}/report`, undefined, DR);
  assert.match(report.body.html, /Pression : droite : 14 mmHg ; gauche : 17 mmHg/);
  assert.match(report.body.html, /فحص العيون/);
  assert.match(report.body.html, /a &lt; b/, "le texte saisi est échappé");
  const history = await call("doctor", "GET", `/api/patients/${c.patient.id}/specialty-records`);
  assert.deepEqual(
    history.body.records.map((r: { revision: number }) => r.revision),
    [3],
    "seule la dernière révision",
  );
  await assert.rejects(
    db.app.query("update clinical.specialty_records set answers = '{}'"),
    /permission denied|ajout seul/,
  );
});

test("autre service : aucun formulaire, et la saisie est refusée", async () => {
  const patient = await newPatient(call, "General");
  const adm = await admitPatient(call, patient.id);
  const c = await call("doctor", "POST", "/api/consultations", {
    patientId: patient.id,
    encounterId: adm.encounter.id,
  });
  const path = `/api/consultations/${c.body.id}/forms`;
  assert.deepEqual((await call("doctor", "GET", path)).body.forms, []);
  const r = await call("doctor", "POST", `${path}/OPH-EXAM`, {
    expectedRevision: 0,
    answers: { glasses: true },
  });
  assert.equal(r.status, 404, r.raw);
});

/* ------------------------------------------------------------------ acte technique */

test("acte technique : compte rendu lié au ticket payé et commencé, imprimable", async () => {
  const c = await eyeConsultation();
  const order = await call("doctor", "POST", "/api/service-orders", {
    patientId: c.patient.id,
    encounterId: c.encounterId,
    items: [{ actCode: "OPH-FO", quantity: 1 }],
  });
  assert.equal(order.status, 201, order.raw);
  await openCash(call, "caisse-forms");
  const invoices = await call(
    "cashier",
    "GET",
    `/api/billing/invoices?status=pending&orderNumber=${order.body.number}`,
  );
  await t.dispatcher.drain();
  const invoice =
    invoices.body.invoices[0] ??
    (
      await call(
        "cashier",
        "GET",
        `/api/billing/invoices?status=pending&orderNumber=${order.body.number}`,
      )
    ).body.invoices[0];
  const paid = await call(
    "cashier",
    "POST",
    `/api/billing/invoices/${invoice.id}/pay`,
    { method: "cash" },
    "caisse-forms",
  );
  assert.ok(paid.status < 300, paid.raw);
  await t.dispatcher.drain();
  const tickets = await call("nurse", "GET", "/api/department-tickets?department=OPH");
  const ticket = tickets.body.tickets[0];
  const path = `/api/department-tickets/${ticket.id}`;
  const send = (role: "nurse" | "lab", expectedRevision: number, answers: unknown) =>
    call(role, "POST", `${path}/forms/OPH-FO-CR`, { expectedRevision, answers });

  assert.equal((await send("nurse", 0, { conclusion: "x" })).body.error.code, "not_started");
  assert.equal((await call("nurse", "POST", `${path}/start`)).status, 200);
  const forms = await call("nurse", "GET", `${path}/forms`);
  assert.equal(forms.body.forms[0].definition.code, "OPH-FO-CR", forms.raw);
  const early = await call("nurse", "POST", `${path}/complete`);
  assert.equal(early.status, 409, early.raw);
  assert.equal(
    early.body.error.code,
    "result_missing",
    "P9-06 : compte rendu obligatoire avant la fin de la prestation",
  );
  assert.equal(
    (await send("nurse", 0, {})).body.error.code,
    "validation_error",
    "conclusion obligatoire",
  );
  const saved = await send("nurse", 0, { conclusion: "Rétine normale" });
  assert.equal(saved.status, 201, saved.raw);
  assert.equal((await call("nurse", "POST", `${path}/complete`)).status, 200);
  assert.equal((await send("nurse", 1, { conclusion: "Rétine normale, corrigé" })).status, 201);

  const print = await call("doctor", "GET", `/api/specialty-records/${saved.body.id}/print`);
  assert.match(print.body.html, /Conclusion : Rétine normale/);
  assert.match(print.body.html, new RegExp(c.patient.identifier));
});

/* ------------------------------------------------------------------ droits et validation */

test("droits : aucun accès hors des soignants, catalogue réservé à l'administrateur", async () => {
  const c = await eyeConsultation();
  for (const role of ["reception", "cashier", "lab", "pharmacy", "direction", "admin"] as const) {
    assert.equal((await call(role, "GET", `${c.path}/forms`)).status, 403, role);
    assert.equal(
      (await call(role, "GET", `/api/patients/${c.patient.id}/specialty-records`)).status,
      403,
      role,
    );
  }
  assert.equal((await call("doctor", "PUT", "/api/clinical/forms", EYE)).status, 403);
});

test("validation : porte sur la dernière version ; une nouvelle version repart non validée ; retrait possible", async () => {
  const caller = (body: object) =>
    t.app.inject({ method: "PATCH", url: "/api/clinical/forms/OPH-FO-CR", ...body });
  const headers = await t.as("admin");
  const validation = { by: "Dr Référent (test)", on: "2026-11-02" };
  const future = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  for (const wrong of [
    { by: "Dr Référent (test)", on: future },
    { by: " ", on: "2026-11-02" },
  ])
    assert.equal(
      (await caller({ headers, payload: { version: 1, validation: wrong } })).statusCode,
      400,
    );
  const ok = await caller({ headers, payload: { version: 1, validation } });
  assert.equal(ok.json().validated, true, ok.body);
  const v2 = { ...FUNDUS, fr: "Fond d'œil (2)" };
  assert.equal((await call("admin", "PUT", "/api/clinical/forms", v2)).body.validated, false);
  assert.equal((await caller({ headers, payload: { version: 1, validation } })).statusCode, 404);
  const off = await caller({ headers, payload: { version: 2, active: false } });
  assert.equal(off.json().active, false, off.body);
  assert.equal(
    (await caller({ headers: await t.as("doctor"), payload: { version: 2 } })).statusCode,
    403,
  );
});
