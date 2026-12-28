import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  AnyResource,
  CapabilityStatement,
  OperationOutcome,
  RESOURCE_TYPES,
  SearchBundle,
} from "@chu/fhir-types";
import { can, PERMISSIONS, ROLES, type Role } from "../src/auth/permissions.ts";
import { fhirConfigFromEnv } from "../src/modules/fhir/config.ts";
import { cardPayload } from "../src/modules/identity/card.ts";
import { productionProblems } from "../src/production.ts";
import { createTestApp, type TestApp } from "./support/app.ts";
import { admitPatient, newPatient } from "./support/scenario.ts";
import { createWard, type Ward } from "./support/ward.ts";

/** Patients, codes, valeurs et seuils FICTIFS. Le contrôle est celui de `packages/fhir-types`, pas le validateur de HL7. */

const BASE = "https://sih.chu.example/api/fhir";
const DR = "dr-fhir";
let w: Ward;
/** Export allumé, analyses comprises. */
let f: TestApp;
/** Export allumé, analyses fermées (réglage livré). */
let noLab: TestApp;

/* ------------------------------------------------------------------ outils */

async function get(url: string, app = f, roles: Role[] = ["fhir"]) {
  const res = await app.app.inject({
    method: "GET",
    url: url.replace("https://sih.chu.example", ""),
    headers: await app.as(...roles),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.statusCode, body: res.json() as any, raw: res.body, headers: res.headers };
}
/** Recherche complète, page après page ; chaque ressource est contrôlée par le schéma. */
async function search(type: string, patient: string, app = f, count = 200) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const out: any[] = [];
  let url: string | undefined = `/api/fhir/${type}?patient=${patient}&_count=${count}`;
  while (url) {
    const page = await get(url, app);
    assert.equal(page.status, 200, page.raw);
    const b = SearchBundle.parse(page.body);
    out.push(...(b.entry ?? []).map((e) => e.resource));
    url = b.link.find((l) => l.relation === "next")?.url;
    if (!url) assert.equal(out.length, b.total);
  }
  return out;
}
async function refused(url: string, status: number, code: string, app = f, roles?: Role[]) {
  const res = await get(url, app, roles);
  assert.equal(res.status, status, res.raw);
  assert.equal(OperationOutcome.parse(res.body).issue[0]?.code, code);
  assert.match(String(res.headers["content-type"]), /^application\/fhir\+json/);
  return res;
}
const good = async (p: ReturnType<Ward["call"]>) => {
  const res = await p;
  assert.ok(res.status < 300, res.raw);
  return res.body;
};
const audits = async (patientId: string) =>
  (
    await w.db.owner.query<{
      actor_id: string;
      actor_roles: string[];
      entity_type: string;
      entity_id: string | null;
      detail: Record<string, unknown>;
    }>(
      "select actor_id, actor_roles, entity_type, entity_id, detail from audit.log where action = 'fhir.read' and patient_id = $1 order by id",
      [patientId],
    )
  ).rows;

