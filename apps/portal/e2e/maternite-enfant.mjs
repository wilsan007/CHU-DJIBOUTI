/* global window, innerWidth */
// P4-02 à P4-04 dans un vrai navigateur : grossesse, travail, naissance de jumeaux, carnet de l'enfant (tour de tête,
// examens, prénom, impression), vaccin avec réaction, réglages. Puis affichage en arabe et sur téléphone.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { api, chromium, confirmed, login, shot, settled } from "./lib.mjs";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const suffix = String(Date.now()).slice(-6);
const name = `Hodan${suffix}`;

const mother = (
  await api("dev-reception", "/api/patients", {
    method: "POST",
    body: {
      givenName: "Hodan",
      familyName: name,
      sex: "female",
      birthDate: "1996-05-04",
      phone: `0077${suffix}`,
      confirmNotDuplicate: true,
    },
    expect: 201,
  })
).data;

const browser = await chromium.launch();
const errors = [];
const watch = (page) => {
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(`script : ${e.message}`));
  page.on("response", (r) => {
    if (r.status() >= 500) errors.push(`${r.status()} ${r.url()}`);
  });
};
const fill = async (box, values) => {
  for (const [key, v] of Object.entries(values)) {
    const el = box.locator(`[data-field="${key}"]`);
    if ((await el.evaluate((e) => e.tagName)) === "SELECT") await el.selectOption(v);
    else await el.fill(v);
  }
};
const tab = (page, text) =>
  page.locator("main .subtabs button").getByText(text, { exact: true }).click();
const form = (page, kind) => page.locator(`[data-record-form="${kind}"]`);
const save = (box) => box.locator("button.primary").last().click();
const pick = async (page, q) => {
  await page.locator("[data-patient-search] input").first().fill(q);
  await page.locator("[data-patient-search] button.row").first().click();
};
/** Accessibilité et débordement de l'écran affiché. */
const clean = async (page, what) => {
  await page.waitForFunction(() => !document.querySelector("main .skeleton"));
  await page.evaluate(() =>
    document.querySelectorAll("main details").forEach((d) => (d.open = true)),
  );
  if (!(await page.evaluate(() => Boolean(window.axe)))) await page.addScriptTag({ path: axePath });
  await settled(page);
  const bad = await page.evaluate(async () => {
    const r = await window.axe.run("main", { runOnly: ["wcag2a", "wcag2aa", "wcag21aa"] });
    return r.violations.map((v) => `${v.id} : ${v.nodes[0]?.html.slice(0, 160)}`);
  });
  assert.deepEqual(bad, [], `accessibilité ${what}`);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(wide <= 0, `${what} déborde de ${wide} px`);
  assert.doesNotMatch(
    await page.locator("main").innerText(),
    /\b(care|mat|child|vacc|vset)\.[a-z]/,
    `texte manquant ${what}`,
  );
};

