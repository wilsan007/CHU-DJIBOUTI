/* global console */
/* eslint-disable no-console */
// Données d'exemple FICTIVES pour la recette et la formation : services, payeurs, actes, analyses (avec plages de référence),
// médicaments, diagnostics, articles de stock, recettes d'actes, lots en stock, lits et quelques patients.
// Rejouable sans dommage (les imports mettent à jour, les créations déjà faites sont ignorées).
// Sans dépendance : utilise seulement fetch. Variables : KEYCLOAK_URL (…/auth ou racine), API_URL, CHU_DEV_USER_PASSWORD.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  acts,
  DATE,
  depotByPrefix,
  departments,
  diagnoses,
  dosages,
  drugs,
  interactions,
  labTests,
  payers,
  recipes,
  RESP,
  stockItems,
} from "./catalog-data.mjs";
import { call } from "./lib.mjs";

const cell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const toCsv = (header, rows) => `${header}\n${rows.map((r) => r.map(cell).join(",")).join("\n")}\n`;

const importCsv = async (user, path, csv, label) => {
  const { data } = await call(user, path, { method: "POST", csv });
  const rejected = data.rejected ?? [];
  console.log(
    `${label} : ${data.imported ?? (data.created ?? 0) + (data.updated ?? 0) + (data.unchanged ?? 0)} traités, ${rejected.length} rejetés`,
  );
  for (const r of rejected.slice(0, 5)) console.log("  rejeté :", JSON.stringify(r));
  if (rejected.length) throw new Error(`${label} : lignes rejetées`);
};

// 1. Services
for (const [code, nameFr, nameAr] of departments)
  await call("dev-admin", "/api/catalog/departments", {
    method: "POST",
    body: { code, nameFr, nameAr },
    allow: [409],
  });
console.log(`Services : ${departments.length} ajoutés aux sept d'origine`);

// 2. Payeurs et actes (les analyses du laboratoire sont aussi des actes « LAB-… »)
await importCsv(
  "dev-admin",
  "/api/catalog/payers/import",
  toCsv(
    "code,libelle_fr,libelle_ar,part_patient,responsable,date_maj",
    payers.map(([c, fr, ar, share]) => [c, fr, ar, share, RESP, DATE]),
  ),
  "Payeurs",
);
const labActs = labTests.map(([code, , fr, ar, , , , tariff]) => [
  `LAB-${code}`,
  fr,
  ar,
  tariff,
  "LAB",
  "laboratoire",
]);
await importCsv(
  "dev-admin",
  "/api/catalog/acts/import",
  toCsv(
    "code,libelle_fr,libelle_ar,tarif_fdj,service,categorie,responsable,date_maj",
    [...acts, ...labActs].map((a) => [...a, RESP, DATE]),
  ),
  "Actes",
);

// 2 bis. Formulaires d'examen spécialisé et comptes rendus d'actes (P9-04). Rejouable : une définition identique ne
// crée pas de nouvelle version.
const formsDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "services",
  "api",
  "data",
  "specialty-forms",
);
let formsPublished = 0;
for (const file of readdirSync(formsDir)
  .filter((f) => f.endsWith(".json"))
  .sort()) {
  const definition = JSON.parse(readFileSync(join(formsDir, file), "utf8"));
  const { data } = await call("dev-admin", "/api/clinical/forms", {
    method: "PUT",
    body: definition,
  });
  if (data.created) formsPublished += 1;
}
console.log(`Formulaires spécialisés : ${formsPublished} nouvelle(s) version(s) publiée(s)`);

