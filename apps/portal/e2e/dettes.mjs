/* global window, innerWidth */
// Dettes (P3-02) : sortie autorisée par la direction, dette suivie à la caisse, relevé, signal à l'accueil sans montant,
// encaissement ; urgence non réglée ; arabe et téléphone. Personnes et montants fictifs.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import {
  ACTS_CSV,
  api,
  chromium,
  confirmed,
  importCatalogs,
  login,
  shot,
  sleep,
  settled,
} from "./lib.mjs";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const suffix = String(Date.now()).slice(-6);
const REASON = `Engagement écrit ${suffix}`;
const clean = async (page, what) => {
  await settled(page);
  if (!(await page.evaluate(() => Boolean(window.axe)))) await page.addScriptTag({ path: axePath });
  const bad = await page.evaluate(async () => {
    const r = await window.axe.run("main", { runOnly: ["wcag2a", "wcag2aa", "wcag21aa"] });
    return r.violations.map((v) => `${v.id} : ${v.nodes[0]?.html.slice(0, 160)}`);
  });
  assert.deepEqual(bad, [], `accessibilité ${what}`);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(wide <= 0, `${what} déborde de ${wide} px`);
};
const post = async (user, path, body, expect) =>
  (await api(user, path, { method: "POST", body, expect })).data;
const invoiceOf = async (orderNumber) => {
  for (let i = 0; i < 40; i += 1) {
    const { data } = await api("dev-cashier", `/api/billing/invoices?orderNumber=${orderNumber}`);
    if (data.invoices[0]) return data.invoices[0];
    await sleep(300);
  }
  throw new Error(`facture de ${orderNumber} introuvable`);
};

await importCatalogs();
await api("dev-admin", "/api/catalog/acts/import", {
  method: "POST",
  csv: `${ACTS_CSV}HOSP-1J,Hospitalisation par jour,إيواء ليوم واحد,10000,HOSP,hospitalisation,Responsable test,2026-11-01
HOSP-SOIN,Soins infirmiers du jour,رعاية تمريضية يومية,2000,HOSP,hospitalisation,Responsable test,2026-11-01
`,
  expect: 200,
});
const session = await api("dev-cashier", "/api/billing/cash-sessions/current");
if (!session.data.session) await post("dev-cashier", "/api/billing/cash-sessions/open", {}, 201);

const admitted = async (givenName) => {
  const patient = await post(
    "dev-reception",
    "/api/patients",
    {
      givenName,
      familyName: `Dette${suffix}`,
      sex: "female",
      birthDate: "1988-02-03",
      phone: `0079${suffix}${givenName.length}`,
      confirmNotDuplicate: true,
    },
    201,
  );
  const { encounter } = await post(
    "dev-reception",
    "/api/admissions",
    { patientId: patient.id, departmentCode: "CONS", payerCode: "DIRECT", actCode: "CONS-GEN" },
    201,
  );
  return { patient, encounterId: encounter.id };
};
// Séjour payé au départ, un soin de 2 000 FDJ non réglé, sortie ordonnée.
const a = await admitted("Sortante");
const stay = await post(
  "dev-doctor",
  "/api/stays",
  {
    patientId: a.patient.id,
    encounterId: a.encounterId,
    items: [{ actCode: "HOSP-1J", quantity: 1 }],
  },
  201,
);
const first = await invoiceOf(stay.order.number);
await post("dev-cashier", `/api/billing/invoices/${first.id}/pay`, { method: "cash" }, 200);
const bedCode = `D${suffix}`;
await post(
  "dev-admin",
  "/api/beds",
  { code: bedCode, ward: "Médecine", label: `Lit ${bedCode}` },
  201,
);
let entered = null;
for (let i = 0; i < 20 && entered?.status !== 200; i += 1) {
  entered = await api("dev-nurse", `/api/stays/${stay.id}/admit`, {
    method: "POST",
    body: { bedCode },
  });
  if (entered.status !== 200) await sleep(300);
}
assert.equal(entered.status, 200, "entrée au lit");
await post(
  "dev-nurse",
  `/api/stays/${stay.id}/charges`,
  { actCode: "HOSP-SOIN", quantity: 1 },
  201,
);
await post("dev-doctor", `/api/stays/${stay.id}/discharge`, {}, 200);
// Urgence vitale exécutée avant paiement, sans hospitalisation.
const b = await admitted("Urgente");
const urgent = await post(
  "dev-doctor",
  "/api/service-orders",
  {
    patientId: b.patient.id,
    encounterId: b.encounterId,
    items: [{ actCode: "HOSP-SOIN", quantity: 1 }],
    emergency: { justification: `Justification médicale ${suffix}` },
  },
  201,
);
const urgentInvoice = await invoiceOf(urgent.number);