try {
  /* ------------------------------------------------------------ grossesse */
  const page = await login(browser, "dev-nurse");
  watch(page);
  const nav = page.locator("nav[aria-label='principal']");
  await nav.getByText("Maternité", { exact: true }).click();
  await pick(page, name);
  await fill(form(page, "pregnancy"), {
    gravidity: "2",
    parity: "1",
    risks: "Essai : à surveiller",
  });
  await save(form(page, "pregnancy"));
  await page.locator('[data-pregnancy="ongoing"]').waitFor();
  const visit = form(page, "antenatal");
  await fill(visit, { weeks: "38", weightG: "64,5", systolic: "70", diastolic: "110" });
  await save(visit);
  await visit.locator(".field-error").waitFor(); // tension inversée, signalée près du champ
  await fill(visit, { systolic: "110", diastolic: "70" });
  await save(visit);
  await page.locator("td", { hasText: "64,5" }).waitFor();
  await clean(page, "grossesse");
  await shot(page, "maternite-grossesse");

  /* ------------------------------------------------------------ travail */
  await tab(page, "Travail");
  const labour = form(page, "labour");
  const at = (h) => new Date(Date.now() + 3 * 3_600_000 - h * 3_600_000).toISOString().slice(0, 16);
  for (const [h, cm] of [
    [5, "3"],
    [3, "5,5"],
    [1, "9"],
  ]) {
    await fill(labour, {
      observedAt: at(h),
      dilatationCm: cm,
      contractions: "3",
      fetalHeartRate: String(138 + h),
    });
    await save(labour);
    await page.locator("table tbody tr").nth([5, 3, 1].indexOf(h)).waitFor();
  }
  assert.equal(await page.locator("[data-chart]").count(), 3);
  await clean(page, "travail");
  await shot(page, "maternite-travail");

  /* ------------------------------------------------------------ jumeaux */
  await tab(page, "Accouchement");
  const birth = page.locator("[data-delivery-form]");
  await fill(birth.locator(".care-fields").first(), {
    mode: "vaginal",
    motherOutcome: "well",
    practitioner: "Sage-femme essai",
  });
  await birth.locator("[data-add-child]").click();
  await fill(birth.locator('[data-newborn="1"]'), {
    sex: "female",
    weightG: "2650",
    lengthCm: "47,5",
    headCm: "33",
    apgar1: "8",
    apgar5: "10",
  });
  await fill(birth.locator('[data-newborn="2"]'), { sex: "male", weightG: "2500", headCm: "32,5" });
  await clean(page, "accouchement");
  await confirmed(page, () => save(birth), /2 enfant/);
  await page.locator('[data-pregnancy="delivered"]').waitFor();
  await tab(page, "Accouchement");
  assert.equal(await page.locator('[data-born="alive"]').count(), 2);
  await shot(page, "maternite-accouchement");
  await tab(page, "Après la naissance");
  await fill(form(page, "postnatal"), { pulse: "82", breastfeeding: "exclusive" });
  await save(form(page, "postnatal"));
  await page.locator("td", { hasText: "Au sein seulement" }).waitFor();
  await tab(page, "Accouchement");
  await page.locator("[data-open-child]").first().click();

  /* ------------------------------------------------------------ carnet de l'enfant */
  const child = page.locator("[data-child]");
  await child.waitFor();
  assert.match(await child.innerText(), /Bébé 1/);
  await page.locator("[data-naming] summary").click();
  await fill(form(page, "name"), { givenName: "Amina", familyName: name });
  await save(form(page, "name"));
  await page.locator("[data-naming]").waitFor({ state: "detached" });
  const measure = form(page, "childvisit");
  await fill(measure, { weightG: "2,7", heightCm: "48", headCm: "32", feeding: "breast" });
  // Plus petit qu'à la naissance : l'API refuse, la boîte demande de vérifier, et la saisie reste après « Annuler ».
  const box = page.locator("dialog[data-confirm]");
  await save(measure);
  await box.getByText(/Tour de tête/).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await measure.locator('[data-field="headCm"]').inputValue(), "32");
  assert.equal(await page.locator("[data-growth] tbody tr").count(), 0);
  await save(measure);
  await box.locator("[data-confirm-yes]").click();
  await page.locator("[data-growth] td", { hasText: "2,7" }).waitFor();
  assert.equal(await page.locator("[data-chart]").count(), 3);
  await clean(page, "croissance");
  await shot(page, "enfant-croissance");

  await tab(page, "Examens");
  await page.locator('[data-item="birth_reflexes"] select').selectOption("normal");
  await page.locator('[data-item="birth_hips"] select').selectOption("recheck");
  await page.locator('[data-item="birth_hips"] .exam-entry input').fill("Ressaut à gauche");
  await tab(page, "Prévention");
  await page.locator('[data-item="prev_vitamin_k"] select').selectOption("done");
  await page.locator("[data-exams] > .actions button.primary").click(); // trois résultats, deux familles
  await page.getByText("3 résultat(s) enregistré(s).").first().waitFor();
  await tab(page, "À la naissance");
  await page.locator('[data-item="birth_hips"]', { hasText: "Ressaut à gauche" }).waitFor();
  await clean(page, "examens");
  await shot(page, "enfant-examens");

  /* ------------------------------------------------------------ vaccin et réaction */
  await tab(page, "Vaccins");
  await page.locator("[data-add-dose]").click();
  const dose = page.locator("[data-dose-form]");
  await dose.locator('[data-field="vaccine"]').selectOption("BCG");
  const next = new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10);
  await form(page, "dose").waitFor();
  await fill(form(page, "dose"), { lotNumber: "ESSAI-1", lotExpiresOn: next, site: "left_arm" });
  await clean(page, "vaccin");
  await save(form(page, "dose"));
  await page.locator('[data-dose="BCG"]').waitFor();
  await page.locator('[data-dose="BCG"] [data-react]').click();
  const reaction = form(page, "reaction");
  await fill(reaction, { severity: "severe" });
  await reaction.locator('input[value="fever"]').check();
  await save(reaction);
  await page.locator('[data-reaction="severe"]').waitFor();
  await clean(page, "réaction");
  await shot(page, "enfant-vaccins");

  const [paper] = await Promise.all([
    page.context().waitForEvent("page"),
    page.locator("[data-print]").click(),
  ]);
  await paper.waitForLoadState();
  const text = await paper.locator("body").innerText();
  for (const part of ["Amina", "ESSAI-1", "الدفتر الصحي", "Fièvre", "Tour de tête"])
    assert.ok(text.includes(part), `carnet imprimé : ${part}`);
  await shot(paper, "enfant-carnet");
  await page.context().close();

  /* ------------------------------------------------------------ arabe, téléphone */
  const born = (await api("dev-nurse", `/api/patients/${mother.id}/pregnancies`)).data
    .pregnancies[0].delivery.newborns[0].patient;
  const phone = await login(browser, "dev-doctor", "ar", { width: 375, height: 800 }, "dark");
  watch(phone);
  const go = (label) =>
    phone.evaluate((l) => {
      const b = [...document.querySelectorAll("nav[aria-label='principal'] button")].find((x) =>
        x.textContent.includes(l),
      );
      b.click();
    }, label);
  for (const [screen, q, ready] of [
    ["دفتر الطفل", born.identifier, "[data-child]"],
    ["الأمومة", mother.identifier, "[data-pregnancy]"],
  ]) {
    await go(screen);
    await pick(phone, q);
    await phone.locator(ready).waitFor();
    const tabs = phone.locator(`${ready} > .subtabs button, ${ready} > * > .subtabs button`);
    for (let i = 0; i < (await tabs.count()); i += 1) {
      await tabs.nth(i).click();
      await clean(phone, `${screen} ${i}`);
      await shot(phone, `mobile-ar-${ready.replace(/\W/g, "")}-${i}`);
    }
  }
  await phone.context().close();

  /* ------------------------------------------------------------ réglages */
  const admin = await login(browser, "dev-admin");
  watch(admin);
  await admin
    .locator("nav[aria-label='principal']")
    .getByText("Catalogues", { exact: true })
    .click();
  await tab(admin, "Enfant et vaccins");
  const setting = admin.locator('[data-vaccine="FJ"]');
  await setting.locator("summary").click();
  await setting.locator("[data-schedule] button", { hasText: "Ajouter une dose" }).click();
  // Calendrier FICTIF, retiré à la fin : aucun rapport avec un calendrier réel.
  await fill(setting.locator("[data-schedule]"), { min1: "11", validatedBy: "Essai" });
  await save(setting.locator("[data-schedule]"));
  await admin.locator('[data-vaccine="FJ"]', { hasText: "1 dose(s), validé par Essai" }).waitFor();
  await admin
    .locator('[data-vaccine="FJ"] button', { hasText: "Retirer la dernière dose" })
    .click();
  await admin.locator('[data-vaccine="FJ"] button', { hasText: "Retirer le calendrier" }).click();
  await admin.locator('[data-vaccine="FJ"]', { hasText: "calendrier à valider" }).waitFor();
  await clean(admin, "réglages");
  await shot(admin, "reglages-enfant");
  assert.deepEqual(errors, []);
  console.log("Maternité, enfant et vaccination : parcours complet réussi.");
} catch (e) {
  for (const c of browser.contexts()) for (const p of c.pages()) await shot(p, "echec");
  throw e;
} finally {
  await browser.close();
}