/** Admission payée, puis consultation ouverte dans ce service. */
async function consult(patientId: string, department = "CONS", act = "CONS-GEN") {
  const adm = await admitPatient(w.call, patientId, { department, act });
  await good(
    w.call(
      "cashier",
      "POST",
      `/api/billing/invoices/${adm.invoice.id}/pay`,
      { method: "cash", receivedAmount: 1_000_000 },
      "caissier-w",
    ),
  );
  const c = await good(
    w.call(
      "doctor",
      "POST",
      "/api/consultations",
      { patientId, encounterId: adm.encounter.id },
      DR,
    ),
  );
  const url = `/api/consultations/${c.id}`;
  return {
    id: c.id as string,
    encounterId: adm.encounter.id,
    vital: (kind: string, value: number) =>
      good(w.call("doctor", "POST", `${url}/vitals`, { kind, value }, DR)),
    diagnose: (code: string) =>
      good(w.call("doctor", "POST", `${url}/diagnoses`, { code, primary: true }, DR)),
    prescribe: () =>
      good(
        w.call(
          "doctor",
          "POST",
          "/api/prescriptions",
          {
            patientId,
            consultationId: c.id,
            lines: [{ drugCode: "PAR-500", dose: 1, perDay: 3, days: 5, route: "oral" }],
            overrides: [],
          },
          DR,
        ),
      ),
    close: () => good(w.call("doctor", "POST", `${url}/close`, {}, DR)),
  };
}
/** Demande payée ; renvoie la demande du laboratoire ou de l'imagerie. */
async function ordered(patientId: string, encounterId: string, actCode: string) {
  const order = await good(
    w.call(
      "doctor",
      "POST",
      "/api/service-orders",
      { patientId, encounterId, items: [{ actCode, quantity: 1 }] },
      DR,
    ),
  );
  await w.pay(order.number);
  const [role, path] = actCode.startsWith("LAB") ? ["lab", "lab"] : ["imaging", "imaging"];
  const list = await good(
    w.call(role as Role, "GET", `/api/${path}/requests?patientId=${patientId}`),
  );
  return (list.requests as { id: string; status: string }[]).find(
    (r) => r.status === "pending",
  ) as { id: string };
}
async function analysis(patient: { id: string; identifier: string }, encounterId: string) {
  const request = await ordered(patient.id, encounterId, "LAB-GLY");
  const tech = (path: string, body: unknown) =>
    good(w.call("lab", "POST", `/api/lab/${path}`, body, "tech"));
  const specimen = await tech(`requests/${request.id}/collect`, {
    patientScan: cardPayload(patient.identifier),
    specimenType: "Sérum",
  });
  await tech("specimens/receive", { scan: specimen.payload });
  await tech(`specimens/${specimen.id}/results`, { testCode: "GLY", value: 7.1 });
  return {
    requestId: request.id,
    technical: () => tech(`specimens/${specimen.id}/validate-technical`, {}),
    biological: () =>
      good(
        w.call(
          "biologist",
          "POST",
          `/api/lab/specimens/${specimen.id}/validate-biological`,
          {},
          "bio",
        ),
      ),
  };
}
const freeBed = async (): Promise<string> =>
  (await w.call("nurse", "GET", "/api/beds")).body.beds.find(
    (b: { occupied: boolean; code: string }) => !b.occupied && !b.code.startsWith("PSY"),
  ).code;

before(async () => {
  w = await createWard();
  const config = { baseUrl: BASE, labResults: true };
  f = await createTestApp(w.db.app, { fhir: config });
  noLab = await createTestApp(w.db.app, { fhir: { ...config, labResults: false } });
  await good(
    w.call("admin", "POST", "/api/catalog/departments", {
      code: "PSY",
      nameFr: "Psychiatrie",
      nameAr: "الطب النفسي",
    }),
  );
  await good(
    w.call(
      "admin",
      "POST",
      "/api/catalog/acts/import",
      `code,libelle_fr,libelle_ar,tarif_fdj,service,categorie,responsable,date_maj
CONS-PSY,Consultation de psychiatrie,استشارة نفسية,3000,PSY,consultation,Responsable test,2026-11-01
CONS-URG,Accueil des urgences,استقبال الطوارئ,3000,URG,consultation,Responsable test,2026-11-01
`,
    ),
  );
  await good(
    w.call(
      "admin",
      "POST",
      "/api/catalog/diagnoses/import",
      "code,libelle_fr,libelle_ar\nF99,Trouble fictif d'essai,اضطراب تجريبي\n",
    ),
  );
  await good(
    w.call("admin", "POST", "/api/beds", { code: "PSY-01", ward: "Psychiatrie", label: "Lit 1" }),
  );
  await good(
    w.call(
      "biologist",
      "POST",
      "/api/lab/tests/import",
      `code,loinc,act_code,libelle_fr,libelle_ar,echantillon,unite,type_valeur,responsable,date_maj
GLY,2345-7,LAB-GLY,Glycémie,سكر الدم,Sérum,mmol/L,numeric,Biologiste test,2026-11-01
`,
      "bio",
    ),
  );
  await good(
    w.call(
      "biologist",
      "PUT",
      "/api/lab/tests/GLY/ranges",
      {
        ranges: [{ sex: "any", ageMinDays: 0, ageMaxDays: 54750, low: 3.9, high: 6.1 }],
        validatedBy: "Biologiste test",
        validatedOn: "2026-11-01",
      },
      "bio",
    ),
  );
});
after(async () => {
  await f.close();
  await noLab.close();
  await w.close();
});

/* ------------------------------------------------------------------ porte */

