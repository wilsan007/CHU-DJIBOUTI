import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { UserDirectory } from "../src/modules/admin/directory.ts";
import type { PortalConfig } from "../src/modules/portal/service.ts";
import { cardPayload } from "../src/modules/identity/card.ts";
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
  PAYERS_CSV,
  startConsultation,
  type Caller,
} from "./support/scenario.ts";

/* Refus et cas limites que les parcours normaux ne rencontrent pas : chacun doit donner un message précis, jamais une erreur 500. */
process.env.CONSULTATION_PAYMENT_REQUIRED = "false"; // la règle de paiement a ses propres tests
let db: TestDatabase;
let t: TestApp;
let call: Caller;
let directoryFails = false;
const directory: UserDirectory = {
  createUser: async () => {
    throw new Error("panne simulée");
  },
  setEnabled: async () => {
    if (directoryFails) throw new Error("panne simulée");
  },
  setRole: async () => {},
  resetSecondFactor: async () => 0,
};
const CASHIER = "caissier";

before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app, { directory });
  call = makeCaller(t);
  await importCatalogs(call);
  await importClinicalCatalogs(call);
  await openCash(call, CASHIER);
});
after(async () => {
  await t.close();
  await db.drop();
});

type Answer = Awaited<ReturnType<Caller>>;
const refused = (res: Answer, status: number, code: string) => {
  assert.equal(res.status, status, res.raw);
  assert.equal(res.body.error.code, code, res.raw);
};
const day = (offset: number): string =>
  new Date(Date.now() + 3 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
const errorsOf = (res: Answer): string => {
  assert.equal(res.status, 200, res.raw);
  return JSON.stringify(res.body.rejected);
};

/** Demande d'actes payée à la caisse : le ticket du service existe. */
async function paidOrder(actCode: string) {
  const patient = await newPatient(call, "Refus");
  const admission = await admitPatient(call, patient.id);
  const order = await call("doctor", "POST", "/api/service-orders", {
    patientId: patient.id,
    encounterId: admission.encounter.id,
    items: [{ actCode, quantity: 1 }],
  });
  assert.equal(order.status, 201, order.raw);
  await t.dispatcher.drain();
  const pending = await call(
    "cashier",
    "GET",
    `/api/billing/invoices?status=pending&orderNumber=${order.body.number}`,
    undefined,
    CASHIER,
  );
  const paid = await call(
    "cashier",
    "POST",
    `/api/billing/invoices/${pending.body.invoices[0].id}/pay`,
    { method: "cash", receivedAmount: 1_000_000 },
    CASHIER,
  );
  assert.equal(paid.status, 200, paid.raw);
  await t.dispatcher.drain();
  return { patient, order: order.body as { id: string; number: string } };
}

test("fichiers CSV : un autre format est refusé avec la marche à suivre", async () => {
  for (const [role, path, status] of [
    ["admin", "/api/catalog/acts/import", 415],
    ["admin", "/api/catalog/diagnoses/import", 415],
    ["storekeeper", "/api/assets/import", 415],
    ["storekeeper", "/api/stock/items/import", 400],
  ] as const) {
    const res = await call(role, "POST", path, { fichier: "non" });
    refused(res, status, "invalid_body");
    assert.match(res.body.error.message, /text\/csv/);
  }
  refused(
    await call("admin", "POST", "/api/child-health/curves/import", { fichier: "non" }),
    400,
    "validation_error",
  );
});

test("diagnostics : en-tête exact, doublons et libellés manquants signalés ligne par ligne", async () => {
  const send = (csv: string) => call("admin", "POST", "/api/catalog/diagnoses/import", csv);
  refused(await send("code,nom\nA00,Choléra\n"), 400, "invalid_header");
  const errors = errorsOf(
    await send(
      "code,libelle_fr,libelle_ar\nZ01,Test,اختبار\nZ01,Encore,مرة\n,Sans code,بلا رمز\nZ02,,\n",
    ),
  );
  for (const text of ["code en double", "code manquant", "français manquant", "arabe manquant"])
    assert.ok(errors.includes(text), `${text} : ${errors}`);
});

test("médicaments : une fiche par produit, dans le fichier comme dans le catalogue", async () => {
  const head =
    "code,dci,forme,dosage,libelle_ar,classe_allergie,classe_interaction,responsable,date_maj\n";
  const res = await call(
    "admin",
    "POST",
    "/api/catalog/drugs/import",
    `${head}N1,Nouveau,Comprimé,10 mg,,,,Pharmacien,2026-11-01
N2,nouveau,comprimé,10 MG,,,,Pharmacien,2026-11-01
N3,,,,,,,,hier
N4,Paracétamol,Comprimé,500 mg,,,,Pharmacien,2026-11-01
`,
  );
  const errors = errorsOf(res);
  assert.equal(res.body.created, 1);
  for (const text of [
    "même produit déjà présent",
    "DCI manquante",
    "date de mise à jour invalide",
    "existe déjà sous un autre code",
  ])
    assert.ok(errors.includes(text), `${text} : ${errors}`);
});

test("payeurs : réimport sans effet, changement compté, mode strict sans rien appliquer", async () => {
  const send = (csv: string, query = "") =>
    call("admin", "POST", `/api/catalog/payers/import${query}`, csv);
  const same = await send(PAYERS_CSV);
  assert.equal(same.body.unchanged, 3, same.raw);
  const changed = await send(PAYERS_CSV.replace("20%", "30%"));
  assert.equal(changed.body.updated, 1, changed.raw);
  const strict = await send(
    `${PAYERS_CSV}MAUVAIS,Mauvais,سيئ,0.5,Responsable,hier\n`,
    "?strict=true",
  );
  assert.equal(strict.body.applied, false, strict.raw);
  assert.match(errorsOf(strict), /date de mise à jour invalide/);
  assert.equal((await send(PAYERS_CSV)).body.updated, 1, "retour à 20 %");
});

test("services du CHU : code contrôlé ; pas de fermeture tant que des actes en dépendent", async () => {
  const named = { nameFr: "Essai", nameAr: "اختبار" };
  refused(
    await call("admin", "POST", "/api/catalog/departments", { code: "1 bis", ...named }),
    400,
    "invalid_department_code",
  );
  refused(
    await call("admin", "PUT", "/api/catalog/departments/LAB", { active: false }),
    409,
    "department_has_acts",
  );
});

test("ce qui n'est plus au catalogue ne se prescrit, ne se demande et ne se facture plus", async () => {
  const c = await startConsultation(call, "dr-1", "Inactif");
  const off = async (table: string, code: string) =>
    db.owner.query(`update ${table} set active = false where code = $1`, [code]);
  const on = async (table: string, code: string) =>
    db.owner.query(`update ${table} set active = true where code = $1`, [code]);

  await off("catalog.drugs", "MET-500");
  refused(
    await call(
      "doctor",
      "POST",
      "/api/prescriptions",
      {
        patientId: c.patient.id,
        consultationId: c.consultation.id,
        lines: [{ drugCode: "MET-500", dose: 1, perDay: 1, days: 1, route: "oral" }],
        overrides: [],
      },
      "dr-1",
    ),
    409,
    "drug_inactive",
  );
  await on("catalog.drugs", "MET-500");

  await off("catalog.acts", "LAB-NFS");
  refused(
    await call("doctor", "POST", "/api/service-orders", {
      patientId: c.patient.id,
      encounterId: c.encounterId,
      items: [{ actCode: "LAB-NFS", quantity: 1 }],
    }),
    409,
    "act_inactive",
  );
  await on("catalog.acts", "LAB-NFS");

  await off("catalog.payers", "ASSUR");
  const patient = await newPatient(call, "Payeur");
  refused(
    await call("reception", "POST", "/api/admissions", {
      patientId: patient.id,
      departmentCode: "CONS",
      payerCode: "ASSUR",
      actCode: "CONS-GEN",
    }),
    409,
    "payer_inactive",
  );
  await on("catalog.payers", "ASSUR");
});

test("listes simples : demandes d'actes, séjours, praticiens d'un service, carte imprimable", async () => {
  const { patient, order } = await paidOrder("LAB-GLY");
  const mine = await call(
    "doctor",
    "GET",
    `/api/service-orders?patientId=${patient.id}&status=released&limit=5`,
  );
  assert.equal(mine.status, 200, mine.raw);
  assert.deepEqual(
    mine.body.orders.map((o: { id: string }) => o.id),
    [order.id],
  );
  assert.deepEqual((await call("doctor", "GET", "/api/stays?status=admitted")).body.stays, []);
  const practitioners = await call(
    "reception",
    "GET",
    "/api/schedule/practitioners?department=CONS",
  );
  assert.deepEqual(practitioners.body.practitioners, []);
  const card = await call("reception", "GET", `/api/patients/${patient.id}/card/print`);
  assert.equal(card.body.identifier, patient.identifier);
  assert.match(card.body.html, /<svg/);
});

test("laboratoire : chaque étape refuse ce qui n'est pas prêt ou déjà fait", async () => {
  const imported = await call(
    "biologist",
    "POST",
    "/api/lab/tests/import",
    `code,loinc,act_code,libelle_fr,libelle_ar,echantillon,unite,type_valeur,responsable,date_maj
GLY,2345-7,LAB-GLY,Glycémie,سكر الدم,Sérum,mmol/L,numeric,Biologiste test,2026-11-01
ASP,5778-6,LAB-NFS,Aspect,المظهر,Urines,,text,Biologiste test,2026-11-01
`,
  );
  assert.equal(imported.body.imported, 2, imported.raw);
  const tests = (await call("biologist", "GET", "/api/lab/tests")).body.tests;
  assert.deepEqual(
    tests.map((x: { code: string; valueKind: string }) => [x.code, x.valueKind]),
    [
      ["ASP", "text"],
      ["GLY", "numeric"],
    ],
  );
  refused(
    await call("biologist", "PUT", "/api/lab/tests/GLY/ranges", {
      ranges: [
        {
          sex: "any",
          ageMinDays: 0,
          ageMaxDays: 40000,
          low: 6,
          high: 4,
          criticalLow: 1,
          criticalHigh: 9,
        },
      ],
      validatedBy: "Biologiste test",
      validatedOn: "2026-11-01",
    }),
    400,
    "bad_range",
  );

  const { patient } = await paidOrder("LAB-NFS");
  const list = await call("lab", "GET", `/api/lab/requests?patientId=${patient.id}`);
  const request = list.body.requests[0].id as string;
  const collect = () =>
    call("lab", "POST", `/api/lab/requests/${request}/collect`, {
      patientScan: cardPayload(patient.identifier),
      specimenType: "Urines",
    });
  const first = await collect();
  assert.equal(first.status, 201, first.raw);
  const step = (id: string, name: string, body: unknown = {}, sub = "tech-1") =>
    call(
      name === "validate-biological" ? "biologist" : "lab",
      "POST",
      `/api/lab/specimens/${id}/${name}`,
      body,
      sub,
    );
  refused(await step(first.body.id, "validate-technical"), 409, "specimen_not_received");
  const reason = { reason: "Échantillon coagulé" };
  assert.equal((await step(first.body.id, "reject", reason)).status, 200);
  refused(await step(first.body.id, "reject", reason), 409, "already_rejected");

  const second = await collect();
  assert.equal(second.status, 201, second.raw);
  const receive = await call("lab", "POST", "/api/lab/specimens/receive", {
    scan: second.body.payload,
  });
  assert.equal(receive.status, 200, receive.raw);
  const id = second.body.id as string;
  refused(await step(id, "results", { testCode: "ASP", value: 3 }), 400, "text_required");
  const entered = await step(id, "results", { testCode: "ASP", text: "Clair" });
  assert.equal(entered.status, 201, entered.raw);
  refused(await step(id, "reject", reason), 409, "has_results");
  assert.equal((await step(id, "validate-technical")).status, 200);
  refused(await step(id, "validate-technical"), 409, "already_validated");
  const final = await step(id, "validate-biological", {}, "bio-1");
  assert.equal(final.status, 200, final.raw);
  refused(await collect(), 409, "request_completed");
});

test("séjour : entrée, demande, ordre de sortie et départ, chacun à son moment", async () => {
  const acts = await call("admin", "POST", "/api/catalog/acts/import", ACTS_CSV);
  assert.equal(acts.status, 200, acts.raw);
  await call("admin", "POST", "/api/beds", { code: "REF-1", ward: "Médecine", label: "Lit 1" });
  const patient = await newPatient(call, "Sejour");
  const admission = await admitPatient(call, patient.id);
  const created = await call("doctor", "POST", "/api/stays", {
    patientId: patient.id,
    encounterId: admission.encounter.id,
    items: [{ actCode: "HOSP-1J", quantity: 1 }],
    emergency: { justification: "Détresse vitale, exemple de test" },
  });
  assert.equal(created.status, 201, created.raw);
  await t.dispatcher.drain();
  const url = `/api/stays/${created.body.id}`;
  const order = () =>
    call("doctor", "POST", `${url}/orders`, { items: [{ actCode: "LAB-GLY", quantity: 1 }] });
  refused(await order(), 409, "stay_not_admitted");
  refused(await call("doctor", "POST", `${url}/discharge`), 409, "stay_not_admitted");
  refused(await call("nurse", "POST", `${url}/exit`, {}), 409, "discharge_not_ordered");
  const admit = () => call("nurse", "POST", `${url}/admit`, { bedCode: "REF-1" });
  assert.equal((await admit()).status, 200);
  refused(await admit(), 409, "not_awaiting_admission");
  const stays = (await call("doctor", "GET", "/api/stays?status=admitted")).body.stays;
  assert.equal(stays[0].patient.id, patient.id);
});

test("pharmacie : dépôt, ligne et quantité contrôlés avant toute sortie de stock", async () => {
  const c = await startConsultation(call, "dr-1", "Pharmacie");
  const rx = await call(
    "doctor",
    "POST",
    "/api/prescriptions",
    {
      patientId: c.patient.id,
      consultationId: c.consultation.id,
      lines: [{ drugCode: "PAR-500", dose: 1, perDay: 3, days: 2, route: "oral" }],
      overrides: [],
    },
    "dr-1",
  );
  assert.equal(rx.status, 201, rx.raw);
  const dispense = (extra: object) =>
    call("pharmacy", "POST", "/api/pharmacy/dispensations", {
      prescriptionId: rx.body.id,
      depot: "PC",
      ...extra,
    });
  const depots = (await call("pharmacy", "GET", "/api/stock/depots")).body.depots as {
    code: string;
    kind: string;
  }[];
  const other = depots.find((d) => d.kind !== "pharmacy")?.code;
  assert.ok(other);
  refused(await dispense({ depot: other }), 400, "wrong_depot_kind");
  const line = (lineNo: number) => ({ lineNo, quantity: 1 });
  refused(await dispense({ lines: [line(1), line(1)] }), 400, "duplicate_line");
  refused(await dispense({ lines: [line(9)] }), 400, "unknown_line");
});

test("vaccins : même jour et ordre des doses signalés ; réaction saisie par erreur annulée", async () => {
  const child = await call("reception", "POST", "/api/patients", {
    givenName: "Enfant",
    familyName: "Refus",
    sex: "male",
    birthDate: day(-300),
    confirmNotDuplicate: true,
  });
  const url = `/api/patients/${child.body.id}/vaccinations`;
  const dose = (doseNo: number, offset: number, extra: object = {}) =>
    call("nurse", "POST", url, {
      vaccineCode: "HEPB",
      doseNo,
      givenOn: day(offset),
      source: "declared",
      ...extra,
    });
  assert.equal((await dose(2, -100)).status, 201);
  refused(await dose(3, -100), 409, "dose_same_day");
  const disorder = await dose(1, -50);
  assert.equal(disorder.status, 409, disorder.raw);
  assert.match(disorder.raw, /order/);
  const kept = await dose(1, -50, { confirm: ["order"] });
  assert.equal(kept.status, 201, kept.raw);

  const card = (await call("nurse", "GET", url)).body;
  const reaction = await call(
    "nurse",
    "POST",
    `/api/vaccination/doses/${card.doses[0].id}/reactions`,
    { startedOn: day(-40), kinds: ["fever"], severity: "mild" },
  );
  assert.equal(reaction.status, 201, reaction.raw);
  const visit = await call("nurse", "POST", `/api/patients/${child.body.id}/child-health/visits`, {
    visitedOn: day(0),
    reason: "routine",
    weightG: 8000,
  });
  assert.equal(visit.status, 201, visit.raw);
  const printed = await call("nurse", "GET", `/api/patients/${child.body.id}/child-health/print`);
  assert.match(printed.body.html, /HEPB|épatite/);
  const listed = (await call("nurse", "GET", url)).body.reactions[0].id;
  const cancelled = await call("nurse", "POST", `/api/vaccination/reactions/${listed}/void`, {
    reason: "Saisie sur le mauvais enfant",
  });
  assert.equal(cancelled.status, 200, cancelled.raw);
});

test("courbes de croissance : chaque erreur du fichier est nommée ; la liste montre ce qui est chargé", async () => {
  const head = "indicateur,sexe,age_jours,bas,mediane,haut,source,valide_par,date_validation";
  const send = (csv: string) => call("admin", "POST", "/api/child-health/curves/import", csv);
  refused(await send("a,b\n1,2\n"), 400, "invalid_header");
  // Valeurs FICTIVES.
  const end = "Source test,Pédiatre test,2026-01-01";
  const bad = await send(
    [
      head,
      `age,M,0,1,2,3,${end}`,
      `poids,X,0,1,2,3,${end}`,
      `poids,M,9999,1,2,3,${end}`,
      "poids,M,0,1,2,3,,,",
      `poids,M,1,1,2,3,${end}`,
      `poids,M,1,1,2,3,${end}`,
    ].join("\n"),
  );
  const errors = errorsOf(bad);
  for (const text of [
    "indicateur inconnu",
    "sexe inconnu",
    "âge en jours invalide",
    "date manquante",
    "figure deux fois",
  ])
    assert.ok(errors.includes(text), `${text} : ${errors}`);
  assert.equal(bad.body.imported, 0);
  assert.equal((await send(`${head}\npoids,M,0,1,2,3,${end}\n`)).body.imported, 1);
  const { curves } = (await call("admin", "GET", "/api/child-health/curves")).body;
  assert.equal(curves.length, 1);
  assert.equal(curves[0].points, 1);
});

test("patients : téléphone trop court refusé ; un dossier fusionné renvoie vers le bon", async () => {
  refused(
    await call("reception", "POST", "/api/patients", {
      givenName: "Court",
      familyName: "Numero",
      sex: "male",
      birthDate: "1990-01-01",
      phone: "+-()  1",
      confirmNotDuplicate: true,
    }),
    400,
    "validation_error",
  );
  const [kept, merged] = [await newPatient(call, "Garde"), await newPatient(call, "Fusion")];
  await db.owner.query(
    "update identity.patients set status = 'merged', merged_into = $2 where id = $1",
    [merged.id, kept.id],
  );
  const res = await call("reception", "PUT", `/api/patients/${merged.id}/preferences`, {
    reminderOptOut: true,
  });
  refused(res, 409, "patient_merged");
  assert.equal(res.body.error.details.survivorId, kept.id);
});

test("personnel : annuaire en panne, la fiche est gardée et la suite est expliquée", async () => {
  const base = {
    givenName: "Agent",
    familyName: "Refus",
    category: "physician",
    jobTitle: "Médecin généraliste",
    departmentCode: "CONS",
    hiredOn: "2024-01-01",
  };
  const res = await call("hr", "POST", "/api/staff", {
    ...base,
    account: {
      username: "agent.refus",
      email: "agent@exemple.org",
      temporaryPassword: "temporaire-essai",
    },
  });
  refused(res, 502, "account_creation_failed");
  const id = res.body.error.details.memberId as string;
  assert.ok(id);

  // Le compte existe déjà dans l'application (première connexion), puis il est rattaché à la fiche.
  await call("doctor", "GET", "/api/me", undefined, "compte-agent");
  const linked = await call("hr", "POST", `/api/staff/${id}/link`, { userId: "compte-agent" });
  assert.equal(linked.status, 200, linked.raw);
  directoryFails = true;
  const suspended = await call("hr", "POST", `/api/staff/${id}/status`, {
    status: "suspended",
    effectiveOn: day(0),
    reason: "Exemple de test",
  });
  directoryFails = false;
  assert.equal(suspended.status, 200, suspended.raw);
  assert.equal(suspended.body.directorySync, false, suspended.raw);
});

test("commande de stock : un article ne figure qu'une fois", async () => {
  const line = { itemCode: "PAR-500", quantity: 10 };
  refused(
    await call("pharmacy", "POST", "/api/stock/orders", {
      supplier: "Fournisseur test",
      lines: [line, line],
    }),
    400,
    "duplicate_drug",
  );
});

test("espace patient désactivé : aucun code vérifié, aucune session acceptée", async () => {
  const off = await createTestApp(db.app, {
    portal: {
      provider: { send: async () => {} } as unknown as PortalConfig["provider"],
      secret: null,
      resultDelayHours: 0,
    },
  });
  try {
    const verify = await off.app.inject({
      method: "POST",
      url: "/api/portal/otp/verify",
      payload: { identifier: (await newPatient(call, "Portail")).identifier, code: "123456" },
    });
    assert.equal(verify.json().error.code, "portal_disabled", verify.body);
    const session = await off.app.inject({
      method: "GET",
      url: "/api/portal/me",
      headers: { authorization: "Bearer jeton" },
    });
    assert.equal(session.json().error.code, "portal_disabled", session.body);
  } finally {
    await off.close();
  }
});
