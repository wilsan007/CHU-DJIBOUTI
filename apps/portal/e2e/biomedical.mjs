/* global window, innerWidth */
// Biomédical (P5-04) : inventaire, panne signalée depuis « Mon espace », alerte au laboratoire et à l'imagerie, réparation,
// maintenance à échéance, import, résumé de la direction ; arabe et téléphone. Appareils et montants fictifs.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { api, chromium, confirmed, login, shot, settled } from "./lib.mjs";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const suffix = String(Date.now()).slice(-6);
const CENTRI = `Centrifugeuse ${suffix}`;
const ECHO = `Échographe ${suffix}`;
const LAMP = `Lampe d'examen ${suffix}`;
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
const localDay = (days) =>
  new Date(Date.now() + (3 + days * 24) * 3_600_000).toISOString().slice(0, 10);

const browser = await chromium.launch();
let step = "";
try {
  step = "inventaire";
  const bio = await login(browser, "dev-biomedical");
  await bio.waitForSelector("[data-tab='assets']");
  assert.match(await bio.title(), /Biomédical/);
  await bio.click("[data-tab='assets']");
  await bio.click("[data-asset-new]");
  await bio.fill("[data-field='name']", CENTRI);
  await bio.selectOption("[data-field='departmentCode']", "LAB");
  await bio.fill("[data-field='location']", "Paillasse 2");
  await bio.fill("[data-field='serialNumber']", `S-${suffix}`);
  await bio.click("[data-record-form='asset'] button.primary");
  await bio.getByText(`${CENTRI} ajouté sous le numéro EQ-`).waitFor();
  // Le même numéro de série : refusé, avec le numéro de l'appareil déjà connu.
  await bio.fill("[data-field='name']", "Doublon");
  await bio.selectOption("[data-field='departmentCode']", "LAB");
  await bio.fill("[data-field='serialNumber']", `S-${suffix}`);
  await bio.click("[data-record-form='asset'] button.primary");
  await bio.getByText(/déjà celui de l'appareil EQ-/).waitFor();
  console.log("OK inventaire : ajout, et numéro de série en double refusé");

  step = "import";
  await bio.click("[data-asset-import]");
  assert.equal(await bio.locator("[data-asset-send]").isDisabled(), true);
  const csv = `nom;service;emplacement;marque;modele;numero_serie;fournisseur;mise_en_service;fin_garantie\n${ECHO};IMG;Salle 1;;;I-${suffix};;2024-01-02;\nSans service;XXX;;;;;;;\n`;
  // Un vieux tableur enregistre en Windows-1252 : les accents doivent survivre.
  await bio.setInputFiles("[data-asset-file]", {
    name: "inventaire.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv, "latin1"),
  });
  await bio.click("[data-asset-send]");
  await bio.getByText("1 appareils ajoutés sur 2 lignes.").waitFor();
  assert.match(await bio.textContent("[data-rejected-line='3']"), /service inconnu/);
  await bio.fill("[data-asset-search]", ECHO);
  await bio.locator("[data-asset]", { hasText: ECHO }).waitFor();
  await shot(bio, "biomedical-inventaire");
  await clean(bio, "inventaire");
  console.log("OK import : la ligne juste entre, l'autre est expliquée");

  step = "maintenance prévue";
  await bio.fill("[data-asset-search]", CENTRI);
  await bio.locator("[data-asset]", { hasText: CENTRI }).locator("[data-open-asset]").click();
  await bio.waitForSelector("[data-asset-card]");
  await bio.click("[data-plan-new]");
  const planForm = bio.locator("[data-record-form='plan']");
  await planForm.locator("[data-field='label']").fill("Contrôle fictif");
  await planForm.locator("[data-field='every']").fill("6");
  await planForm.locator("[data-field='unit']").selectOption("month");
  await planForm.locator("[data-field='nextDueOn']").fill(localDay(-3));
  await planForm.locator("button.primary").click();
  await bio.locator("[data-plans]", { hasText: "Contrôle fictif" }).waitFor();
  await shot(bio, "biomedical-fiche");
  await clean(bio, "fiche");

  step = "panne signalée";
  const lab = await login(browser, "dev-lab");
  await nav(lab, "Mon espace");
  await lab.waitForSelector("[data-equipment-faults]");
  assert.equal(await lab.locator("[data-fault-send]").isDisabled(), true);
  await lab.selectOption("[data-fault-department]", "LAB");
  await lab
    .locator("[data-fault-asset] option", { hasText: CENTRI })
    .waitFor({ state: "attached" });
  const value = await lab
    .locator("[data-fault-asset] option", { hasText: CENTRI })
    .getAttribute("value");
  await lab.selectOption("[data-fault-asset]", value);
  await lab.fill("[data-fault-text]", "Vibre puis s'arrête");
  await lab.selectOption("[data-fault-usable]", "no");
  await lab.click("[data-fault-send]");
  await lab.getByText(/Signalement IB-\d+ envoyé/).waitFor();
  await lab
    .locator("[data-my-fault]", { hasText: CENTRI })
    .locator("[data-status='open']")
    .waitFor();
  await shot(lab, "biomedical-signaler");
  await clean(lab, "signalement");
  await nav(lab, "Laboratoire");
  await lab.locator("[data-equipment-down]", { hasText: CENTRI }).waitFor();
  await shot(lab, "biomedical-alerte-labo");
  await clean(lab, "alerte du laboratoire");
  await lab.click("[data-open-faults]");
  await lab.waitForSelector("[data-equipment-faults]");
  console.log("OK panne : signalée, suivie, et visible dans l'écran du laboratoire");

  step = "appareil hors inventaire";
  const img = await login(browser, "dev-imaging", "fr", { width: 390, height: 800 });
  // Téléphone : le menu se déplie peut-être ; l'API prépare, l'écran d'imagerie vérifie.
  await api("dev-imaging", "/api/biomedical/reports", {
    method: "POST",
    body: {
      equipment: LAMP,
      departmentCode: "IMG",
      description: "Ne s'allume plus",
      unusable: true,
    },
    expect: 201,
  });
  await img.reload();
  await img.locator("[data-equipment-down]", { hasText: LAMP }).waitFor();
  await clean(img, "alerte de l'imagerie (téléphone)");
  await shot(img, "biomedical-alerte-imagerie");

  step = "réparation";
  await bio.click("[data-tab='work']");
  const row = bio.locator("[data-intervention]", { hasText: CENTRI });
  await row.locator("[data-open-intervention]").click();
  const card = bio.locator("[data-intervention-card]");
  await card.waitFor();
  assert.equal(await card.locator("[data-waiting]").isDisabled(), true, "attente sans explication");
  await card.locator("[data-note]").fill("Pièce commandée");
  await card.locator("[data-waiting]").click();
  await bio.locator("[data-intervention-card][data-status='waiting']").waitFor();
  await card.locator("[data-notes]", { hasText: "Pièce commandée" }).waitFor();
  await shot(bio, "biomedical-intervention");
  await clean(bio, "intervention");
  await card.locator("[data-work-done]").fill("Joint remplacé, essai réussi");
  await card.locator("[data-cost]").fill("12 000");
  await card.locator("[data-back]").selectOption("yes");
  await confirmed(bio, () => card.locator("[data-complete]").click(), /remis en service/);
  await bio.getByText(/Intervention IB-\d+ terminée/).waitFor();
  await row.waitFor({ state: "detached" });
  await nav(lab, "Laboratoire");
  await lab.reload();
  await lab.waitForSelector("[data-tab='work']");
  await lab.waitForLoadState("networkidle").catch(() => {});
  assert.equal(await lab.locator("[data-equipment-down]", { hasText: CENTRI }).count(), 0);
  await nav(lab, "Mon espace");
  await lab
    .locator("[data-my-fault]", { hasText: CENTRI })
    .filter({ hasText: "Joint remplacé" })
    .waitFor();
  console.log(
    "OK réparation : attente expliquée, remise en service, réponse vue par le laboratoire",
  );

  step = "rattacher puis annuler";
  await bio.locator("[data-intervention]", { hasText: LAMP }).locator("button").click();
  await bio.locator("[data-attach-asset] option", { hasText: ECHO }).waitFor({ state: "attached" });
  await bio.selectOption(
    "[data-attach-asset]",
    await bio.locator("[data-attach-asset] option", { hasText: ECHO }).getAttribute("value"),
  );
  await bio.click("[data-attach-do]");
  await bio.getByText("Appareil relié à l'intervention.").waitFor();
  await bio.locator("[data-intervention-card] h2", { hasText: ECHO }).waitFor();
  await bio.click("[data-cancel]");
  await bio.fill("dialog input", "Prise débranchée");
  await bio.locator("dialog button.danger").click();
  await bio.getByText(/Intervention IB-\d+ annulée/).waitFor();
  await bio.click("[data-tab='closed']");
  await bio
    .locator("[data-intervention]", { hasText: ECHO })
    .locator("[data-status='cancelled']")
    .waitFor();
  console.log("OK signalement par nom : relié à l'inventaire, puis annulé avec un motif");

  step = "maintenance faite";
  await bio.click("[data-tab='due']");
  const due = bio.locator("[data-due]", { hasText: CENTRI });
  await due.locator(".flag.critical").waitFor();
  await shot(bio, "biomedical-maintenance");
  await clean(bio, "maintenance");
  await due.locator("[data-start-plan]").click();
  await card.locator("h2", { hasText: CENTRI }).waitFor();
  await card.locator("[data-work-done]").fill("Contrôle effectué");
  await card.locator("[data-back]").selectOption("yes");
  await confirmed(bio, () => card.locator("[data-complete]").click(), /remis en service/);
  await bio.getByText(/Intervention IB-\d+ terminée/).waitFor();
  await bio.click("[data-tab='due']");
  await bio.waitForLoadState("networkidle").catch(() => {});
  await due.waitFor({ state: "detached" });
  console.log("OK maintenance : en retard, lancée, faite, puis reportée à la prochaine échéance");

  step = "réforme";
  await bio.click("[data-tab='assets']");
  await bio.fill("[data-asset-search]", CENTRI);
  await bio.locator("[data-asset]", { hasText: CENTRI }).locator("[data-open-asset]").click();
  await bio.selectOption("[data-new-state]", "retired");
  await bio.fill("[data-state-reason]", "Remplacée par une neuve");
  await bio.click("[data-state-save]");
  await bio.locator("[data-asset-card][data-status='retired']").waitFor();
  await bio.locator("[data-asset]", { hasText: CENTRI }).waitFor({ state: "detached" });
  await bio.locator("[data-asset-states]", { hasText: "Remplacée par une neuve" }).waitFor();

  step = "direction";
  const boss = await login(browser, "dev-direction");
  await boss.waitForSelector("[data-equipment-summary] [data-count]");
  const text = await boss.textContent("[data-equipment-summary]");
  assert.equal(text.includes(ECHO), false, "aucun nom d'appareil");
  await shot(boss, "biomedical-direction");
  await clean(boss, "direction");
  console.log("OK réforme avec motif, résumé chiffré de la direction");

  step = "arabe et téléphone";
  const ar = await login(browser, "dev-biomedical", "ar", { width: 360, height: 780 });
  for (const tab of ["work", "due", "assets", "closed"]) {
    await ar.click(`[data-tab='${tab}']`);
    await ar.waitForLoadState("networkidle").catch(() => {});
    await clean(ar, `${tab} en arabe`);
    await shot(ar, `biomedical-ar-${tab}`);
  }
  console.log("OK arabe, 360 px : aucun débordement, aucun défaut d'accessibilité");
} catch (e) {
  console.error(`ÉCHEC à l'étape « ${step} »`);
  let n = 0;
  for (const c of browser.contexts())
    for (const p of c.pages()) await shot(p, `biomedical-echec-${(n += 1)}`);
  throw e;
} finally {
  await browser.close();
}
