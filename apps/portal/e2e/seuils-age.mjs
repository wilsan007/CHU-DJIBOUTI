/* global window, innerWidth */
// Seuils des constantes selon l'âge (P2-09) : brouillon sans effet, tranche validée appliquée au nourrisson et pas à l'adulte, aux
// urgences et en consultation ; recouvrement refusé, retrait ; arabe et téléphone. Valeurs FICTIVES, retirées à la fin.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  api,
  chromium,
  confirmed,
  importCatalogs,
  login,
  payPending,
  settled,
  shot,
} from "./lib.mjs";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const suffix = String(Date.now()).slice(-6);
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
const fill = async (form, values) => {
  for (const [key, value] of Object.entries(values)) {
    const field = form.locator(`[data-field='${key}']`);
    if ((await field.evaluate((e) => e.tagName)) === "SELECT") await field.selectOption(value);
    else await field.fill(value);
  }
};
const submit = (form) => form.locator("[data-record-form] button.primary").click();
const nav = (page, name) =>
  page.locator("nav[aria-label='principal'] button", { hasText: name }).first().click();
const removeAll = async () => {
  const { ages } = (await api("dev-admin", "/api/catalog/vital-limits", { expect: 200 })).data;
  for (const a of ages)
    await api("dev-admin", `/api/catalog/vital-limits/${a.kind}/ages/${a.id}`, {
      method: "DELETE",
      expect: 200,
    });
};
const person = async (givenName, birthDate) =>
  (
    await api("dev-reception", "/api/patients", {
      method: "POST",
      body: {
        givenName,
        familyName: `Seuil${suffix}`,
        sex: "male",
        birthDate,
        confirmNotDuplicate: true,
      },
      expect: 201,
    })
  ).data;
const daysAgo = (n) =>
  new Date(Date.now() + 3 * 3_600_000 - n * 86_400_000).toISOString().slice(0, 10);

await importCatalogs();
await api("dev-admin", "/api/catalog/acts/import", {
  method: "POST",
  csv: "code,libelle_fr,libelle_ar,tarif_fdj,service,categorie,responsable,date_maj\nURG-ACC,Consultation aux urgences,استشارة الطوارئ,3000,URG,consultation,Test,2026-11-01\n",
  expect: 200,
});
await api("dev-cashier", "/api/billing/cash-sessions/open", { method: "POST" });
await removeAll();
const baby = await person("Bebe", daysAgo(12));
const adult = await person("Adulte", "1985-03-02");