test("éteint par défaut : aucune route ; réglage lu strictement ; https exigé en production", async () => {
  const off = await get("/api/fhir/metadata", w.t);
  assert.equal(off.status, 404);
  assert.equal(off.body.error.code, "not_found");
  assert.equal(fhirConfigFromEnv({}), null);
  assert.equal(fhirConfigFromEnv({ FHIR_BASE_URL: " ", FHIR_LAB_RESULTS: "true" }), null);
  assert.deepEqual(fhirConfigFromEnv({ FHIR_BASE_URL: `${BASE}/` }), {
    baseUrl: BASE,
    labResults: false,
  });
  assert.equal(
    fhirConfigFromEnv({ FHIR_BASE_URL: BASE, FHIR_LAB_RESULTS: "true" })?.labResults,
    true,
  );
  for (const bad of ["oui", "ftp://chu.example/api/fhir", "https://chu.example", `${BASE}?a=1`])
    assert.throws(() => fhirConfigFromEnv({ FHIR_BASE_URL: bad }), /FHIR_BASE_URL/, bad);
  assert.throws(
    () => fhirConfigFromEnv({ FHIR_BASE_URL: BASE, FHIR_LAB_RESULTS: "oui" }),
    /FHIR_LAB_RESULTS/,
  );
  const prod = (url: string) =>
    productionProblems({ CHU_ENV: "prod", FHIR_BASE_URL: url }).some((p) =>
      p.startsWith("FHIR_BASE_URL"),
    );
  assert.equal(prod("http://chu.example/api/fhir"), true);
  assert.equal(prod(BASE), false);
  assert.equal(prod(""), false);
});

test("droit dédié : seul le rôle fhir l'a, il n'a rien d'autre, et ne se donne pas à une personne", async () => {
  for (const role of ROLES) assert.equal(can([role], "fhir:read"), false, role);
  assert.deepEqual(
    PERMISSIONS.filter((p) => can(["fhir"], p)),
    ["fhir:read"],
  );
  const patient = await newPatient(w.call, "Droits");
  for (const url of [
    "/api/fhir/metadata",
    `/api/fhir/Patient/${patient.id}`,
    `/api/fhir/Observation?patient=${patient.id}`,
  ]) {
    for (const role of ROLES) await refused(url, 403, "forbidden", f, [role]);
    await refused(url, 403, "forbidden", f, []);
    await refused(url, 403, "forbidden", f, ["doctor", "fhir"]);
  }
  assert.deepEqual(await audits(patient.id), [], "un refus ne lit rien");
  // Le compte de l'export n'ouvre aucune autre porte.
  assert.equal((await get(`/api/patients/${patient.id}`)).status, 403);
  assert.equal((await get("/api/staff/directory")).status === 200, false);
  const give = await w.call("admin", "PUT", "/api/admin/users/x/role", { role: "fhir" });
  assert.equal(give.status, 400, give.raw);
});

test("sans jeton ou avec un compte désactivé : OperationOutcome 401 et 403", async () => {
  for (const url of ["/api/fhir/metadata", "/api/fhir/Patient/1", "/api/fhir/inconnu/a/b"]) {
    const res = await f.app.inject({ method: "GET", url });
    assert.equal(res.statusCode, 401, res.body);
    assert.equal(OperationOutcome.parse(res.json()).issue[0]?.code, "login");
  }
  const headers = { authorization: `Bearer ${await f.token(["fhir"], { sub: "export-coupe" })}` };
  const read = () => f.app.inject({ method: "GET", url: "/api/fhir/metadata", headers });
  assert.equal((await read()).statusCode, 200);
  await good(
    w.call("admin", "POST", "/api/admin/users/export-coupe/disable", { reason: "fin d'essai" }),
  );
  const cut = await read();
  assert.equal(cut.statusCode, 403, "coupé tout de suite depuis l'écran Comptes");
  assert.equal(OperationOutcome.parse(cut.json()).issue[0]?.code, "forbidden");
});

test("CapabilityStatement : sept types, lecture et recherche seulement ; écriture refusée", async () => {
  const res = await get("/api/fhir/metadata");
  assert.equal(res.status, 200, res.raw);
  const c = CapabilityStatement.parse(res.body);
  assert.deepEqual(
    c.rest[0]?.resource.map((r) => r.type),
    RESOURCE_TYPES,
  );
  assert.equal(res.headers["cache-control"], "no-store");
  assert.ok((await get("/api/fhir/metadata", noLab)).raw.includes("ne sont pas ouverts"));
  for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
    const w2 = await f.app.inject({
      method,
      url: "/api/fhir/Patient/1",
      headers: await f.as("fhir"),
      ...(method === "DELETE" ? {} : { payload: {} }),
    });
    assert.equal(w2.statusCode, 405, w2.body);
    assert.equal(OperationOutcome.parse(w2.json()).issue[0]?.code, "not-supported");
  }
});

