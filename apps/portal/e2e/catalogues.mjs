/* global window, innerWidth */
// Compléments des catalogues (P1-07) : lits, modèles, interactions, posologies, seuils ; arabe, téléphone. Valeurs fictives.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { api, chromium, confirmed, importCatalogs, login, shot, settled } from "./lib.mjs";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const suffix = String(Date.now()).slice(-6);
const DRUG_A = `XA${suffix}`;
const CLASS_A = `Classe_${suffix}`;
const CLASS_B = `classe-${suffix}`;
const TABS = ["beds", "templates", "interactions", "dosages", "limits"];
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
const toast = (page, text) => page.locator(`.toasts :text("${text}")`).first().waitFor();

await importCatalogs();
await api("dev-admin", "/api/catalog/drugs/import", {
  method: "POST",
  csv: `code,dci,forme,dosage,libelle_ar,classe_allergie,classe_interaction,responsable,date_maj\n${DRUG_A},Produit fictif ${suffix},Comprimé,1 mg,,,${CLASS_A},Pharmacien test,2026-11-01\n`,
  expect: 200,
});

const browser = await chromium.launch();
try {
  const page = await login(browser, "dev-admin");
  page.setDefaultTimeout(10_000);
  await page.click("nav[aria-label='principal'] button:has-text('Catalogues')");
  const open = async (name) => {
    await page.locator(`[data-tab='${name}']`).click();
  };

  // 1. Lits : créer, renommer, désactiver, réactiver.
  await open("beds");
  const beds = page.locator("[data-bed-settings]");
  const newBed = beds.locator("details").first();
  await newBed.locator("summary").click();
  assert.equal(await newBed.locator("button.primary").isDisabled(), true, "champs demandés");
  const code = `E2E-${suffix}`;
  await fill(newBed, { code: code.toLowerCase(), ward: `Unité ${suffix}`, label: "Lit essai" });
  await submit(newBed);
  // Les lits sont rangés par service : on déplie celui du lit.
  await beds.locator(`[data-fold='Unité ${suffix}'] > h3 > button`).click();
  const bed = beds.locator(`[data-bed='${code}']`);
  await bed.locator("summary").click();
  await fill(bed, { label: "Lit fenêtre" });
  await submit(bed);
  await bed.locator("summary:has-text('Lit fenêtre')").waitFor();
  assert.equal(
    await bed.locator("[data-field='label']").inputValue(),
    "Lit fenêtre",
    "valeur relue",
  );
  assert.equal(await bed.locator("button.primary").isDisabled(), true, "plus rien à enregistrer");
  await bed.locator("button:has-text('Désactiver')").click();
  await bed.locator("summary:has-text('Inactif')").waitFor();
  await bed.locator("button:has-text('Réactiver')").click();
  await bed.locator("button:has-text('Désactiver')").waitFor();
  const occupied = (await api("dev-admin", "/api/beds")).data.beds.find((b) => b.occupied);
  if (occupied) {
    const fold = beds.locator(`[data-fold='${occupied.ward}']`);
    if ((await fold.getAttribute("data-open")) !== "true")
      await fold.locator("> h3 > button").click();
    const busy = beds.locator(`[data-bed='${occupied.code}']`);
    await busy.locator("summary").click();
    assert.equal(await busy.locator("button:has-text('Désactiver')").isDisabled(), true);
    await busy.locator("text=attendez la sortie du patient").waitFor();
  }
  await shot(page, "catalogues-1-lits");

  // 2. Modèles : créer, refuser un doublon, modifier, retirer ; le médecin ne voit plus le modèle retiré.
  await open("templates");
  const models = page.locator("[data-template-settings]");
  const newModel = models.locator("details").first();
  await newModel.locator("summary").click();
  const model = { specialty: `Essai ${suffix}`, name: `Modèle ${suffix}` };
  await fill(newModel, { ...model, reasonText: "Motif fictif" });
  await submit(newModel);
  const mine = models.locator(`[data-template='${model.name}']`);
  await mine.waitFor();
  await fill(newModel, model);
  await submit(newModel);
  await newModel.locator("[role='alert']:has-text('déjà un modèle')").waitFor();
  await mine.locator("summary").click();
  assert.equal(await mine.locator("[data-field='reasonText']").inputValue(), "Motif fictif");
  await fill(mine, { departmentCode: "CONS", examText: "Examen fictif" });
  await submit(mine);
  const seen = async () =>
    (await api("dev-doctor", "/api/clinical/templates?department=CONS")).data.templates.find(
      (x) => x.name === model.name,
    );
  await mine.locator("button.primary:disabled").waitFor();
  assert.deepEqual(await seen().then((x) => [x.reasonText, x.examText, x.departmentCode]), [
    "Motif fictif",
    "Examen fictif",
    "CONS",
  ]);
  await mine.locator("button:has-text('Retirer ce modèle')").click();
  await mine.locator("button:has-text('Remettre ce modèle')").waitFor();
  assert.equal(await seen(), undefined, "le médecin ne le voit plus");
  await mine.locator("button:has-text('Remettre ce modèle')").click();
  await mine.locator("button:has-text('Retirer ce modèle')").waitFor();
  assert.equal((await seen()).examText, "Examen fictif", "remis avec son contenu");
  await shot(page, "catalogues-2-modeles");

  // 3. Interactions : une classe que personne ne porte est signalée ; doublon refusé ; retrait confirmé.
  await open("interactions");
  const inter = page.locator("[data-interaction-settings]");
  const newInter = inter.locator("details").first();
  await newInter.locator("summary").click();
  const validation = { validatedBy: "Comité fictif", validatedOn: "2026-11-01" };
  const pair = { classA: CLASS_A, classB: CLASS_B, messageFr: "Essai", messageAr: "تجربة" };
  await fill(newInter, { ...pair, ...validation });
  await submit(newInter);
  const row = inter.locator(`[data-interaction*='${CLASS_A}']`);
  await row.locator("summary:has-text('Sans effet')").click();
  await row.locator(`text=ne porte la classe : ${CLASS_B}`).waitFor();
  await fill(newInter, { ...pair, classA: CLASS_B, classB: CLASS_A, ...validation });
  await submit(newInter);
  await newInter.locator("[role='alert']:has-text('déjà dans la liste')").waitFor();
  await fill(row, { messageFr: "Essai corrigé" });
  await submit(row);
  await toast(page, "Enregistré.");
  await shot(page, "catalogues-3-interactions");
  await confirmed(page, () => row.locator("button:has-text('Retirer')").click(), /ne seront plus/);
  await row.waitFor({ state: "detached" });

  // 4. Posologies : ajout, doublon et dose trop fine refusés, retrait.
  await open("dosages");
  const dosages = page.locator("[data-dosage-settings]");
  await dosages.locator("input").first().fill(suffix);
  await dosages.locator(`button.row:has-text('${suffix}')`).click();
  const drug = dosages.locator(`[data-dosages='${DRUG_A}']`);
  const dosage = { dose: "0,5", perDay: "2", days: "5", route: "oral", ...validation };
  await fill(drug, dosage);
  await submit(drug);
  const line = drug.locator("[data-dosage='0.5x2x5']");
  await line.waitFor();
  assert.match(await line.textContent(), /Orale/);
  await fill(drug, dosage);
  await submit(drug);
  await drug.locator("[role='alert']:has-text('déjà enregistrée')").waitFor();
  await fill(drug, { dose: "0,125" });
  await submit(drug);
  await drug.locator("[role='alert']:has-text('deux chiffres')").waitFor();
  await shot(page, "catalogues-4-posologies");
  await confirmed(page, () => line.locator("button").click(), /Retirer cette posologie/);
  await line.waitFor({ state: "detached" });

  // 5. Seuils : l'exemple s'affiche comme tel ; ordre refusé ; validation nommée. Mêmes valeurs pour la taille : rien ne change ailleurs.
  await open("limits");
  const weight = page.locator("[data-limit='weight']");
  await weight.locator("summary:has-text('Exemple, à valider')").waitFor();
  const height = page.locator("[data-limit='height']");
  await height.locator("summary").click();
  const min = height.locator("[data-field='warnMin']");
  const usual = await min.inputValue();
  await fill(height, { warnMin: "900", ...validation });
  await submit(height);
  await height.locator("[role='alert']:has-text('Ordre attendu')").waitFor();
  await min.fill(usual);
  await submit(height);
  await height.locator("summary:has-text('validé par Comité fictif le 01/11/2026')").waitFor();
  await shot(page, "catalogues-5-seuils");

  // 6. Chaque onglet : accessibilité, puis arabe sur téléphone.
  const every = async (what) => {
    for (const name of TABS) {
      await open(name);
      const first = page.locator("main details.setting summary").first();
      if (name === "dosages") await page.locator("[data-dosage-settings]").waitFor();
      else await first.click();
      await clean(page, `${name} ${what}`);
    }
  };
  await every("français, ordinateur");
  await page.click("button:has-text('العربية')");
  await page.locator("html[dir='rtl']").waitFor();
  await page.setViewportSize({ width: 375, height: 800 });
  await every("arabe, téléphone");
  await shot(page, "catalogues-6-ar");
  await page.close();

  // 7. Hors administration : pas d'écran, et l'API refuse.
  const doctor = await login(browser, "dev-doctor");
  assert.equal(await doctor.locator("nav button:has-text('Catalogues')").count(), 0);
  assert.equal((await api("dev-doctor", "/api/catalog/interactions")).status, 403);
  console.log("OK : lits, modèles, interactions, posologies et seuils réglés depuis l'écran");
} finally {
  await browser.close();
}
