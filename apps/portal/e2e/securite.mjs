/* global window, innerWidth */
// Sécurité (P8-04) : limite abaissée, lecture inhabituelle d'un médecin signalée puis classée, accès d'urgence relu par la direction,
// recherche mise en pause ; arabe et téléphone. Personnes et faits fictifs.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { api, chromium, login, settled, shot } from "./lib.mjs";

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
const nav = (page, name) =>
  page.locator("nav[aria-label='principal'] button", { hasText: name }).first().click();
const tab = (page, name) => page.locator(".subtabs button", { hasText: name }).click();
const patient = async (n) =>
  (
    await api("dev-reception", "/api/patients", {
      method: "POST",
      body: {
        givenName: `Sec${n}`,
        familyName: `Essai${suffix}`,
        sex: "female",
        estimatedAge: 30,
        phone: `77${suffix}`.slice(0, 8),
        confirmNotDuplicate: true,
      },
      expect: 201,
    })
  ).data;

const before = (await api("dev-admin", "/api/security/settings", { expect: 200 })).data;
const browser = await chromium.launch();
let step = "";
try {
  step = "limites";
  const adm = await login(browser, "dev-admin");
  await nav(adm, "Sécurité");
  await adm.locator("[data-alert], .empty").first().waitFor();
  assert.equal(
    await adm.locator(".subtabs button", { hasText: "Accès d'urgence" }).count(),
    0,
    "l'administration technique ne lit pas les motifs médicaux",
  );
  await tab(adm, "Limites");
  const limits = adm.locator("[data-limits]");
  await limits.getByLabel(/en une heure/).fill("6");
  await limits.getByLabel(/en 24 heures/).fill("5");
  await limits.getByRole("button", { name: "Enregistrer" }).click();
  await limits.locator(".error, [role=alert], .field-error").first().waitFor();
  await limits.getByLabel(/en 24 heures/).fill("5000");
  await limits.getByLabel(/par minute/).fill("10");
  await limits.getByRole("button", { name: "Enregistrer" }).click();
  await limits.getByText(/Modifié le/).waitFor();
  await clean(adm, "limites");
  assert.equal((await api("dev-admin", "/api/security/settings")).data.patientsPerHour, 6);
  console.log("OK limites : incohérence refusée, valeurs enregistrées");

  step = "recherche en pause";
  const reception = await login(browser, "dev-reception");
  await nav(reception, "Réception");
  let refused = null;
  for (let i = 0; i < 15 && !refused; i += 1) {
    const r = await api("dev-reception", `/api/patients?q=essai${i}`);
    if (r.status === 429) refused = r;
  }
  assert.match(refused?.data.error.message ?? "", /Réessayez dans \d+ s/);
  await adm.waitForTimeout(200);
  await api("dev-admin", "/api/security/settings", {
    method: "PUT",
    body: { searchesPerMinute: 600, patientsPerHour: 6, patientsPerDay: 5000 },
    expect: 200,
  });
  assert.equal((await api("dev-reception", "/api/patients?q=essai")).status, 200, "reprise");
  await reception.context().close();
  console.log("OK recherche mise en pause au-delà de la limite, puis reprise");

  step = "lecture inhabituelle";
  const people = [];
  for (let i = 0; i < 7; i += 1) people.push(await patient(i));
  for (const p of people) await api("dev-doctor2", `/api/patients/${p.id}`, { expect: 200 });
  await tab(adm, "Alertes");
  const alert = adm.locator("[data-alert='hour_volume'][data-alert-user='dev-doctor2']");
  await alert.waitFor({ timeout: 45_000 });
  await alert.locator("button").click();
  const card = adm.locator("[data-alert-card='hour_volume']");
  await card.locator("[data-by-action]").getByText("Fiche du patient").waitFor();
  await clean(adm, "alerte");
  await shot(adm, "securite-alerte");
  assert.equal(
    (await card.textContent()).includes(`Essai${suffix}`),
    false,
    "aucun nom de patient dans une alerte",
  );
  await card.getByLabel("Conclusion").selectOption("explained");
  await card.getByLabel("Explication").fill("Remplacement de deux collègues");
  await card.getByRole("button", { name: "Enregistrer l'avis" }).click();
  await card.locator("[data-reviews]").getByText("Remplacement de deux collègues").waitFor();
  await alert.waitFor({ state: "detached" });
  await adm.locator("[data-state]").selectOption("reviewed");
  await alert.first().waitFor();
  console.log("OK lecture inhabituelle signalée, expliquée et classée");

  step = "accès d'urgence";
  const target = people[0];
  const reason = `Malaise fictif ${suffix}, médecin traitant absent`;
  await api("dev-doctor2", `/api/lab/patients/${target.id}/emergency-access`, {
    method: "POST",
    body: { reason },
    expect: 201,
  });
  await api("dev-doctor2", `/api/lab/patients/${target.id}/results`, { expect: 200 });
  const dir = await login(browser, "dev-direction");
  await nav(dir, "Sécurité");
  await tab(dir, "Accès d'urgence");
  const access = dir.locator(`[data-access-patient='${target.identifier}']`);
  await access.locator("button").click();
  const accessCard = dir.locator(`[data-access-card='${target.identifier}']`);
  await accessCard.getByText(reason).waitFor();
  assert.ok(Number(await accessCard.locator("[data-reads]").textContent()) >= 1);
  assert.equal((await accessCard.textContent()).includes(`Essai${suffix}`), false, "pas de nom");
  const save = accessCard.getByRole("button", { name: "Enregistrer l'avis" });
  assert.equal(await save.isDisabled(), true);
  await accessCard.getByLabel("Conclusion").selectOption("misuse");
  assert.equal(await save.isDisabled(), true, "un reproche s'explique");
  await accessCard.getByLabel("Conclusion").selectOption("justified");
  await clean(dir, "accès d'urgence");
  await shot(dir, "securite-acces");
  await save.click();
  await accessCard.locator("[data-reviews]").getByText("Justifié").waitFor();
  await access.waitFor({ state: "detached" });
  console.log("OK accès d'urgence relu par la direction, sans nom de patient");

  step = "arabe et téléphone";
  const phone = await login(browser, "dev-direction", "ar", { width: 390, height: 844 });
  await nav(phone, "الأمان");
  await phone.locator("[data-state]").waitFor();
  await phone.locator("[data-state]").selectOption("reviewed");
  await phone.locator("[data-alert] button").first().click();
  await phone.locator("[data-alert-card]").waitFor();
  await clean(phone, "arabe, téléphone");
  await shot(phone, "securite-telephone-ar");
  assert.equal((await api("dev-doctor", "/api/security/alerts")).status, 403);
  console.log("OK sécurité");
} catch (error) {
  error.message = `[${step}] ${error.message}`;
  throw error;
} finally {
  await api("dev-admin", "/api/security/settings", {
    method: "PUT",
    body: {
      searchesPerMinute: before.searchesPerMinute,
      patientsPerHour: before.patientsPerHour,
      patientsPerDay: before.patientsPerDay,
    },
  });
  await browser.close();
}