// 3. Diagnostics, médicaments, interactions, posologies
await importCsv(
  "dev-admin",
  "/api/catalog/diagnoses/import",
  toCsv("code,libelle_fr,libelle_ar", diagnoses),
  "Diagnostics",
);
await importCsv(
  "dev-admin",
  "/api/catalog/drugs/import",
  toCsv(
    "code,dci,forme,dosage,libelle_ar,classe_allergie,classe_interaction,responsable,date_maj",
    drugs.map((d) => [...d, "Pharmacien démo (A-VALIDER)", DATE]),
  ),
  "Médicaments",
);
for (const [classA, classB, messageFr, messageAr] of interactions)
  await call("dev-admin", "/api/catalog/interactions", {
    method: "PUT",
    body: { classA, classB, messageFr, messageAr, validatedBy: RESP, validatedOn: DATE },
  });
for (const [code, dose, perDay, days, route] of dosages) {
  const known = (await call("dev-admin", `/api/catalog/drugs/${code}/standard-dosages`)).data
    .dosages;
  if (known.length) continue; // les posologies ne sont qu'ajoutées : ne pas les dupliquer à chaque chargement
  await call("dev-admin", `/api/catalog/drugs/${code}/standard-dosages`, {
    method: "POST",
    body: { dose, perDay, days, route, validatedBy: RESP, validatedOn: DATE },
  });
}
console.log(`Interactions : ${interactions.length} ; posologies : ${dosages.length}`);

// 4. Analyses et plages de référence (adulte, tous sexes : EXEMPLES à valider par le biologiste)
await importCsv(
  "dev-biologist",
  "/api/lab/tests/import",
  toCsv(
    "code,loinc,act_code,libelle_fr,libelle_ar,echantillon,unite,type_valeur,responsable,date_maj",
    labTests.map(([code, loinc, fr, ar, specimen, unit, kind]) => [
      code,
      loinc,
      `LAB-${code}`,
      fr,
      ar,
      specimen,
      unit,
      kind,
      "Biologiste démo (A-VALIDER)",
      DATE,
    ]),
  ),
  "Analyses",
);
for (const [code, , , , , , kind, , range] of labTests) {
  if (kind !== "numeric" || !range) continue;
  const [low, high, criticalLow, criticalHigh] = range;
  await call("dev-biologist", `/api/lab/tests/${code}/ranges`, {
    method: "PUT",
    body: {
      ranges: [
        {
          sex: "any",
          ageMinDays: 6570,
          ageMaxDays: 54750,
          low,
          high,
          ...(criticalLow !== null ? { criticalLow } : {}),
          ...(criticalHigh !== null ? { criticalHigh } : {}),
        },
      ],
      validatedBy: "Biologiste démo (VALEURS D'EXEMPLE)",
      validatedOn: DATE,
    },
  });
}
console.log("Plages de référence : posées pour les analyses numériques");

// 5. Stock : articles, dépôts, recettes, lots
await importCsv(
  "dev-storekeeper",
  "/api/stock/items/import",
  toCsv(
    "code,libelle_fr,libelle_ar,famille,unite,responsable,date_maj",
    stockItems.map(([c, fr, ar, family, unit]) => [c, fr, ar, family, unit, RESP, DATE]),
  ),
  "Articles de stock",
);
const depots = (await call("dev-storekeeper", "/api/stock/depots")).data.depots;
const hasDepot = new Set(depots.map((d) => d.code));
for (const [code, name, kind, servesDepartment] of [
  ["URG", "Réserve des urgences", "ward", "URG"],
  ["MAT", "Réserve de la maternité", "ward", "MAT"],
]) {
  if (!hasDepot.has(code)) {
    await call("dev-storekeeper", "/api/stock/depots", {
      method: "POST",
      body: { code, name, kind, servesDepartment },
      allow: [409],
    });
    hasDepot.add(code);
  }
}
for (const [actCode, items] of recipes)
  await call("dev-storekeeper", `/api/stock/recipes/${actCode}`, {
    method: "PUT",
    body: {
      items: items.map(([itemCode, quantity]) => ({ itemCode, quantity })),
      responsible: RESP,
      updatedOn: DATE,
    },
  });
console.log(`Recettes d'actes : ${recipes.length}`);