const browser = await chromium.launch();
try {
  // 1. Direction : la sortie retenue est en haut, sans nom ; le motif est obligatoire.
  const dir = await login(browser, "dev-direction");
  const held = dir.locator(`[data-held='${stay.number}']`);
  await held.waitFor();
  assert.ok(!(await dir.locator("main").innerText()).includes(suffix), "aucun nom à la direction");
  const allow = held.locator("[data-allow-exit]");
  assert.ok(await allow.isDisabled(), "motif obligatoire");
  await held.locator("input").fill(REASON);
  await clean(dir, "sortie à autoriser");
  await shot(dir, "dettes-1-direction");
  await confirmed(dir, () => allow.click(), /impayés/);
  await dir.locator("[data-held-exits] [role=status]", { hasText: stay.number }).waitFor();
  await held.waitFor({ state: "detached" });
  const done = await api("dev-nurse", `/api/stays/${stay.id}`, { expect: 200 });
  assert.equal(done.data.status, "discharged");
  console.log("  ✔ direction : sortie autorisée avec motif, sans nom");

  // 2. Accueil : le patient est signalé, sans montant ; l'admission reste ouverte.
  const desk = await login(browser, "dev-reception");
  await desk.locator("main input[type=search], main .search input").first().fill(`Dette${suffix}`);
  await desk.locator(".list button.row", { hasText: a.patient.identifier }).click();
  const owes = desk.locator("[data-owes]");
  await owes.waitFor();
  assert.doesNotMatch(await owes.innerText(), /FDJ|\d/);
  const admit = desk.locator("main .form .actions button.primary").first();
  assert.ok(await admit.isEnabled(), "admission possible");
  await clean(desk, "accueil");
  await shot(desk, "dettes-2-accueil");
  console.log("  ✔ accueil : facture en attente signalée, sans montant ni blocage");

  // 3. Caisse : recherche, motif, relevé, fichier, encaissement.
  const cash = await login(browser, "dev-cashier");
  await cash.locator("[data-tab='debts']").click();
  // La recherche part après une courte pause : attendre son résultat, comme la personne à la caisse.
  await Promise.all([
    cash.waitForResponse((r) => r.url().includes(`/debts?q=Dette${suffix}`)),
    cash.locator("[data-debts] input[type=search]").fill(`Dette${suffix}`),
  ]);
  // La recherche de patients tolère les fautes : d'autres noms proches peuvent suivre.
  // Le numéro du patient, et non la fin d'un numéro de facture (« F-000049 ») qui aurait les mêmes chiffres.
  const row = cash.locator("[data-debt]", {
    hasText: new RegExp(`(?<!-)${a.patient.identifier}`),
  });
  await row.waitFor();
  const text = await row.innerText();
  assert.ok(text.includes(REASON) && text.includes(stay.number), text);
  const other = cash.locator(`[data-debt='${urgentInvoice.number}']`);
  assert.doesNotMatch(await other.innerText(), /Justification/);
  await clean(cash, "dettes");
  await shot(cash, "dettes-3-caisse");
  const [file] = await Promise.all([
    cash.waitForEvent("download"),
    cash.locator("[data-debts-export]").click(),
  ]);
  const csv = await readFile(await file.path(), "utf8");
  for (const p of [a, b]) assert.ok(csv.includes(p.patient.identifier), "fichier complet");
  await row.locator("[data-debt-print]").click();
  const frame = cash.frameLocator("dialog iframe, [role=dialog] iframe").first();
  await frame.locator("text=Relevé des sommes dues").first().waitFor();
  assert.ok(!(await frame.locator("body").innerText()).includes(REASON));
  await shot(cash, "dettes-4-releve");
  await cash.keyboard.press("Escape");
  await row.locator("[data-debt-pay]").click();
  await row.locator("[data-received]").fill("5000");
  await clean(cash, "encaissement d'une dette");
  await shot(cash, "dettes-5-encaisser");
  await row.locator(".pay button").click();
  await cash.locator("[data-last-payment] [data-change]", { hasText: "3" }).waitFor();
  await row.waitFor({ state: "detached" });
  console.log("  ✔ caisse : dette retrouvée, relevé, fichier, encaissement avec reçu et monnaie");

  // 4. La dette payée disparaît partout ; l'urgence reste au résumé de la direction.
  assert.deepEqual(
    (await api("dev-reception", `/api/billing/patients/${a.patient.id}/debt`)).data,
    { pending: false },
  );
  await dir.reload();
  await dir.locator("[data-debt-row='debts.kind.emergency']").waitFor();
  await dir.locator("[data-direction-debts]").scrollIntoViewIfNeeded();
  await clean(dir, "résumé de la direction");
  await shot(dir, "dettes-6-resume");

  // 5. Arabe sur téléphone.
  const ar = await login(browser, "dev-cashier", "ar", { width: 375, height: 800 });
  await ar.locator("[data-tab='debts']").click();
  await ar.locator(`[data-debt='${urgentInvoice.number}'] [data-debt-pay]`).click();
  await clean(ar, "dettes en arabe sur téléphone");
  await shot(ar, "dettes-7-ar");
  await post(
    "dev-cashier",
    `/api/billing/invoices/${urgentInvoice.id}/pay`,
    { method: "cash" },
    200,
  );
} finally {
  await browser.close();
}
console.log("OK : dettes autorisées, suivies, signalées et encaissées");