test("demandes refusées : type, critère, page, format ; ressource inconnue", async () => {
  const { id } = await newPatient(w.call, "Refus");
  await refused("/api/fhir/Practitioner/1", 404, "not-found");
  await refused("/api/fhir/Practitioner?patient=1", 404, "not-found");
  for (const q of [
    "",
    "?patient=abc",
    `?patient=${id}&patient=${id}`,
    `?patient=${id}&date=2026-01-01`,
    `?patient=${id}&_count=0`,
    `?patient=${id}&_count=-1`,
    `?patient=${id}&_cursor=illisible`,
    `?patient=${id}&_format=xml`,
  ])
    await refused(`/api/fhir/Observation${q}`, 400, "invalid");
  for (const q of ["", "?name=Test", `?_id=${id}&identifier=1`, `?patient=${id}`])
    await refused(`/api/fhir/Patient${q}`, 400, "invalid");
  await refused(`/api/fhir/Patient/${id}?_summary=true`, 400, "invalid");
  const unknown = "00000000-0000-4000-8000-000000000000";
  await refused(`/api/fhir/Observation?patient=${unknown}`, 404, "not-found");
  for (const type of RESOURCE_TYPES)
    for (const x of [unknown, "abc", "vc-1x", "lab-999999", `rx-${unknown}-1`, "%00"])
      await refused(`/api/fhir/${type}/${x}`, 404, "not-found");
  assert.equal((await get(`/api/fhir/Patient/${id}?_format=json`)).status, 200);
});

/* ------------------------------------------------------------------ patient */

test("Patient : identité seule, âge estimé en année, dossier provisoire sans nom inventé", async () => {
  const p = await newPatient(w.call, "Export");
  const res = await get(`/api/fhir/Patient/${p.id}`);
  assert.equal(res.status, 200, res.raw);
  const patient = AnyResource.parse(res.body);
  assert.ok(patient.resourceType === "Patient");
  assert.equal(patient.birthDate, "1985-04-12");
  assert.equal(patient._birthDate, undefined);
  assert.equal(patient.gender, "female");
  assert.deepEqual(patient.name?.[0]?.given, ["Export"]);
  assert.equal(patient.identifier[0]?.value, p.identifier);
  assert.equal(/00 55|phone|telecom/.test(res.raw), false, "le téléphone ne sort pas");

  const estimated = await good(
    w.call("reception", "POST", "/api/patients", {
      givenName: "Estime",
      familyName: "Fictif",
      sex: "male",
      estimatedAge: 40,
      confirmNotDuplicate: true,
    }),
  );
  const e = await get(`/api/fhir/Patient/${estimated.id}`);
  assert.equal(e.body.birthDate, estimated.birthDate.slice(0, 4));
  assert.match(e.body.birthDate, /^\d{4}$/);
  assert.equal(e.body._birthDate.extension[0].valueBoolean, true);
  assert.equal(e.raw.includes("-07-01"), false, "jamais une fausse date de naissance");

  const unknown = await good(
    w.call("doctor", "POST", "/api/patients/provisional", { note: "Tatouage fictif" }),
  );
  const u = await get(`/api/fhir/Patient/${unknown.id}`);
  assert.equal(u.status, 200, u.raw);
  assert.equal(u.body.name, undefined);
  assert.equal(u.body.birthDate, undefined);
  assert.equal(u.body.gender, "unknown");
  assert.equal(u.body.identifier[0].use, "temp");
  assert.equal(/Tatouage|Inconnu/.test(u.raw), false);

  const by = async (q: string) => SearchBundle.parse((await get(`/api/fhir/Patient?${q}`)).body);
  assert.equal((await by(`identifier=${p.identifier}`)).entry?.[0]?.resource.id, p.id);
  assert.equal((await by(`identifier=urn:x-chu:numero-dossier|${p.identifier}`)).total, 1);
  assert.equal((await by(`identifier=urn:autre|${p.identifier}`)).total, 0);
  assert.equal((await by("identifier=999999")).total, 0);
  assert.equal((await by(`_id=${p.id}`)).total, 1);
  assert.equal((await by("_id=inconnu")).total, 0);
});