const stockedDepots = (await call("dev-storekeeper", "/api/stock/depots")).data.depots;
const pharmacy = stockedDepots.find((d) => d.kind === "pharmacy");
const receive = async (depot, lines, tag, user = "dev-storekeeper") => {
  // Un lot déjà reçu (même article, même numéro, même dépôt) n'est pas reçu une seconde fois : le chargement est rejouable.
  const have = new Set(
    (await call("dev-storekeeper", `/api/stock/levels?depot=${depot}`)).data.lots.map(
      (l) => `${l.itemCode}/${l.lotNumber}`,
    ),
  );
  const fresh = lines.filter(([itemCode]) => !have.has(`${itemCode}/${tag}-2026`));
  if (!fresh.length) return;
  await call(user, "/api/stock/receipts", {
    method: "POST",
    body: {
      depot,
      lines: fresh.map(([itemCode, quantity]) => ({
        itemCode,
        lotNumber: `${tag}-2026`,
        expiresOn: "2029-12-31",
        quantity,
      })),
    },
  });
};
if (pharmacy)
  await receive(
    pharmacy.code,
    drugs.map((d) => [d[0], 500]),
    "PH",
    "dev-pharmacy",
  );
const supplyCodes = stockItems.map((i) => i[0]);
for (const depot of ["MG", "LAB", "IMG", "HOSP", "URG", "MAT", "BLOC"]) {
  if (!stockedDepots.some((d) => d.code === depot)) continue;
  const wanted = supplyCodes.filter((c) => {
    const rule = depotByPrefix.find(([prefix]) => c.startsWith(prefix));
    if (depot === "MG") return true;
    return rule ? rule[1] === depot : depot !== "LAB" && depot !== "IMG";
  });
  await receive(
    depot,
    wanted.map((c) => [c, 300]),
    depot,
  );
}
// Médicaments utilisés par des recettes (anesthésique local, ocytocine) dans les services concernés.
for (const depot of ["URG", "MAT", "BLOC"])
  if (stockedDepots.some((d) => d.code === depot))
    await receive(
      depot,
      [
        ["LIDOCAINE", 100],
        ["OXYTO-10", 100],
      ],
      `${depot}-PH`,
      "dev-pharmacy",
    );
console.log("Stock : lots reçus (pharmacie, magasin, services)");

// 6. Biens durables FICTIFS : aucune marque ni numéro de série réel. Rejouable : un code déjà présent est refusé, sans effet.
const assetServices = new Set(
  (await call("dev-storekeeper", "/api/assets/departments")).data.departments.map((d) => d.code),
);
const assets = [
  ["DEMO-IMPR", "Imprimante", "it", "LAB", 0, "Accueil", 1],
  ["DEMO-ARMOIRE", "Armoire à pharmacie", "furniture", "HOSP", 1, "Salle de soins", 2],
  ["DEMO-CHAISE", "Chaise de salle d'attente", "furniture", "CONS", 0, "Attente", 40],
  ["DEMO-PC", "Ordinateur de bureau", "it", "CONS", 0, "Bureau 1", 2],
  ["DEMO-VOITURE", "Voiture de service", "vehicle", null, null, null, 1],
];
for (const [code, label, category, department, floor, room, quantity] of assets)
  await call("dev-storekeeper", "/api/assets", {
    method: "POST",
    body: {
      code,
      label,
      category,
      departmentCode: assetServices.has(department) ? department : null,
      floor,
      room,
      quantity,
    },
    allow: [409],
  });
for (const [code, description, blocking, quantity] of [
  ["DEMO-CHAISE", "Assises déchirées (exemple)", false, 3],
]) {
  const { faults } = (await call("dev-storekeeper", `/api/assets/items/${code}`)).data;
  if (faults.length === 0)
    await call("dev-nurse", `/api/assets/items/${code}/faults`, {
      method: "POST",
      body: { description, blocking, quantity },
    });
}
console.log(`Biens fictifs : ${assets.length}`);

