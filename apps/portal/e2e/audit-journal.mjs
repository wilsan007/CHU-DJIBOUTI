/* global window, innerWidth */
// Journal d'audit (P7-02) : une infirmière ouvre un dossier, l'administration le voit par période puis par patient, filtre, exporte ;
// aucun code brut à l'écran ; arabe et téléphone. Personnes fictives.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { api, chromium, login, settled, shot } from "./lib.mjs";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const suffix = String(Date.now()).slice(-6);
const clean = async (page, what) => {
  if (!(await page.evaluate(() => Boolean(window.axe)))) await page.addScriptTag({ path: axePath });
  const bad = await page.evaluate(async () => {
    const r = await window.axe.run("main", { runOnly: ["wcag2a", "wcag2aa", "wcag21aa"] });
    return r.violations.map((v) => `${v.id} : ${v.nodes[0]?.html.slice(0, 160)}`);
  });
  assert.deepEqual(bad, [], `accessibilité ${what}`);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(wide <= 0, `${what} déborde de ${wide} px`);
  // Sur téléphone, une date trop large passait sur le nom de la personne.
  const cut = await page.evaluate(() =>
    [...document.querySelectorAll("main .table td")]
      .filter((c) => c.scrollWidth > c.clientWidth + 1)
      .map((c) => c.textContent),
  );
  assert.deepEqual(cut, [], `texte qui sort de sa case, ${what}`);
  assert.doesNotMatch(await page.locator("main").innerText(), /audit\.[a-z]/, `code brut ${what}`);
};
const ready = async (page) => {
  await page.locator("[data-audit-lines][aria-busy='false']").waitFor();
  await settled(page);
};
const nav = (page, name) =>
  page.locator("nav[aria-label='principal'] button", { hasText: name }).first().click();

const browser = await chromium.launch();
let step = "";
try {
  step = "préparation";
  const { data: patient } = await api("dev-reception", "/api/patients", {
    method: "POST",
    body: {
      givenName: "Journal",
      familyName: `Essai${suffix}`,
      sex: "female",
      birthDate: "1980-01-01",
      phone: `77 ${suffix.slice(0, 2)} ${suffix.slice(2, 4)} ${suffix.slice(4, 6)}`,
      confirmNotDuplicate: true,
    },
    expect: 201,
  });
  await api("dev-nurse", `/api/patients/${patient.id}`, { expect: 200 });

  step = "par période";
  const page = await login(browser, "dev-admin");
  await nav(page, "Journal d'audit");
  await ready(page);
  await page.selectOption("[data-field='family']", "patient");
  await page.getByText("La recherche a changé.").waitFor();
  assert.equal(await page.locator("[data-audit-export]").isDisabled(), true);
  await page.selectOption("[data-field='action']", "patient.read");
  const nurse = page.locator("[data-field='person'] option", { hasText: "dev-nurse" }).first();
  await page.selectOption("[data-field='person']", await nurse.getAttribute("value"));
  await page.click("[data-audit-search]");
  const line = page.locator("[data-audit-line='patient.read']", { hasText: `Essai${suffix}` });
  await line.first().waitFor();
  assert.match(await line.first().innerText(), /dev-nurse/);
  await shot(page, "audit-periode");
  await clean(page, "par période");
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.click("[data-audit-export]"),
  ]);
  const csv = readFileSync(await file.path(), "utf8");
  assert.ok(csv.includes(patient.identifier) && !csv.includes(`Essai${suffix}`));
  await page.fill("[data-field='from']", "");
  assert.equal(await page.locator("[data-audit-search]").isDisabled(), true);
  console.log("OK par période : filtres, lecture du dossier retrouvée, fichier sans nom");

  step = "par patient";
  await line.locator("button.ghost").first().click();
  const visitor = page.locator("[data-visitor='dev-nurse']");
  await visitor.waitFor();
  await ready(page);
  await shot(page, "audit-patient");
  await clean(page, "par patient");
  await visitor.locator("button").click();
  await page.getByText("Actions de").waitFor();
  await ready(page);
  const shown = await page.locator("[data-audit-line]").allInnerTexts();
  assert.ok(shown.length > 0 && shown.every((x) => x.includes("dev-nurse")));
  assert.equal(
    (
      await api("dev-admin", `/api/audit?patientId=${patient.id}`, { expect: 200 })
    ).data.entries.some((e) => e.action === "audit.read"),
    true,
    "la lecture du journal est au journal",
  );
  assert.equal((await api("dev-direction", `/api/audit?patientId=${patient.id}`)).status, 403);
  console.log("OK par patient : qui est passé, ses actions ; la lecture laisse une trace");

  step = "arabe et téléphone";
  const ar = await login(browser, "dev-admin", "ar", { width: 360, height: 780 });
  await nav(ar, "سجل التدقيق");
  await ready(ar);
  await shot(ar, "audit-ar-periode");
  await clean(ar, "par période en arabe");
  await ar.click("[data-tab='patient']");
  await ar.fill("[data-patient-search] input", `Essai${suffix}`);
  await ar.locator("[data-patient-search] .row").first().click();
  await ar.locator("[data-visitor='dev-nurse']").waitFor();
  await ready(ar);
  await shot(ar, "audit-ar-patient");
  await clean(ar, "par patient en arabe");
  console.log("OK arabe, 360 px : aucun débordement, aucun défaut");
} catch (e) {
  console.error(`ÉCHEC à l'étape « ${step} »`);
  throw e;
} finally {
  await browser.close();
}
console.log("Journal d'audit : tout est passé.");