test("dossier fusionné : le dossier conservé, avec link ; ses données suivent, au nom du dossier conservé", async () => {
  const kept = await newPatient(w.call, "Garde");
  const old = await newPatient(w.call, "Ancien");
  const c = await consult(old.id);
  await c.vital("pulse", 80);
  await c.diagnose("I10");
  await c.close();
  const allergy = await good(
    w.call("doctor", "POST", `/api/patients/${old.id}/allergies`, {
      substanceClass: "penicillin",
      label: "Pénicilline",
      severity: "severe",
    }),
  );
  await good(
    w.call("admin", "POST", "/api/patients/merge", {
      survivorId: kept.id,
      mergedId: old.id,
      reason: "doublon fictif",
    }),
  );
  const res = await get(`/api/fhir/Patient/${old.id}`);
  assert.equal(res.body.id, kept.id);
  assert.deepEqual(res.body.link, [
    { other: { reference: `Patient/${old.id}` }, type: "replaces" },
  ]);
  assert.deepEqual(
    res.body.identifier.map((i: { use: string; value: string }) => [i.use, i.value]),
    [
      ["usual", kept.identifier],
      ["old", old.identifier],
    ],
  );
  const byNumber = await get(`/api/fhir/Patient?identifier=${old.identifier}`);
  assert.equal(byNumber.body.entry[0].resource.id, kept.id);
  for (const asked of [kept.id, `Patient/${old.id}`]) {
    const [pulse] = await search("Observation", asked);
    assert.equal(pulse.subject.reference, `Patient/${kept.id}`);
    const [a] = await search("AllergyIntolerance", asked);
    assert.equal(a.patient.reference, `Patient/${kept.id}`);
    assert.deepEqual(a.note, [{ text: "Gravité enregistrée : sévère." }]);
  }
  const one = await get(`/api/fhir/AllergyIntolerance/${allergy.id}`);
  assert.equal(one.body.patient.reference, `Patient/${kept.id}`);
  const log = await audits(kept.id);
  assert.ok(log.some((l) => l.detail.askedFor === old.id));
  assert.deepEqual(await audits(old.id), []);
  await good(
    w.call("doctor", "POST", `/api/allergies/${allergy.id}/void`, { reason: "saisie par erreur" }),
  );
  await refused(`/api/fhir/AllergyIntolerance/${allergy.id}`, 404, "not-found");
  assert.deepEqual(await search("AllergyIntolerance", kept.id), []);
});

/* ------------------------------------------------------------------ dossier de soins */

test("consultation : rien avant la clôture, puis constantes, diagnostic, ordonnance et passage", async () => {
  const p = await newPatient(w.call, "Consulte");
  const c = await consult(p.id);
  await c.vital("temperature", 38.5);
  await c.vital("weight", 60);
  await c.diagnose("N39.0");
  assert.deepEqual(await search("Observation", p.id), []);
  assert.deepEqual(await search("Condition", p.id), []);
  const rx = await c.prescribe();
  await c.close();

  const vitals = await search("Observation", p.id);
  const temperature = vitals.find((v) => v.code.coding[0].code === "temperature");
  assert.deepEqual(temperature.valueQuantity, {
    value: 38.5,
    unit: "°C",
    system: "http://unitsofmeasure.org",
    code: "Cel",
  });
  assert.equal(temperature.encounter.reference, `Encounter/${c.encounterId}`);
  assert.equal(JSON.stringify(vitals).includes("loinc"), false, "aucun code LOINC inventé");

  const [condition] = await search("Condition", p.id);
  assert.deepEqual(condition.code, {
    coding: [{ system: "urn:x-chu:diagnostic", code: "N39.0" }],
    text: "Infection urinaire",
  });
  assert.equal(condition.id.includes("N39"), false, "l'adresse ne dit pas le diagnostic");

  const [line] = await search("MedicationRequest", p.id);
  assert.equal(line.status, "active");
  assert.equal(line.groupIdentifier.value, rx.number);
  assert.equal(line.medicationCodeableConcept.coding[0].code, "PAR-500");
  assert.equal(line.dosageInstruction[0].timing.repeat.frequency, 3);
  assert.equal(line.dispenseRequest.quantity.value, 15);

  const [encounter] = await search("Encounter", p.id);
  assert.equal(encounter.id, c.encounterId);
  assert.equal(encounter.class.code, "AMB");
  assert.equal(encounter.serviceType.text, "Consultation externe");
  assert.equal(/DIRECT|payer|2000/.test(JSON.stringify(encounter)), false, "ni payeur ni montant");

  // Chaque ressource d'une recherche se relit seule, à l'identique.
  for (const r of [...vitals, condition, line, encounter])
    assert.deepEqual((await get(`/api/fhir/${r.resourceType}/${r.id}`)).body, r);
});

