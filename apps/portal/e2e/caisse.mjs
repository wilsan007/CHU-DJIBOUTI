/* global window, innerWidth */
// Caisse (P1-09) : somme reçue et monnaie, reçu puis duplicata, remise en francs, bon de prestations, suivi d'une demande,
// devis, fiche de clôture, rapport du jour égal à la somme des reçus ; arabe et téléphone.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { api, chromium, confirmed, importCatalogs, login, shot, sleep, settled } from "./lib.mjs";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const suffix = String(Date.now()).slice(-6);
const digits = (s) => Number(String(s).replace(/[^\d-]/g, ""));
const until = async (fn, what) => {
  for (let i = 0; i < 40; i += 1) {
    const v = await fn();
    if (v) return v;
    await sleep(500);
  }
  throw new Error(`Délai dépassé : ${what}`);
};
const clean = async (page, what) => {
  if (!(await page.evaluate(() => Boolean(window.axe)))) await page.addScriptTag({ path: axePath });
  await settled(page);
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
/** Contenu de la page à imprimer, puis fermeture de la boîte. */
const printed = async (page, name) => {
  const text = await page.frameLocator("iframe.report-frame").locator("body").innerText();
  if (name) await shot(page, name);
  await page.locator("dialog[open] .actions button").first().click();
  await page.locator("iframe.report-frame").waitFor({ state: "detached" });
  return text;
};

await importCatalogs();
const day = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const revenue = async (groupBy = "day") =>
  (
    await api(
      "dev-direction",
      `/api/billing/reports/revenue?from=${day}&to=${day}&groupBy=${groupBy}`,
      { expect: 200 },
    )
  ).data;
const start = await revenue();

const person = async (n) => {
  const patient = await post(
    "dev-reception",
    "/api/patients",
    {
      givenName: `Client${n}`,
      familyName: `Caisse${suffix}`,
      sex: "male",
      birthDate: `198${n}-03-0${n}`,
      phone: `0077${suffix}${n}`,
      confirmNotDuplicate: true,
    },
    201,
  );
  const admission = await post(
    "dev-reception",
    "/api/admissions",
    { patientId: patient.id, departmentCode: "CONS", payerCode: "DIRECT", actCode: "CONS-GEN" },
    201,
  );
  return { patient, ...admission };
};
const first = await person(1);
const second = await person(2);
const order = await post(
  "dev-doctor",
  "/api/service-orders",
  {
    patientId: first.patient.id,
    encounterId: first.encounter.id,
    items: [{ actCode: "LAB-GLY", quantity: 1 }],
  },
  201,
);
const receipts = [];

const browser = await chromium.launch();
try {
  const page = await login(browser, "dev-cashier");
  const opener = page.getByRole("button", { name: "Ouvrir ma caisse" });
  await page.getByText("Caisse ouverte").or(opener).first().waitFor();
  if (await opener.count()) await opener.click();
  await page.getByText("Caisse ouverte").waitFor();

  // 1. Espèces : somme insuffisante refusée avec le motif, puis monnaie à rendre.
  const card = page.locator(`[data-invoice='${first.invoice.number}']`);
  await card.waitFor();
  const goButton = card.locator("button:has-text('Encaisser')");
  await card.locator("[data-received]").fill("1500");
  await until(async () => /Il manque 500 FDJ/.test(await card.innerText()), "motif affiché");
  assert.ok(
    (await goButton.isDisabled()) || (await goButton.getAttribute("aria-disabled")) === "true",
  );
  await card.locator("[data-received]").fill("5000");
  assert.match(await card.locator(".change").innerText(), /3\s000 FDJ/);
  await clean(page, "encaissement");
  await shot(page, "caisse-1-monnaie");
  await goButton.click();
  const last = page.locator("[data-last-payment]");
  await last.waitFor();
  assert.match(await last.locator("[data-change]").innerText(), /3\s000 FDJ/);
  assert.ok(
    await last.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= window.innerHeight;
    }),
    "la monnaie à rendre est visible sans défiler",
  );
  receipts.push((await last.innerText()).match(/R-\d+/)[0]);
  await shot(page, "caisse-2-paye");
  await last.locator("[data-print-receipt]").click();
  const original = await printed(page, "caisse-3-recu");
  assert.ok(original.includes(receipts[0]));
  assert.doesNotMatch(original, /DUPLICATA/);
  console.log("  ✔ somme insuffisante refusée, monnaie calculée, reçu original");

  // 2. Remise en francs, puis paiement par carte (pas de somme reçue).
  const card2 = page.locator(`[data-invoice='${second.invoice.number}']`);
  await card2.locator("details.discount > summary").click();
  await card2.locator("[data-discount-unit]").selectOption("amount");
  await card2.locator("input[placeholder='Remise en FDJ']").fill("150");
  await card2.locator("input[placeholder='Motif']").fill("Essai de remise");
  await card2.locator("button:has-text('Appliquer')").click();
  await card2.locator("text=/1\\s850 FDJ/").first().waitFor();
  await card2.locator("label:has(input[value='card'])").click();
  assert.equal(await card2.locator("[data-received]").count(), 0);
  await card2.locator("button:has-text('Encaisser')").click();
  await until(async () => (await last.innerText()).includes("Client2"), "second paiement affiché");
  receipts.push((await last.innerText()).match(/R-\d+/)[0]);
  assert.equal(await last.locator("[data-change]").count(), 0, "pas de monnaie par carte");

  // 3. Demande d'analyse : bon de prestations aussitôt après le paiement.
  const card3 = page.locator("[data-invoice]", { hasText: order.number });
  await card3.locator("button:has-text('Encaisser')").click();
  await last.locator("[data-print-voucher]").waitFor();
  receipts.push((await last.innerText()).match(/R-\d+/)[0]);
  await last.locator("[data-print-voucher]").click();
  assert.match(await printed(page, "caisse-4-bon"), /T-LAB-\d{6}/);
  console.log("  ✔ remise en francs, paiement par carte, bon de prestations avec le ticket");

  // 4. Retrouver la facture par le numéro du reçu : duplicata et suivi.
  await page.locator("[data-tab='invoices']").click();
  const search = page.locator("[data-credit-section] input[type='search']");
  await search.fill(receipts[0]);
  const row = page.locator(`[data-invoice-row='${first.invoice.number}']`);
  await row.waitFor();
  await until(
    async () => (await page.locator("[data-invoice-row]").count()) === 1,
    "une seule facture pour ce reçu",
  );
  await row.locator("[data-print-receipt]:has-text('duplicata')").click();
  assert.match(await printed(page, "caisse-5-duplicata"), /DUPLICATA n° 1/);
  await search.fill(order.number);
  await page.locator("[data-open-trace]").click();
  const trace = page.locator("dialog[open]");
  await trace.getByText("Tickets envoyés aux services").waitFor();
  assert.match(await trace.innerText(), /Paiement validé à la caisse/);
  assert.match(await trace.innerText(), /Bon de prestations imprimé/);
  assert.doesNotMatch(await trace.innerText(), /trace\./, "toutes les étapes ont un nom");
  await shot(page, "caisse-6-suivi");
  await trace.locator("button:has-text('Fermer')").click();
  await search.fill(`Caisse${suffix}`);
  await until(
    async () =>
      (await page.locator("[data-invoice-row]", { hasText: `Caisse${suffix}` }).count()) === 3,
    "les trois factures du nom cherché",
  );
  await clean(page, "factures");
  await shot(page, "caisse-7-factures");
  console.log("  ✔ facture retrouvée, duplicata numéroté, suivi de la demande");

  // 5. Rapport du jour : égal à la somme des reçus du scénario.
  const list = (
    await api("dev-cashier", `/api/billing/invoices?q=Caisse${suffix}&limit=50`, { expect: 200 })
  ).data.invoices.filter((i) => i.patient.name.includes(`Caisse${suffix}`)); // la recherche tolère les fautes de frappe
  assert.deepEqual(list.map((i) => i.receipt.number).sort(), [...receipts].sort());
  const mine = list.reduce((s, i) => s + i.amountDue, 0);
  const now = await revenue();
  assert.equal(now.total - start.total, mine, "total du jour = somme des reçus");
  assert.equal(now.receiptCount - start.receiptCount, receipts.length);
  await page.locator("[data-tab='reports']").click();
  await until(
    async () =>
      (await page.locator("[data-revenue-total]").count()) &&
      digits(await page.locator("[data-revenue-total]").innerText()) === now.total,
    "total du rapport à l'écran",
  );
  await page.locator("[data-revenue-group]").selectOption("method");
  await page.locator("[data-revenue-row='card']").waitFor();
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("[data-revenue-csv]").click(),
  ]);
  assert.equal(file.suggestedFilename(), `recettes-${day}-${day}-method.csv`);
  const csv = await readFile(await file.path(), "utf8");
  assert.ok(csv.startsWith("\ufeffgroupe,libelle"), "accents lisibles dans un tableur");
  assert.ok(csv.trimEnd().endsWith(`,${now.total}`), "même total dans le fichier");
  await clean(page, "rapports");
  console.log("  ✔ total du jour = somme des reçus, à l'écran et dans le fichier");

  // 6. Clôture : écart affiché et fiche imprimable.
  await page.locator("[data-tab='pay']").click();
  await page.locator("[data-close-session] summary").click();
  await page.locator("[data-close-session] input").first().fill("0");
  await confirmed(
    page,
    () => page.click("[data-close-session] button:has-text('Clôturer la caisse')"),
    /ne se rouvre pas/,
  );
  await page.locator("[data-print-session]").click();
  const sheet = await printed(page, "caisse-8-fiche");
  assert.match(sheet, /Écart/);
  assert.match(sheet, /Signature du responsable/);
  await page.locator("[data-tab='reports']").click();
  await page.locator("[data-session] [data-print-session]").first().waitFor();
  await shot(page, "caisse-9-rapports");
  console.log("  ✔ fiche de clôture");

  // 7. Devis à la réception : montants, quantité invalide, rien de facturé.
  const desk = await login(browser, "dev-reception");
  await desk.locator("[data-tab='quote']").click();
  const quote = desk.locator("[data-quote]");
  await quote.locator("[data-quote-payer]").selectOption("DIRECT");
  const act = quote.locator("input[type='search']").last();
  await act.fill("glycemie");
  await quote.locator("[data-quote-act='LAB-GLY']").click();
  const qty = quote.locator("[data-quote-line='LAB-GLY'] input");
  await qty.fill("0");
  assert.equal(await qty.getAttribute("aria-invalid"), "true");
  assert.equal(await quote.locator("[data-quote-sum]").count(), 0);
  await qty.fill("2");
  await quote.locator("[data-quote-sum]").waitFor();
  await clean(desk, "devis");
  await shot(desk, "caisse-10-devis");
  await quote.locator("[data-quote-print]").click();
  assert.match(await printed(desk, "caisse-11-devis-imprime"), /Ce devis n'est pas une facture/);
  assert.equal((await revenue()).total, now.total);
  console.log("  ✔ devis imprimé, rien n'est facturé");

  // 8. Direction : recettes et toutes les caisses, sans nom de patient.
  const dir = await login(browser, "dev-direction");
  await dir.locator("[data-revenue-total]").waitFor();
  await dir.locator("[data-session]").first().waitFor();
  assert.doesNotMatch(await dir.locator("main").innerText(), new RegExp(`Caisse${suffix}`));
  await clean(dir, "direction");
  await dir.locator("[data-revenue-group]").selectOption("department");
  await dir.locator("[data-revenue-row='LAB']").waitFor();
  await shot(dir, "caisse-12-direction");

  // 9. Arabe sur téléphone : les quatre onglets.
  const ar = await login(browser, "dev-cashier", "ar", { width: 390, height: 844 });
  await ar.locator("html[dir='rtl']").waitFor();
  for (const tab of ["pay", "invoices", "quote", "reports"]) {
    await ar.locator(`[data-tab='${tab}']`).click();
    await ar.waitForLoadState("networkidle").catch(() => undefined);
    await sleep(500);
    await clean(ar, `${tab} en arabe sur téléphone`);
    await shot(ar, `caisse-13-ar-${tab}`);
  }
  console.log("  ✔ direction sans nom de patient ; arabe sur téléphone");
  console.log("OK : caisse, reçus, devis et rapports vérifiés.");
} finally {
  await browser.close();
}
