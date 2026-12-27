/* global window, innerWidth */
// Créances des organismes (P3-01) : bordereau, envoi, réponses, versements, avoir, ancienneté ; direction sans nom de patient ;
// arabe et téléphone. Organisme et montants fictifs.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { api, chromium, confirmed, importCatalogs, login, shot, settled } from "./lib.mjs";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const suffix = String(Date.now()).slice(-6);
const PAYER = `ORG${suffix}`;
const digits = (s) => Number(String(s).replace(/[^\d-]/g, ""));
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

await importCatalogs();
await api("dev-admin", "/api/catalog/payers/import", {
  method: "POST",
  csv: `code,libelle_fr,libelle_ar,part_patient,responsable,date_maj\n${PAYER},Organisme fictif ${suffix},جهة تجريبية ${suffix},20%,Responsable test,2026-11-01\n`,
  expect: 200,
});
const session = await api("dev-cashier", "/api/billing/cash-sessions/current");
if (!session.data.session) await post("dev-cashier", "/api/billing/cash-sessions/open", {}, 201);
/** Consultation à 2 000 FDJ : 400 payés par le patient, 1 600 à réclamer. */
const invoices = [];
for (const n of [1, 2, 3, 4]) {
  const patient = await post(
    "dev-reception",
    "/api/patients",
    {
      givenName: `Assuré${n}`,
      familyName: `Creance${suffix}`,
      sex: "female",
      birthDate: `199${n}-04-0${n}`,
      phone: `0078${suffix}${n}`,
      confirmNotDuplicate: true,
    },
    201,
  );
  const { invoice } = await post(
    "dev-reception",
    "/api/admissions",
    { patientId: patient.id, departmentCode: "CONS", payerCode: PAYER, actCode: "CONS-GEN" },
    201,
  );
  await post("dev-cashier", `/api/billing/invoices/${invoice.id}/pay`, { method: "cash" }, 200);
  invoices.push(invoice);
}
const [one, two, three, four] = invoices;
const credit = (id) =>
  post("dev-cashier", `/api/billing/invoices/${id}/credit-note`, { reason: "erreur fictive" }, 201);