// 6. Lits et patients fictifs
// Plan d'exemple : service, étage, chambre et noms des lits de la chambre. Les cinq premiers lits existent déjà.
const plan = [
  ["Médecine", 1, "101", ["MED-01", "MED-02", "MED-03"]],
  ["Médecine", 1, "102", ["MED-04", "MED-05", "MED-06"]],
  ["Chirurgie", 2, "201", ["CHIR-01", "CHIR-02"]],
  ["Chirurgie", 2, "202", ["CHIR-03", "CHIR-04"]],
  ["Cardiologie", 2, "210", ["CARD-01", "CARD-02"]],
  ["Cardiologie", 3, "301", ["CARD-03"]],
  ["Pédiatrie", 1, "110", ["PED-01", "PED-02", "PED-03"]],
  ["Maternité", 1, "120", ["MAT-L01", "MAT-L02", "MAT-L03"]],
  ["Réanimation", 0, "R1", ["REA-01", "REA-02"]],
  ["Urgences", 0, "U1", ["URG-01", "URG-02"]],
];
for (const [ward, floor, room, codes] of plan)
  for (const code of codes) {
    const place = { ward, floor, room, label: `Lit ${Number(code.match(/\d+$/)[0])}` };
    const made = await call("dev-admin", "/api/beds", {
      method: "POST",
      body: { code, ...place },
      allow: [409],
    });
    if (made.status === 409)
      await call("dev-admin", `/api/beds/${code}`, { method: "PUT", body: place });
  }
const people = [
  ["Amina", "Hassan", "female", "1990-02-03"],
  ["Omar", "Youssouf", "male", "1985-07-21"],
  ["Fatouma", "Ahmed", "female", "2001-11-30"],
  ["Idriss", "Moussa", "male", "1972-05-14"],
];
for (const [givenName, familyName, sex, birthDate] of people) {
  // Rejouable : un patient d'exemple déjà présent n'est pas recréé.
  const q = encodeURIComponent(`${givenName} ${familyName}`);
  const { results } = (await call("dev-reception", `/api/patients?q=${q}`)).data;
  if (results.some((p) => p.familyName === familyName && p.birthDate === birthDate)) continue;
  await call("dev-reception", "/api/patients", {
    method: "POST",
    body: { givenName, familyName, sex, birthDate, confirmNotDuplicate: true },
  });
}

