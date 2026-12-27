/* global window, innerWidth */
// Événements indésirables et hygiène (P5-02) : déclaration avec et sans nom, analyse, mesure confiée à un agent, clôture, réponse lue
// avec le code, infection et isolement dans un séjour, registre, direction ; arabe et téléphone. Personnes et faits fictifs.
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
const nav = (page, id) =>
  page.locator("nav[aria-label='principal'] button", { hasText: id }).first().click();
const report = async (page, who, kind, text) => {
  const form = page.locator("[data-incident-report]");
  await form.locator(`[data-who] input[value='${who}']`).check();
  await form.locator("[data-field='kind'] select, select[data-field='kind']").selectOption(kind);
  await form
    .locator("[data-field='severity'] select, select[data-field='severity']")
    .selectOption("serious");
  await form
    .locator("[data-field='departmentCode'] select, select[data-field='departmentCode']")
    .selectOption("HOSP");
  await form
    .locator("[data-field='description'] textarea, textarea[data-field='description']")
    .fill(text);
};

const browser = await chromium.launch();
let step = "";
try {
  step = "déclaration avec nom";
  const nurse = await login(browser, "dev-nurse");
  await nav(nurse, "Mon espace");
  await nurse.waitForSelector("[data-incident-report]");
  const send = nurse.locator("[data-incident-send]");
  assert.equal(await send.isDisabled(), true);
  await report(nurse, "named", "fall", `Chute fictive ${suffix}`);
  await shot(nurse, "qualite-declarer");
  await clean(nurse, "déclaration");
  await send.click();
  const said = await nurse.getByText(/Déclaration EI-\d+ envoyée/).textContent();
  const named = said.match(/EI-\d+/)[0];
  await nurse.locator(`[data-my-incident='${named}'] [data-status='reported']`).waitFor();
  console.log("OK déclaration avec nom, visible dans « Mes déclarations »");

  step = "déclaration sans nom";
  await report(nurse, "anonymous", "violence", `Agression fictive ${suffix}`);
  const [request] = await Promise.all([
    nurse.waitForRequest((r) => r.url().endsWith("/api/quality/incidents/anonymous")),
    send.click(),
  ]);
  assert.equal(request.headers()["idempotency-key"], undefined, "aucune clé rattachée au compte");
  const secret = (await nurse.textContent("[data-follow-code]")).trim();
  assert.match(secret, /^[A-Z0-9]{4}(-[A-Z0-9]{4}){2}$/);
  const anonymous = (await nurse.textContent("dialog")).match(/EI-\d+/)[0];
  await shot(nurse, "qualite-code");
  await nurse.locator("dialog button.primary").click();
  assert.equal(await nurse.locator(`[data-my-incident='${anonymous}']`).count(), 0);
  console.log("OK déclaration sans nom : code remis, rien dans « Mes déclarations »");

  step = "analyse";
  const cell = await login(browser, "dev-quality");
  await nav(cell, "Qualité");
  await cell.locator(`[data-incident='${anonymous}'] button`).click();
  const card = cell.locator(`[data-incident-card='${anonymous}']`);
  await card.getByText("Déclaration sans nom").waitFor();
  assert.equal((await card.textContent()).includes("dev-nurse"), false);
  await card.locator("[data-start]").click();
  await cell.locator(`[data-incident-card='${anonymous}'][data-status='analysing']`).waitFor();
  await card.locator("[data-add-action]").click();
  const form = card.locator("[data-action-form]");
  await form.locator("[data-field='label']").fill(`Afficher la consigne ${suffix}`);
  await form.locator("[data-field='owner']").selectOption("other");
  await form.locator("[data-field='ownerName']").fill("Prestataire fictif");
  await form.locator("[data-field='dueOn']").fill("2099-01-15");
  await form.locator("button.primary").click();
  await card.locator(`[data-action='Afficher la consigne ${suffix}']`).waitFor();
  await card.locator("[data-note]").fill("Témoin entendu");
  await card.getByRole("button", { name: "Enregistrer la note" }).click();
  await card.locator("[data-events]", { hasText: "Témoin entendu" }).waitFor();
  const close = card.locator("button.primary", { hasText: "Clore la déclaration" });
  assert.equal(await close.isDisabled(), true, "une mesure est en cours");
  await card.getByText("Mesures encore en cours : 1.").waitFor();
  await shot(cell, "qualite-analyse");
  await clean(cell, "analyse");

  step = "mesure et clôture";
  await cell.click("[data-tab='actions']");
  const measure = cell.locator(`[data-action='Afficher la consigne ${suffix}']`);
  await measure.waitFor();
  await clean(cell, "mesures");
  await shot(cell, "qualite-mesures");
  await measure.getByRole("button", { name: "Mesure faite" }).click();
  await cell.fill("dialog textarea", "Consigne affichée");
  await cell.locator("dialog button.primary").click();
  await measure.waitFor({ state: "detached" });
  await cell.click("[data-tab='open']");
  await cell.locator(`[data-incident='${anonymous}'] button`).click();
  const closing = card.locator("[data-close]");
  await closing
    .locator("[data-field='outcome'] select, select[data-field='outcome']")
    .selectOption("analysed");
  await closing
    .locator("[data-field='conclusion'] textarea, textarea[data-field='conclusion']")
    .fill("Conclusion interne fictive");
  await closing
    .locator("[data-field='answer'] textarea, textarea[data-field='answer']")
    .fill(`Merci, consigne affichée ${suffix}`);
  await close.click();
  await cell.locator(`[data-incident-card='${anonymous}'][data-status='closed']`).waitFor();
  console.log("OK analyse, mesure faite, clôture bloquée puis acceptée");

  step = "réponse lue avec le code";
  await nurse.locator("[data-follow] summary").click();
  await nurse.fill("[data-follow] input", secret);
  await nurse.locator("[data-follow] .actions button").click();
  const answer = nurse.locator(`[data-followed='${anonymous}']`);
  await answer.getByText(`Merci, consigne affichée ${suffix}`).waitFor();
  assert.equal((await answer.textContent()).includes("interne"), false);
  await shot(nurse, "qualite-reponse");
  await clean(nurse, "réponse");
  console.log("OK réponse lue avec le code, sans la conclusion interne");

  step = "séjour";
  await importCatalogs();
  await api("dev-admin", "/api/catalog/acts/import", {
    method: "POST",
    csv: `${ACTS_CSV}HOSP-1J,Hospitalisation par jour,إيواء ليوم واحد,10000,HOSP,hospitalisation,Responsable test,2026-11-01\n`,
    expect: 200,
  });
  await api("dev-cashier", "/api/billing/cash-sessions/open", { method: "POST" });
  const { data: patient } = await api("dev-reception", "/api/patients", {
    method: "POST",
    body: {
      givenName: "Hygiene",
      familyName: `Essai${suffix}`,
      sex: "female",
      birthDate: "1980-01-01",
      phone: `77 ${suffix.slice(0, 2)} ${suffix.slice(2, 4)} ${suffix.slice(4, 6)}`,
      confirmNotDuplicate: true,
    },
    expect: 201,
  });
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
  const { data: stay } = await api("dev-doctor", "/api/stays", {
    method: "POST",
    body: {
      patientId: patient.id,
      encounterId: adm.encounter.id,
      items: [{ actCode: "HOSP-1J", quantity: 1 }],
    },
    expect: 201,
  });
  const { data: beds } = await api("dev-nurse", "/api/beds", { expect: 200 });
  const free = beds.beds.find((b) => !b.stay);
  assert.ok(free, "aucun lit libre");
  // La facture du séjour arrive quelques instants après la demande.
  for (let i = 0; ; i += 1) {
    await payPending(patient.id);
    const { status } = await api("dev-nurse", `/api/stays/${stay.id}/admit`, {
      method: "POST",
      body: { bedCode: free.code },
    });
    if (status === 200) break;
    assert.ok(i < 40, `entrée au lit refusée : ${status}`);
    await new Promise((r) => setTimeout(r, 500));
  }
  await nav(nurse, "Hospitalisation");
  await nurse
    .locator(".list button", { hasText: `Essai${suffix}` })
    .first()
    .click();
  const block = nurse.locator("[data-stay-infections]");
  await block.locator("[data-add-infection]").click();
  await block
    .locator("[data-field='site'] select, select[data-field='site']")
    .selectOption("urinary");
  await block.locator("[data-field='germ'] input, input[data-field='germ']").fill("Germe fictif");
  await block.locator("select[data-field='isolation']").selectOption("contact");
  await block.getByRole("button", { name: "Enregistrer l'infection" }).click();
  await block.locator("[data-infection='urinary'] [data-isolation='contact']").waitFor();
  await shot(nurse, "qualite-sejour");
  await clean(nurse, "séjour");
  await nurse.reload();
  await nav(nurse, "Hospitalisation");
  await nurse
    .locator(".list button", { hasText: `Essai${suffix}` })
    .first()
    .locator("[data-isolation='contact']")
    .waitFor();
  // Le plan des lits le montre aussi, sur le lit du patient.
  await nurse.click("[data-tab='beds']");
  await nurse.click("[data-unfold-all]");
  await nurse.locator(`[data-bed='${free.code}'] [data-isolation='contact']`).waitFor();
  await shot(nurse, "qualite-lits");
  await clean(nurse, "plan des lits");
  await nurse.click("[data-tab='stays']");
  console.log("OK infection notée dans le séjour, isolement visible dans la liste");

  step = "infections, registre et chiffres";
  await cell.click("[data-tab='infections']");
  const mine = cell.locator("[data-infection]", { hasText: `Essai${suffix}` });
  await mine.waitFor();
  await shot(cell, "qualite-infections");
  await clean(cell, "infections");
  await mine.getByRole("button", { name: "Infection terminée" }).click();
  await cell.locator("dialog button.primary").click();
  await mine.waitFor({ state: "detached" });
  await cell.selectOption("[data-infection-state]", "all");
  await mine.locator(".flag.ok").waitFor();
  await cell.click("[data-tab='register']");
  await cell.locator(`[data-register-row='${anonymous}']`).waitFor();
  await shot(cell, "qualite-registre");
  await clean(cell, "registre");
  const [file] = await Promise.all([
    cell.waitForEvent("download"),
    cell.getByRole("button", { name: "Exporter (CSV)" }).click(),
  ]);
  assert.match(file.suggestedFilename(), /^evenements-.*\.csv$/);

  step = "direction";
  const boss = await login(browser, "dev-direction");
  await boss.waitForSelector("[data-quality-summary] [data-count='total']");
  const text = await boss.textContent("[data-quality-summary]");
  assert.equal(text.includes(suffix) || text.includes("EI-"), false, "aucun détail");
  await boss.locator("[data-quality-summary]").scrollIntoViewIfNeeded();
  await shot(boss, "qualite-direction");
  await clean(boss, "direction");
  assert.equal(await boss.locator("[data-incident-send]").count(), 1, "la direction déclare aussi");

  step = "arabe et téléphone";
  const phone = { width: 360, height: 780 };
  const ar = await login(browser, "dev-quality", "ar", phone);
  await nav(ar, "الجودة");
  for (const tab of ["open", "actions", "infections", "register", "counts"]) {
    await ar.click(`[data-tab='${tab}']`);
    await ar.waitForLoadState("networkidle").catch(() => {});
    await clean(ar, `${tab} en arabe`);
    await shot(ar, `qualite-ar-${tab}`);
  }
  await ar.click("[data-tab='open']");
  await ar.locator(`[data-incident='${named}'] button`).click();
  await ar.locator(`[data-incident-card='${named}']`).waitFor();
  await clean(ar, "déclaration en arabe");
  await shot(ar, "qualite-ar-declaration");
  const space = await login(browser, "dev-lab", "ar", phone);
  await nav(space, "فضائي");
  await space.locator("[data-incident-report]").scrollIntoViewIfNeeded();
  await clean(space, "déclarer en arabe");
  await shot(space, "qualite-ar-declarer");
  console.log("OK direction sans détail ; arabe, 360 px : aucun débordement, aucun défaut");
} catch (e) {
  console.error(`ÉCHEC à l'étape « ${step} »`);
  throw e;
} finally {
  await browser.close();
}
console.log("Événements indésirables et hygiène : tout est passé.");