test("séjour : hospitalisation, relevé corrigé remplacé, médicament ; un soin n'est pas un médicament", async () => {
  const stay = await w.stay(await freeBed());
  const url = `/api/stays/${stay.id}`;
  const nurse = (body: unknown) => good(w.call("nurse", "POST", `${url}/nursing-records`, body));
  const wrong = await nurse({ note: "Note privée", vitals: [{ kind: "systolic", value: 180 }] });
  await nurse({
    vitals: [{ kind: "systolic", value: 120 }],
    corrects: wrong.id,
    correctionReason: "faute de frappe",
  });
  const drug = await good(
    w.call("doctor", "POST", `${url}/treatments`, {
      kind: "medication",
      drugCode: "PAR-500",
      dose: 1,
      route: "oral",
      times: ["08:00", "20:00"],
      instructions: "Après le repas",
    }),
  );
  await good(
    w.call("doctor", "POST", `${url}/treatments`, {
      kind: "care",
      label: "Pansement fictif",
      asNeeded: true,
    }),
  );
  const vitals = await search("Observation", stay.patientId);
  assert.deepEqual(
    vitals.map((v) => [v.valueQuantity.value, v.encounter.reference]),
    [[120, `Encounter/${stay.id}`]],
  );
  await refused(`/api/fhir/Observation/vs-${wrong.id}-systolic`, 404, "not-found");

  const encounters = await search("Encounter", stay.patientId);
  const inpatient = encounters.find((e) => e.id === stay.id);
  assert.equal(encounters.length, 2);
  assert.equal(inpatient.class.code, "IMP");
  assert.equal(inpatient.status, "in-progress");
  assert.ok(encounters.some((e) => inpatient.partOf.reference === `Encounter/${e.id}`));

  const read = () => get(`/api/fhir/MedicationRequest/tx-${drug.id}`);
  const active = (await read()).body;
  assert.equal(active.status, "active");
  assert.deepEqual(active.dosageInstruction[0].timing.repeat.timeOfDay, ["08:00:00", "20:00:00"]);
  assert.match(active.dosageInstruction[0].text, /Après le repas$/);
  await good(
    w.call("doctor", "POST", `/api/treatments/${drug.id}/stop`, { reason: "motif privé fictif" }),
  );
  const stopped = await read();
  assert.equal(stopped.body.status, "stopped");
  assert.equal(stopped.raw.includes("motif privé"), false);
  assert.equal((await search("MedicationRequest", stay.patientId)).length, 1);
});

test("urgences : constantes sans note ; un relevé annulé disparaît ; un décès n'est jamais dit", async () => {
  const p = await newPatient(w.call, "Urgence");
  const visit = await good(
    w.call("nurse", "POST", "/api/emergency/arrivals", {
      payerCode: "DIRECT",
      actCode: "CONS-URG",
      patientId: p.id,
    }),
  );
  const url = `/api/emergency/visits/${visit.encounterId}`;
  const observe = (value: number) =>
    good(
      w.call("nurse", "POST", `${url}/observations`, {
        note: "Note privée",
        observedAt: new Date().toISOString(),
        vitals: [{ kind: "pulse", value }],
      }),
    );
  await observe(90);
  await observe(100);
  const both = await search("Observation", p.id);
  assert.equal(both.length, 2);
  const wrong = both.find((v) => v.valueQuantity.value === 100);
  const recordId = wrong.id.slice("vu-".length, -"-pulse".length);
  await good(
    w.call("nurse", "POST", `/api/emergency/observations/${recordId}/void`, {
      reason: "mauvais patient",
    }),
  );
  await refused(`/api/fhir/Observation/${wrong.id}`, 404, "not-found");
  await good(
    w.call("doctor", "POST", `${url}/decisions`, {
      outcome: "death",
      note: "Cause fictive secrète",
      happenedAt: new Date().toISOString(),
    }),
  );
  const [encounter] = await search("Encounter", p.id);
  assert.equal(encounter.class.code, "EMER");
  for (const type of RESOURCE_TYPES.filter((t) => t !== "Patient"))
    assert.equal(
      /Cause fictive|death|deceased|décès|Note privée/i.test(
        JSON.stringify(await search(type, p.id)),
      ),
      false,
      type,
    );
  assert.equal(/deceased/.test((await get(`/api/fhir/Patient/${p.id}`)).raw), false);
});

