/* global window, innerWidth */
// Repas (P5-06) : réglages fictifs saisis par l'administrateur, régime et allergie du patient, commande de l'unité, feuille de
// cuisine sans nom, impressions, jeûne après la préparation, distribution ; arabe et téléphone. Personnes et valeurs fictives.
// À la fin : le patient est sorti, son lit est libre, les réglages de l'essai sont retirés.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  ACTS_CSV,
  api,
  chromium,
  importCatalogs,
  login,
  payPending,
  settled,
  shot,
  sleep,
} from "./lib.mjs";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const suffix = String(Date.now()).slice(-6);
const NAME = `Repas${suffix}`;
const MEAL = `E2E-${suffix}`;
const FOOD = `aliment-${suffix}`;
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
  const raw = (await page.textContent("main")).match(/\b(meals|kitchen)\.[a-zA-Z_.]+/);
  assert.equal(raw, null, `${what} : texte non traduit ${raw?.[0]}`);
};
const nav = (page, icon) =>
  page.locator(`nav[aria-label='principal'] button:has(.icon-${icon})`).first().click();
const fill = (box, values) =>
  Object.entries(values).reduce(
    (done, [k, v]) => done.then(() => box.locator(`[data-field='${k}']`).fill(v)),
    Promise.resolve(),
  );
const labels = (name) => ({ labelFr: `${name} ${suffix}`, labelAr: `تجريبي ${suffix}` });

const browser = await chromium.launch();
let step = "";
let stay = null;
let patient = null;
const setting = (path, extra = {}, active = false) =>
  api("dev-admin", `/api/meals/${path}`, {
    method: "PUT",
    body: { ...labels("Essai"), ...extra, active },
    expect: 200,
  });