// Une grossesse suivie jusqu'à la naissance, et le carnet du bébé. Personnes et mesures FICTIVES, sans valeur médicale.
const day = (offset) =>
  new Date(Date.now() + 3 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
const nurse = async (path, body) => (await call("dev-nurse", path, { method: "POST", body })).data;
const found = (await call("dev-nurse", "/api/patients?q=Amina%20Hassan")).data;
const mother = found.results.find((p) => p.givenName === "Amina" && p.familyName === "Hassan");
const known = mother
  ? (await call("dev-nurse", `/api/patients/${mother.id}/pregnancies`)).data.pregnancies
  : [];
if (mother && known.length === 0) {
  const pregnancy = await nurse(`/api/patients/${mother.id}/pregnancies`, {
    gravidity: 1,
    parity: 0,
    lastPeriodOn: day(-340),
  });
  const path = `/api/pregnancies/${pregnancy.id}`;
  await nurse(`${path}/visits`, { visitedOn: day(-200), weeks: 20, weightG: 61_000 });
  await nurse(`${path}/visits`, { visitedOn: day(-90), weeks: 35, weightG: 67_500 });
  const birth = await nurse(`${path}/delivery`, {
    deliveredAt: `${day(-60)}T08:30:00+03:00`,
    mode: "vaginal",
    motherOutcome: "well",
    practitioner: "Sage-femme (exemple)",
    newborns: [
      { vitalStatus: "alive", sex: "female", weightG: 3150, lengthCm: 49, headCm: 34, apgar1: 9 },
    ],
  });
  const child = `/api/patients/${birth.newborns[0].patientId}`;
  await call("dev-reception", `${child}/newborn-name`, {
    method: "POST",
    body: { givenName: "Hibo", familyName: "Hassan" },
  });
  for (const [on, weightG, heightCm, headCm] of [
    [day(-45), 3600, 51.5, 35.4],
    [day(-30), 4200, 53.5, 36.5],
    [day(-2), 5100, 57, 38.2],
  ])
    await nurse(`${child}/child-health/visits`, {
      visitedOn: on,
      reason: "routine",
      weightG,
      heightCm,
      headCm,
      feeding: "breast",
    });
  await nurse(`${child}/child-health/results`, {
    doneOn: day(-60),
    results: [
      { itemCode: "birth_general", result: "normal" },
      { itemCode: "birth_hips", result: "recheck", detail: "Exemple" },
      { itemCode: "prev_vitamin_k", result: "done" },
    ],
  });
  await nurse(`${child}/vaccinations`, {
    vaccineCode: "BCG",
    doseNo: 1,
    givenOn: day(-59),
    source: "here",
    lotNumber: "EXEMPLE-1",
    lotExpiresOn: day(200),
  });
}
// Agendas : les deux médecins de démonstration consultent du dimanche au jeudi ; un agenda déjà réglé n'est pas touché.
const agendas = (await call("dev-admin", "/api/schedule/practitioners")).data.practitioners;
for (const [user, displayName, departmentCode] of [
  ["dev-doctor", "Dr Exemple 1", "CONS"],
  ["dev-doctor2", "Dr Exemple 2", "CONS"],
]) {
  const { id } = (await call(user, "/api/me")).data;
  if (agendas.some((p) => p.id === id)) continue;
  const url = `/api/schedule/practitioners/${id}`;
  await call("dev-admin", url, {
    method: "PUT",
    body: { displayName, departmentCode, active: true },
  });
  await call("dev-admin", `${url}/availability`, {
    method: "PUT",
    body: {
      rules: [7, 1, 2, 3, 4].map((weekday) => ({
        weekday,
        start: "08:00",
        end: "12:00",
        slotMinutes: 30,
      })),
    },
  });
}

// Séances : six postes et un programme de dialyse fictif, déjà placé sur quatre semaines ; rien si des postes existent déjà.
const localDay = (shift) =>
  new Date(Date.now() + (3 + shift * 24) * 3_600_000).toISOString().slice(0, 10);
const { stations } = (await call("dev-nurse", `/api/sessions/board?date=${localDay(0)}`)).data;
if (stations.length === 0) {
  for (const [kind, name] of [
    ["dialysis", "Poste 1"],
    ["dialysis", "Poste 2"],
    ["dialysis", "Poste 3"],
    ["dialysis", "Poste 4"],
    ["chemotherapy", "Fauteuil 1"],
    ["chemotherapy", "Fauteuil 2"],
  ])
    await nurse("/api/sessions/stations", { kind, name, note: "Exemple" });
  const patient = (await call("dev-nurse", "/api/patients?q=Idriss%20Moussa")).data.results[0];
  if (patient) {
    const programme = (
      await call("dev-doctor", "/api/sessions/programmes", {
        method: "POST",
        body: {
          patientId: patient.id,
          kind: "dialysis",
          actCode: "NEPH-DIAL",
          indication: "Programme d'exemple",
          weekdays: [1, 3, 6],
          startTime: "07:30",
          durationMinutes: 240,
          startsOn: localDay(1),
          instructions: "Exemple : consignes écrites par le médecin.",
        },
      })
    ).data;
    await nurse(`/api/sessions/programmes/${programme.id}/plan`, {
      from: localDay(1),
      to: localDay(28),
    });
  }
}

console.log(
  "Données d'exemple chargées : services, catalogues, analyses, stock, lits, agendas, postes de séance, 4 patients fictifs et un nouveau-né.",
);