/* ------------------------------------------------------------------ analyses et imagerie */

test("analyses : invisibles avant la validation biologique ; jamais sans le second réglage", async () => {
  const p = await newPatient(w.call, "Analyse");
  const c = await consult(p.id);
  const a = await analysis(p, c.encounterId);
  const id = (await w.db.owner.query<{ id: string }>("select max(id)::text as id from lab.results"))
    .rows[0]?.id;
  const report = `/api/fhir/DiagnosticReport/lab-${a.requestId}`;
  const hidden = async () => {
    assert.deepEqual(await search("Observation", p.id), []);
    assert.deepEqual(await search("DiagnosticReport", p.id), []);
    await refused(`/api/fhir/Observation/lab-${id}`, 404, "not-found");
    await refused(report, 404, "not-found");
  };
  await hidden();
  await a.technical();
  await hidden();
  await a.biological();

  const [o] = await search("Observation", p.id);
  assert.equal(o.id, `lab-${id}`);
  assert.deepEqual(o.code.coding, [
    { system: "http://loinc.org", code: "2345-7" },
    { system: "urn:x-chu:analyse", code: "GLY" },
  ]);
  assert.deepEqual(o.valueQuantity, { value: 7.1, unit: "mmol/L" });
  assert.equal(o.interpretation[0].coding[0].code, "H");
  assert.deepEqual(o.referenceRange, [
    { low: { value: 3.9, unit: "mmol/L" }, high: { value: 6.1, unit: "mmol/L" } },
  ]);
  const r = (await get(report)).body;
  assert.equal(r.status, "final");
  assert.deepEqual(r.result, [{ reference: `Observation/lab-${id}` }]);

  assert.deepEqual(await search("Observation", p.id, noLab), []);
  assert.deepEqual(await search("DiagnosticReport", p.id, noLab), []);
  await refused(`/api/fhir/Observation/lab-${id}`, 404, "not-found", noLab);
  await refused(report, 404, "not-found", noLab);
});

test("imagerie : rien avant le compte rendu, puis la dernière version", async () => {
  const p = await newPatient(w.call, "Radio");
  const c = await consult(p.id);
  const exam = await ordered(p.id, c.encounterId, "IMG-RX");
  const act = (path: string, body: unknown = {}) =>
    good(w.call("imaging", "POST", `/api/imaging/requests/${exam.id}/${path}`, body));
  await act("perform");
  assert.deepEqual(await search("DiagnosticReport", p.id), []);
  await act("report", { findings: "Première lecture", conclusion: "Première conclusion" });
  assert.equal((await search("DiagnosticReport", p.id, noLab))[0].status, "final");
  await act("report", { findings: "Radio été relue", conclusion: "Conclusion corrigée" });
  const [r] = await search("DiagnosticReport", p.id);
  assert.equal(r.status, "amended");
  assert.equal(r.conclusion, "Conclusion corrigée");
  const text = Buffer.from(r.presentedForm[0].data, "base64").toString("utf8");
  assert.equal(text, "Radio été relue\n\nConclusion : Conclusion corrigée");
});

/* ------------------------------------------------------------------ données protégées */

test("psychiatrie : rien de ce qui touche ce passage ne sort, et l'export ne le dit pas", async () => {
  const p = await newPatient(w.call, "Protege");
  const psy = await consult(p.id, "PSY", "CONS-PSY");
  await psy.vital("pulse", 77);
  await psy.diagnose("I10");
  const rx = await psy.prescribe();
  const a = await analysis(p, psy.encounterId);
  await a.technical();
  await a.biological();
  await psy.close();
  // Le même jour, un autre service : lui sort, sauf un diagnostic de santé mentale.
  const other = await consult(p.id);
  await other.vital("pulse", 88);
  await other.diagnose("F99");
  await other.diagnose("J06");
  await other.close();

  assert.deepEqual(
    (await search("Observation", p.id)).map((v) => v.valueQuantity.value),
    [88],
  );
  assert.deepEqual(
    (await search("Condition", p.id)).map((x) => x.code.coding[0].code),
    ["J06"],
  );
  assert.deepEqual(
    (await search("Encounter", p.id)).map((e) => e.id),
    [other.encounterId],
  );
  assert.deepEqual(await search("MedicationRequest", p.id), []);
  assert.deepEqual(await search("DiagnosticReport", p.id), []);
  for (const path of [
    `Encounter/${psy.encounterId}`,
    `MedicationRequest/rx-${rx.id}-1`,
    `DiagnosticReport/lab-${a.requestId}`,
  ]) {
    const hidden = await refused(`/api/fhir/${path}`, 404, "not-found");
    const missing = await refused("/api/fhir/Encounter/abc", 404, "not-found");
    assert.equal(hidden.raw, missing.raw, "même réponse que pour une donnée qui n'existe pas");
  }
  const log = JSON.stringify(await audits(p.id));
  assert.equal(/PSY|I10|F99|J06|Trouble/.test(log), false, "l'audit ne cite aucun contenu médical");
});