const browser = await chromium.launch();
try {
  const page = await login(browser, "dev-cashier");
  page.setDefaultTimeout(10_000);
  const menu = "nav[aria-label='principal'] button:has-text('Créances')";
  const tab = (name) => page.locator(`main [data-tab='${name}']`).click();
  const detail = page.locator("[data-batch-detail]");
  const fact = async (key, value) => {
    await page.waitForFunction(
      ([k, v]) =>
        Number(
          document.querySelector(`[data-fact='${k}'] dd`)?.textContent.replace(/[^\d]/g, ""),
        ) === v,
      [key, value],
    );
  };
  const status = (s) => detail.locator(`[data-batch-status='${s}']`).waitFor();

  // 1. Situation : 6 400 à réclamer ; le bouton mène au bordereau de cet organisme.
  await page.click(menu);
  const row = page.locator(`[data-payer='${PAYER}']`);
  await row.waitFor();
  assert.equal(digits(await row.locator("[data-col='unclaimed']").textContent()), 6400);
  await clean(page, "situation");
  await row.locator("[data-prepare]").click();
  assert.equal(await page.locator("[data-claims-payer]").inputValue(), PAYER);
  await page.locator(`[data-claimable='${four.number}']`).waitFor();
  assert.match(await page.locator("[data-claims-sum]").textContent(), /4 facture/);
  await clean(page, "à réclamer");
  await shot(page, "creances-1-preparer");
  await page.locator("[data-claims-create]").click();

  // 2. Brouillon : une ligne retirée, une facture annulée par un avoir ; il reste deux lignes, puis envoi.
  await status("draft");
  const number = await detail.getAttribute("data-batch-detail");
  await detail.locator(`[data-claim='${four.number}'] [data-claim-remove]`).click();
  await detail.locator(`[data-claim='${four.number}']`).waitFor({ state: "detached" });
  await fact("total", 4800);
  await detail.locator("[data-batch-print]").click();
  const paper = await page.frameLocator("iframe.report-frame").locator("body").innerText();
  for (const text of ["BROUILLON", number, one.number, `Creance${suffix}`, "4 800 FDJ"])
    assert.ok(paper.includes(text), `bordereau imprimé : ${text}`);
  await page.locator("dialog[open] .actions button").first().click();
  await clean(page, "brouillon");
  await detail.locator("[data-batch-send]").click();
  await page.locator("[data-send-confirm]").click();
  await status("sent");
  assert.equal(await detail.locator("[data-claim-remove]").count(), 0, "bordereau figé");
  await fact("due", 4800);

  // 3. Réponses : une refusée, une partielle, le reste accepté d'un coup.
  const decide = async (invoice, choice, amount) => {
    await detail.locator(`[data-claim='${invoice.number}'] [data-claim-decide]`).click();
    const box = page.locator("[data-decision]");
    assert.equal(await box.locator("[data-decision-save]").isDisabled(), true, "réponse demandée");
    await box.locator("select").selectOption(choice);
    if (amount) await box.locator("[data-accepted-amount]").fill(amount);
    assert.equal(await box.locator("[data-decision-save]").isDisabled(), true, "motif demandé");
    await box.locator("[data-decision-reason]").fill("Plafond fictif atteint");
    await box.locator("[data-decision-save]").click();
    await box.waitFor({ state: "detached" });
    await detail
      .locator(`[data-claim='${invoice.number}'] [data-claim-status='${choice}']`)
      .waitFor();
  };
  await decide(one, "rejected");
  await decide(two, "partial", "1 000");
  await fact("due", 2600);
  await confirmed(
    page,
    () => detail.locator("[data-accept-all]").click(),
    /accepté en entier les 1 ligne/,
  );
  await fact("accepted", 2600);
  await detail.locator("[data-line-filter]").selectOption("refused");
  assert.equal(await detail.locator("[data-claim]").count(), 2);
  await detail.locator("[data-line-filter]").selectOption("all");
  await shot(page, "creances-2-reponses");

  // 4. Versements : trop grand refusé avant l'envoi, partiel, faux puis annulé, solde.
  const pay = async (amount, reference) => {
    await detail.locator("[data-payment-amount]").fill(amount);
    await detail.locator("[data-payment-reference]").fill(reference);
  };
  const save = detail.locator("[data-payment-save]");
  await pay("99 999", "VIR-1");
  assert.equal(await save.isDisabled(), true, "plus que le montant réclamé");
  await pay("1 000", "VIR-1");
  await save.click();
  await fact("received", 1000);
  await pay("500", "vir-1");
  await save.click();
  await detail.locator("[data-payments] [role='alert']:has-text('déjà enregistré')").waitFor();
  assert.equal(await detail.locator("[data-payment-amount]").inputValue(), "500", "saisie gardée");
  await pay("1 600", "VIR-2");
  await save.click();
  await status("settled");
  await detail.locator("[data-payment='VIR-2'] [data-payment-reverse]").click();
  await page.locator("dialog[open] input").fill("Montant mal saisi");
  await page.locator("dialog[open] button.danger").click();
  await status("sent");
  await fact("due", 1600);
  await pay("1 600", "VIR-2");
  await save.click();
  await status("settled");
  await clean(page, "bordereau réglé");

  // 5. Avoir après règlement : à régulariser, puis somme rendue à l'organisme.
  await credit(three.id);
  await page.click(menu);
  await tab("situation");
  await tab("batches");
  await detail.locator("[data-to-regularize]").waitFor();
  assert.match(await detail.locator("[data-overpaid]").textContent(), /1\s600 FDJ/);
  await detail.locator("[data-payment-way]").selectOption("refund");
  await pay("1 600", "REMB-1");
  await save.click();
  await detail.locator("[data-overpaid]").waitFor({ state: "detached" });
  await fact("received", 1000);
  await shot(page, "creances-3-regle");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    detail.locator("[data-batch-csv]").click(),
  ]);
  const csv = await readFile(await download.path(), "utf8");
  assert.equal(csv.trim().split("\n").length, 4, "trois lignes et l'en-tête");
  assert.ok(csv.includes("Plafond fictif atteint"));

  // 6. Brouillon annulé : la facture retirée plus haut est de nouveau à réclamer.
  await tab("prepare");
  await page.locator("[data-claims-payer]").selectOption(PAYER);
  await page.locator(`[data-claimable='${four.number}']`).waitFor();
  await page.locator("[data-claims-create]").click();
  await status("draft");
  await detail.locator("[data-batch-cancel]").click();
  await page.locator("dialog[open] input").fill("Essai fictif");
  await page.locator("dialog[open] button.danger").click();
  await status("cancelled");
  await tab("situation");
  await row.locator("[data-prepare]:has-text('1')").waitFor();
  await page.close();

  // 7. Direction, en arabe sur téléphone : les montants, jamais un nom.
  const phone = await login(browser, "dev-direction", "ar", { width: 375, height: 800 });
  phone.setDefaultTimeout(10_000);
  await phone.locator("nav[aria-label='principal'] button:has-text('المستحقات')").click();
  await phone.locator(`[data-payer='${PAYER}']`).waitFor();
  await clean(phone, "situation, arabe, téléphone");
  await shot(phone, "creances-4-ar");
  await phone.locator("main [data-tab='batches']").click();
  await phone.locator("[data-batch-filter]").selectOption("all");
  await phone.locator(`[data-batch='${number}']`).click();
  await phone.locator("[data-batch-detail] [data-claim]").first().waitFor();
  assert.ok(!(await phone.locator("main").innerText()).includes(`Creance${suffix}`), "aucun nom");
  await clean(phone, "bordereau, arabe, téléphone");
  await shot(phone, "creances-5-ar");
  await phone.locator("main [data-tab='prepare']").click();
  await phone.locator("[data-claims-payer]").selectOption(PAYER);
  await phone.locator(`[data-claimable='${four.number}']`).waitFor();
  assert.ok(!(await phone.locator("main").innerText()).includes(`Creance${suffix}`), "aucun nom");
  await clean(phone, "à réclamer, arabe, téléphone");
  await phone.close();
  assert.equal((await api("dev-reception", "/api/billing/receivables")).status, 403);
  console.log("OK : bordereau préparé, envoyé, répondu, versé, régularisé ; direction sans nom");
} finally {
  await browser.close();
}
