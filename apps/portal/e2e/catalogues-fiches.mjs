// Catalogues, une fiche à la fois : services, actes, analyses, payeurs, diagnostics et médicaments. Création, doublon, erreur de
// saisie expliquée, correction, recherche, import d'un fichier. Tout est relu par l'API, comme le verront les autres écrans.
import assert from "node:assert/strict";
import { api, chromium, importCatalogs, login, shot } from "./lib.mjs";

const suffix = String(Date.now()).slice(-6);
const code = `Z${suffix}`;
const AR = "تجربة";
await importCatalogs();

const browser = await chromium.launch();
try {
  const page = await login(browser, "dev-admin");
  page.setDefaultTimeout(10_000);
  await page.click("nav[aria-label='principal'] button:has-text('Catalogues')");
  const open = (name) => page.locator(`[data-tab='${name}']`).click();
  const form = page.locator("main .card.form").first();
  const input = (label) => form.getByLabel(label, { exact: true });
  const fill = async (values) => {
    for (const [label, value] of Object.entries(values)) await input(label).fill(value);
  };
  const save = form.locator("> button.primary");
  const written = async (click) => {
    const answer = page.waitForResponse((r) => r.request().method() !== "GET" && r.ok());
    await click();
    await answer;
  };
  const said = (text) => page.locator(".toasts", { hasText: text }).first().waitFor();
  const refused = (text) => form.locator("[role=alert]", { hasText: text }).first().waitFor();
  const search = (text) => page.locator("main .search input").first().fill(text);
  const names = (what) => ({ "Libellé en français": `${what} ${suffix}`, "Libellé en arabe": AR });
  const bulk = async (csv) => {
    const box = form.locator("details.bulk");
    if (!(await box.evaluate((e) => e.open))) await box.locator("summary").click();
    await box.locator("textarea").fill(csv);
    await box.locator("button.primary").click();
    return box;
  };

  // 1. Service : créé, refusé en double, ouvert au rendez-vous en ligne, désactivé puis réactivé.
  await open("departments");
  assert.equal(await save.isDisabled(), true, "champs demandés");
  await fill({ Code: code.toLowerCase(), ...names("Service") });
  await save.click();
  const service = page.locator(`[data-department='${code}']`);
  await service.waitFor();
  await fill({ Code: code, ...names("Service") });
  await save.click();
  await form.locator("[role=alert]").first().waitFor();
  const read = async () =>
    (await api("dev-admin", "/api/catalog/departments")).data.find((d) => d.code === code);
  await written(() => service.locator("[data-online-booking]").click());
  assert.equal((await read()).onlineBooking, true);
  await service.locator("button:has-text('Désactiver')").click();
  await service.locator("button:has-text('Réactiver')").waitFor();
  assert.equal((await read()).active, false);
  await service.locator("button:has-text('Réactiver')").click();
  await service.locator("button:has-text('Désactiver')").waitFor();

  // 2. Acte : créé, retrouvé, corrigé ; chaque catégorie revient dans le formulaire.
  await open("acts");
  await fill({ Code: code, ...names("Acte"), "Tarif (FDJ)": "2500" });
  await form.locator("select").nth(0).selectOption(code);
  await form.locator("select").nth(1).selectOption("autre");
  await save.click();
  await said("Enregistré");
  await search(code);
  const act = page.locator(`[data-act='${code}']`);
  await act.waitFor();
  for (const [category, key] of [
    ["autre", "other"],
    ["laboratoire", "laboratory"],
    ["imagerie", "imaging"],
    ["hospitalisation", "hospitalization"],
  ]) {
    await act.locator("button").click();
    if (category !== "autre") {
      await form.locator("select").nth(1).selectOption(category);
      await save.click();
      await page.waitForFunction((x) => x.value === "", await input("Code").elementHandle());
      await page.waitForTimeout(300);
      await act.locator("button").click();
    }
    assert.equal(await form.locator("select").nth(1).inputValue(), category);
    const acts = (await api("dev-admin", "/api/catalog/acts")).data;
    assert.equal((acts.acts ?? acts).find((a) => a.code === code).category, key);
  }
  await search(`rien-${suffix}`);
  await page.locator("main .empty").waitFor();
  const actHeader = "code,libelle_fr,libelle_ar,tarif_fdj,service,categorie,responsable,date_maj";
  await bulk(`${actHeader}\nW${suffix},"Acte, importé",${AR},abc,${code},autre,Test,2026-11-01\n`);
  await refused(`W${suffix}`);
  await bulk(`${actHeader}\nW${suffix},"Acte, importé",${AR},900,${code},autre,Test,2026-11-01\n`);
  await said("1 ligne(s)");
  await search(`W${suffix}`);
  await page.locator(`[data-act='W${suffix}']`, { hasText: "Acte, importé" }).waitFor();
  await shot(page, "fiches-actes");

  // 3. Analyse : l'acte et ses plages de valeurs sont créés avec elle ; une analyse existante n'est jamais écrasée.
  await open("tests");
  await fill({
    Code: code,
    ...names("Analyse"),
    "Tarif (FDJ)": "1200",
    "Code LOINC (ex. 2276-4)": "2276-4",
    Unité: "g/L",
    "Valeur normale minimale": "1",
    "Valeur normale maximale": "2",
    "Seuil critique bas": "0.5",
    "Seuil critique haut": "4",
  });
  const ranges = page.waitForResponse((r) => r.url().endsWith(`/api/lab/tests/${code}/ranges`));
  await save.click();
  const sent = (await ranges).request().postDataJSON().ranges[0];
  assert.deepEqual([sent.low, sent.high, sent.criticalLow, sent.criticalHigh], [1, 2, 0.5, 4]);
  assert.equal((await ranges).ok(), true);
  await search(code);
  await page.locator(`[data-test='${code}']`).waitFor();
  await fill({
    Code: code,
    ...names("Écrasée"),
    "Tarif (FDJ)": "1",
    "Code LOINC (ex. 2276-4)": "2276-4",
  });
  await save.click();
  await refused(code);
  await fill({ Code: `T${suffix}`, ...names("Texte") });
  await form.locator("select").first().selectOption("text");
  await save.click();
  await search(`T${suffix}`);
  await page.locator(`[data-test='T${suffix}']`).waitFor();

  // 4. Payeur, diagnostic, médicament.
  await open("payers");
  await fill({ Code: code, ...names("Payeur"), "Part payée par le patient (%)": "130" });
  assert.equal(await save.isDisabled(), true, "une part de plus de 100 % n'existe pas");
  await fill({ "Part payée par le patient (%)": "20" });
  await save.click();
  await page.locator(`[data-payer='${code}']`, { hasText: "20" }).waitFor();

  await open("diagnoses");
  await fill({ Code: code, ...names("Diagnostic") });
  await save.click();
  await said("Enregistré");
  await search(code);
  await page.locator(`[data-diagnosis='${code}']`).waitFor();

  await open("drugs");
  await fill({
    Code: code,
    "Dénomination commune (DCI)": `Fictif${suffix}`,
    Dosage: "5 mg",
    "Libellé en arabe": AR,
    "Classe d'allergie (facultatif)": `classe-${suffix}`,
    "Classe d'interaction (facultatif)": `classe-${suffix}`,
  });
  await save.click();
  await said("Enregistré");
  await search(`Fictif${suffix}`);
  await page.locator(`[data-drug='${code}']`, { hasText: "5 mg" }).waitFor();
  await shot(page, "fiches-medicaments");
  console.log("OK : chaque fiche des catalogues se crée, se corrige et se retrouve");
} finally {
  await browser.close();
}