test("lit de psychiatrie : le séjour reste protégé, même après un transfert dans une autre unité", async () => {
  const stay = await w.stay("PSY-01");
  await good(
    w.call("nurse", "POST", `/api/stays/${stay.id}/nursing-records`, {
      vitals: [{ kind: "pulse", value: 70 }],
    }),
  );
  await good(
    w.call("nurse", "POST", `/api/stays/${stay.id}/move`, {
      bedCode: await freeBed(),
      reason: "transfert fictif",
    }),
  );
  assert.deepEqual(await search("Encounter", stay.patientId), []);
  assert.deepEqual(await search("Observation", stay.patientId), []);
  await refused(`/api/fhir/Encounter/${stay.id}`, 404, "not-found");
});

/* ------------------------------------------------------------------ pages et traces */

test("pages : ni trou ni doublon, même quand des relevés s'ajoutent entre deux pages", async () => {
  const p = await newPatient(w.call, "Pages");
  const c = await consult(p.id);
  for (let i = 0; i < 7; i += 1) await c.vital("pulse", 60 + i);
  await c.diagnose("I10");
  await c.close();
  // Même heure pour tous : seul l'identifiant les départage.
  assert.equal((await search("Observation", p.id, f, 3)).length, 7);
  const ids = (b: { entry: { resource: { id: string } }[] }) => b.entry.map((e) => e.resource.id);
  const first = (await get(`/api/fhir/Observation?patient=${p.id}&_count=4`)).body;
  assert.equal(first.total, 7);
  const later = await consult(p.id);
  await later.vital("pulse", 99);
  await later.diagnose("I10");
  await later.close();
  const next = first.link.find((l: { relation: string }) => l.relation === "next").url;
  assert.ok(next.startsWith(`${BASE}/Observation?`));
  const second = (await get(next)).body;
  assert.equal(second.link.length, 1, "dernière page");
  assert.equal(new Set([...ids(first), ...ids(second)]).size, 7);
  assert.equal(
    (await get(second.link[0].url)).body.entry.length,
    3,
    "le lien « self » redonne la page",
  );
  const big = await get(`/api/fhir/Observation?patient=${p.id}&_count=100000`);
  assert.ok(big.body.link[0].url.includes("_count=200"), "plafonné");
});

test("chaque lecture est tracée ; si la trace échoue, rien ne sort", async () => {
  const p = await newPatient(w.call, "Trace");
  await get(`/api/fhir/Patient/${p.id}`);
  await search("Encounter", p.id);
  await get(`/api/fhir/Patient?identifier=${p.identifier}`);
  const log = await audits(p.id);
  assert.deepEqual(
    log.map((l) => [l.entity_type, l.detail]),
    [
      ["fhir_Patient", {}],
      ["fhir_Encounter", { returned: 0 }],
      ["fhir_Patient", { returned: 1 }],
    ],
  );
  assert.ok(log.every((l) => l.actor_id === "sub-fhir" && l.actor_roles.join() === "fhir"));

  await w.db.owner.query("revoke insert on audit.log from chu_app");
  try {
    for (const url of [
      `/api/fhir/Patient/${p.id}`,
      `/api/fhir/Encounter?patient=${p.id}`,
      `/api/fhir/Patient?_id=${p.id}`,
    ]) {
      const res = await refused(url, 500, "exception");
      assert.equal(/Trace|permission denied/.test(res.raw), false);
    }
  } finally {
    await w.db.owner.query("grant insert on audit.log to chu_app");
  }
  assert.equal((await audits(p.id)).length, 3);
});