try {
  step = "réglages";
  const admin = await login(browser, "dev-admin");
  await nav(admin, "catalog");
  await admin.click("[data-tab='meals']");
  const add = async (kind, values) => {
    const card = admin.locator(`[data-setting-list='${kind}']`);
    await card.locator("[data-add-setting]").click();
    await fill(card, values);
    await card.locator("[data-record-form] button.primary").click();
    await card.locator(`[data-setting='${values.code}']`).waitFor();
  };
  await add("services", { code: MEAL, ...labels("Repas") });
  await add("diets", { code: MEAL, ...labels("Régime") });
  await add("allergens", { code: FOOD, ...labels("Aliment") });
  assert.match(
    await admin.locator(`[data-setting-list='diets'] [data-setting='${MEAL}']`).textContent(),
    /à valider/,
  );
  await shot(admin, "repas-reglages");
  await clean(admin, "réglages");
  console.log("OK réglages saisis, affichés « à valider »");

  step = "patient au lit";
  await importCatalogs();
  await api("dev-admin", "/api/catalog/acts/import", {
    method: "POST",
    csv: `${ACTS_CSV}HOSP-1J,Hospitalisation par jour,إيواء ليوم واحد,10000,HOSP,hospitalisation,Responsable test,2026-11-01\n`,
    expect: 200,
  });
  await api("dev-cashier", "/api/billing/cash-sessions/open", { method: "POST" });
  patient = (
    await api("dev-reception", "/api/patients", {
      method: "POST",
      body: {
        givenName: "Essai",
        familyName: NAME,
        sex: "female",
        birthDate: "1980-01-01",
        phone: `77 ${suffix.slice(0, 2)} ${suffix.slice(2, 4)} ${suffix.slice(4, 6)}`,
        confirmNotDuplicate: true,
      },
      expect: 201,
    })
  ).data;
  const { data: adm } = await api("dev-reception", "/api/admissions", {
    method: "POST",
    body: {
      patientId: patient.id,
      departmentCode: "CONS",
      payerCode: "DIRECT",
      actCode: "CONS-GEN",
    },
    expect: 201,
  });
  stay = (
    await api("dev-doctor", "/api/stays", {
      method: "POST",
      body: {
        patientId: patient.id,
        encounterId: adm.encounter.id,
        items: [{ actCode: "HOSP-1J", quantity: 1 }],
      },
      expect: 201,
    })
  ).data;
  const { data: beds } = await api("dev-nurse", "/api/beds", { expect: 200 });
  const bed = beds.beds.find((b) => !b.stay);
  assert.ok(bed, "aucun lit libre");
  for (let i = 0; ; i += 1) {
    await payPending(patient.id);
    const { status } = await api("dev-nurse", `/api/stays/${stay.id}/admit`, {
      method: "POST",
      body: { bedCode: bed.code },
    });
    if (status === 200) break;
    assert.ok(i < 40, `entrée au lit refusée : ${status}`);
    await sleep(500);
  }
  for (const [substanceClass, label] of [
    [FOOD, `Allergie connue ${suffix}`],
    [`inconnue-${suffix}`, `Allergie inconnue ${suffix}`],
  ])
    await api("dev-doctor", `/api/patients/${patient.id}/allergies`, {
      method: "POST",
      body: { substanceClass, label, severity: "severe" },
      expect: 201,
    });

  step = "régime et allergies du séjour";
  const nurse = await login(browser, "dev-nurse");
  await nav(nurse, "hosp");
  await nurse.locator(".list button", { hasText: NAME }).first().click();
  await nurse.locator("[data-stay-panel] [data-tab='meals']").click();
  const diet = nurse.locator("[data-stay-diet]");
  await diet.locator("[data-field='dietCode']").selectOption(MEAL);
  await diet.locator("[data-field='note']").fill(`Couper ${suffix}`);
  await diet.locator("button.primary").click();
  await diet.locator("[data-current-diet]", { hasText: `Régime ${suffix}` }).waitFor();
  const unknown = nurse.locator("[data-allergy-state='to_sort']");
  assert.equal(await unknown.locator("button.primary").isDisabled(), true);
  await unknown.locator("input").fill(`Mangue ${suffix}`);
  await shot(nurse, "repas-sejour");
  await clean(nurse, "repas du séjour");
  await unknown.locator("button.primary").click();
  await unknown.waitFor({ state: "detached" });
  assert.equal(await nurse.locator("[data-allergy-state='sent']").count(), 2);
  console.log("OK régime noté, allergie inconnue triée par un soignant");

  step = "commande de l'unité";
  await nurse.locator(".subtabs [data-tab='meals']").first().click();
  await nurse.selectOption("[data-meal-ward]", bed.ward);
  await nurse.selectOption("[data-meal-service]", MEAL);
  const waiting = nurse.locator("[data-to-order]");
  await waiting.locator(`[data-meal-line='${stay.number}']`).waitFor();
  // Les patients laissés par d'autres scénarios peuvent avoir une opération ce jour : le soignant confirme.
  for (const box of await waiting.locator("[data-confirm-eat]").all()) await box.check();
  await shot(nurse, "repas-commande");
  await clean(nurse, "commande de l'unité");
  await nurse.click("[data-validate-ward]");
  await nurse.locator("[data-validated]").waitFor();
  const row = nurse.locator(`[data-ordered] [data-meal-line='${stay.number}']`);
  await row.waitFor();
  assert.equal(await row.locator("[data-distribute]").count(), 0, "rien n'est encore préparé");

  step = "cuisine";
  const cook = await login(browser, "dev-kitchen");
  const seen = [];
  cook.on("response", (r) => {
    if (r.url().includes("/api/meals/kitchen")) seen.push(r.text().catch(() => ""));
  });
  await nav(cook, "kitchen");
  await cook.selectOption("[data-meal-service]", MEAL);
  const line = cook.locator(`[data-line='${stay.number}']`);
  await line.waitFor();
  const text = await line.textContent();
  for (const part of [bed.code, `Régime ${suffix}`, `Aliment ${suffix}`, `Mangue ${suffix}`])
    assert.ok(text.includes(part), `la cuisine doit lire « ${part} »`);
  await cook.click("[data-prepare]");
  await cook.locator("[data-sheet-version='1']").waitFor();
  assert.equal(await cook.locator("[data-prepare]").isDisabled(), true, "rien de nouveau");
  await shot(cook, "repas-cuisine");
  await clean(cook, "cuisine");
  for (const kind of ["sheet", "labels"]) {
    await cook.click(`[data-print='${kind}']`);
    const frame = cook.frameLocator("dialog iframe");
    await frame.getByText(bed.code).first().waitFor();
    assert.equal((await frame.locator("body").textContent()).includes(NAME), false);
    await shot(cook, `repas-impression-${kind}`);
    await cook.locator("dialog [data-autofocus]").click();
  }

  step = "à jeun après la préparation";
  const { data: fast } = await api("dev-doctor", `/api/stays/${stay.id}/fasts`, {
    method: "POST",
    body: { reason: `Motif caché ${suffix}` },
    expect: 201,
  });
  assert.equal(fast.toCall.length, 1, "l'écran demande d'appeler la cuisine");
  const change = cook.locator(`[data-change='${stay.number}']`);
  await change.locator(".flag.critical").waitFor({ timeout: 25_000 });
  await shot(cook, "repas-changement");
  await clean(cook, "changement en cuisine");
  await cook.click("[data-prepare]");
  await change.waitFor({ state: "detached" });
  await api("dev-doctor", `/api/meals/fasts/${fast.id}/lift`, { method: "POST", expect: 200 });
  await change.waitFor({ timeout: 25_000 });
  await cook.click("[data-prepare]");
  await change.waitFor({ state: "detached" });
  const received = (await Promise.all(seen)).join("\n");
  for (const secret of [NAME, patient.identifier, "Motif caché", "Allergie inconnue", patient.id])
    assert.equal(received.includes(`"${secret}`), false, `la cuisine a reçu « ${secret} »`);
  console.log(
    "OK cuisine : lit, régime et allergies, ni nom ni motif ; changements pris en compte",
  );

  step = "menus";
  await cook.click("[data-tab='menus']");
  const menu = cook.locator("[data-menu-form]");
  await fill(menu, { textFr: `Menu fictif ${suffix}`, textAr: "قائمة تجريبية" });
  await menu.locator("button.primary").click();
  await menu.locator("[data-menus]", { hasText: `Menu fictif ${suffix}` }).waitFor();
  await clean(cook, "menus");

  step = "distribution";
  await row.locator("[data-distribute] button.primary").waitFor({ timeout: 25_000 });
  await shot(nurse, "repas-distribution");
  await clean(nurse, "distribution");
  await row.locator("[data-distribute] button.primary").click();
  await row.locator("[data-outcome='served']").waitFor();
  console.log("OK plateau distribué");

  step = "arabe et téléphone";
  const phone = { width: 360, height: 780 };
  const cookAr = await login(browser, "dev-kitchen", "ar", phone);
  await nav(cookAr, "kitchen");
  await cookAr.selectOption("[data-meal-service]", MEAL);
  await cookAr.locator(`[data-line='${stay.number}']`).waitFor();
  await clean(cookAr, "cuisine en arabe");
  await shot(cookAr, "repas-ar-cuisine");
  const nurseAr = await login(browser, "dev-nurse", "ar", phone);
  await nav(nurseAr, "hosp");
  await nurseAr.locator(".subtabs [data-tab='meals']").first().click();
  await nurseAr.selectOption("[data-meal-ward]", bed.ward);
  await nurseAr.selectOption("[data-meal-service]", MEAL);
  await nurseAr.locator(`[data-meal-line='${stay.number}']`).waitFor();
  await clean(nurseAr, "unité en arabe");
  await shot(nurseAr, "repas-ar-unite");
  const adminAr = await login(browser, "dev-admin", "ar", phone);
  await nav(adminAr, "catalog");
  await adminAr.click("[data-tab='meals']");
  await adminAr.locator(`[data-setting-list='diets'] [data-setting='${MEAL}']`).waitFor();
  await clean(adminAr, "réglages en arabe");
  await shot(adminAr, "repas-ar-reglages");
  console.log("OK arabe, 360 px : aucun débordement, aucun défaut");
} catch (e) {
  console.error(`ÉCHEC à l'étape « ${step} »`);
  throw e;
} finally {
  await browser.close();
  // Un réglage ne s'efface pas (les commandes passées le citent) : il est retiré.
  await setting(`services/${MEAL}`, { position: 20 });
  await setting(`diets/${MEAL}`, { kind: "diet" });
  await setting(`allergens/${FOOD}`);
  // Même après un échec, le lit est rendu.
  if (stay && patient) {
    await api("dev-doctor", `/api/stays/${stay.id}/discharge`, { method: "POST" });
    for (let i = 0; ; i += 1) {
      await payPending(patient.id);
      const { status } = await api("dev-nurse", `/api/stays/${stay.id}/exit`, {
        method: "POST",
        body: {},
      });
      if (status === 200) break;
      assert.ok(i < 40, `sortie refusée : ${status}`);
      await sleep(500);
    }
  }
}
console.log("Repas : tout est passé.");