const browser = await chromium.launch();
let step = "";
try {
  step = "brouillon";
  const adm = await login(browser, "dev-admin");
  await nav(adm, "Catalogues");
  await adm.locator("[data-tab='limits']").click();
  const ages = adm.locator("[data-age-limits]");
  await ages.getByText("Aucune tranche d'âge").waitFor();
  const create = ages.locator("details").first();
  await create.locator("summary").click();
  const draft = {
    kind: "pulse",
    ageMin: "0",
    ageMax: "1",
    ageMaxUnit: "months",
    hardMin: "20",
    warnMin: "50",
    warnMax: "100",
    hardMax: "250",
  };
  await fill(create, draft);
  await submit(create);
  const mine = ages.locator("[data-age-limit='pulse:0-30']");
  await mine.locator("summary:has-text('Brouillon, non appliqué')").waitFor();
  assert.match(
    await mine.locator("summary").textContent(),
    /de 0 jour à moins de 1 mois.*habituel : de 50 à 100/,
  );
  await fill(create, { ...draft, ageMin: "10", ageMax: "2", ageMaxUnit: "years" });
  await submit(create);
  await create
    .locator("[role='alert']:has-text('déjà enregistrée : de 0 jour à moins de 1 mois')")
    .waitFor();
  console.log("OK brouillon créé, recouvrement refusé avec la tranche en cause");

  step = "urgences";
  const visits = {};
  for (const p of [baby, adult])
    visits[p.id] = (
      await api("dev-nurse", "/api/emergency/arrivals", {
        method: "POST",
        body: { patientId: p.id, payerCode: "DIRECT", actCode: "URG-ACC" },
        expect: 201,
      })
    ).data.encounterId;
  const nurse = await login(browser, "dev-nurse");
  await nav(nurse, "Urgences");
  const watch = nurse.locator("[data-visit-panel='open'] [data-surveillance]");
  const observe = async (p, value) => {
    await nurse.locator(`[data-visit='${visits[p.id]}']`).click();
    // Le panneau du bon patient, puis son formulaire (replié dès qu'il y a un relevé).
    await nurse
      .locator("[data-visit-panel='open']", {
        hasText: `${p.id === baby.id ? "Bebe" : "Adulte"} Seuil`,
      })
      .waitFor();
    const form = watch.locator("[data-record-form]");
    const fold = watch.locator("details:has([data-record-form])");
    await fold.waitFor();
    if (!(await fold.evaluate((d) => d.open))) await fold.locator("summary").click();
    await form.locator("[data-field='pulse']").fill(String(value));
    await form.locator("button.primary").click();
  };
  await observe(baby, 120);
  await watch.locator("[data-latest='pulse']", { hasText: "120" }).waitFor();
  assert.equal(await watch.locator("[data-latest='pulse'].unusual").count(), 0, "brouillon ignoré");
  await mine.locator("summary").click();
  assert.equal(await mine.locator("[data-field='ageMaxUnit']").inputValue(), "months");
  await fill(mine, { validatedBy: "Comité fictif", validatedOn: "2026-11-01" });
  await submit(mine);
  await mine.locator("summary:has-text('validé par Comité fictif le 01/11/2026')").waitFor();
  await clean(adm, "réglage des tranches");
  await shot(adm, "seuils-1-reglage");
  await observe(baby, 121);
  const box = nurse.locator("dialog[data-confirm]");
  await box.waitFor();
  assert.match(
    await box.textContent(),
    /Pouls \(\/min\) \(habituel de 50 à 100, pour un âge de 0 jour à moins de 1 mois\)/,
  );
  await settled(nurse);
  await shot(nurse, "seuils-2-urgences");
  await box.locator("[data-confirm-yes]").click();
  await watch.locator("[data-latest='pulse'].unusual", { hasText: "121" }).waitFor();
  await observe(adult, 120);
  await watch.locator("[data-latest='pulse']", { hasText: "120" }).waitFor();
  assert.equal(await box.count(), 0, "rien à confirmer pour un adulte");
  console.log("OK urgences : même pouls, à confirmer pour le nourrisson seulement");

  step = "consultation";
  await api("dev-reception", "/api/admissions", {
    method: "POST",
    body: {
      patientId: baby.id,
      departmentCode: "CONS",
      payerCode: "DIRECT",
      actCode: "CONS-GEN",
    },
    expect: 201,
  });
  await payPending(baby.id);
  const doc = await login(browser, "dev-doctor");
  await doc
    .locator("button.row", { hasText: `Bebe Seuil${suffix}` })
    .first()
    .click();
  await doc.click("button:has-text('Commencer la consultation')");
  const panel = doc.locator("[data-consultation]");
  await panel.waitFor();
  await panel.locator("select[aria-label='Mesure']").selectOption("pulse");
  await panel.locator("input[aria-label='Valeur']").fill("120");
  await panel.locator("button:has-text('Ajouter')").first().click();
  const usual = panel.locator("[data-usual]");
  await usual.waitFor();
  assert.equal(
    await usual.textContent(),
    "habituel de 50 à 100, pour un âge de 0 jour à moins de 1 mois",
  );
  await clean(doc, "consultation");
  await shot(doc, "seuils-3-consultation");
  await doc.locator("button:has-text('je confirme la mesure')").click();
  await panel.locator("[data-vitals] li:has-text('120')").waitFor();
  console.log("OK consultation : le médecin voit les seuils de l'âge");

  step = "arabe, téléphone, retrait";
  const phone = await login(browser, "dev-admin", "ar", { width: 360, height: 800 });
  await nav(phone, "الفهارس");
  await phone.locator("[data-tab='limits']").click();
  await phone.locator("[data-age-limit='pulse:0-30'] summary").click();
  await clean(phone, "arabe, téléphone");
  await shot(phone, "seuils-4-telephone-ar");
  await confirmed(
    adm,
    () => mine.locator("button:has-text('Retirer la tranche')").click(),
    /seuils généraux s'appliqueront de nouveau/,
  );
  await mine.waitFor({ state: "detached" });
  await observe(baby, 122);
  await watch.locator("[data-latest='pulse']", { hasText: "122" }).waitFor();
  console.log("OK seuils selon l'âge");
} catch (error) {
  error.message = `[${step}] ${error.message}`;
  throw error;
} finally {
  await removeAll();
  await browser.close();
}
