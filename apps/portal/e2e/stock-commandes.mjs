/* global window, innerWidth */
// Stocks (P1-10) : commande depuis les seuils, réception partielle, inventaire avec écart, rappel de lot, dépôts ; arabe, téléphone.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { api, chromium, confirmed, importCatalogs, login, settled, shot, sleep } from "./lib.mjs";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const suffix = String(Date.now()).slice(-6);
const ART = `CM${suffix}`;
const expires = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);
const SEARCH = "input[aria-label='Lot ou article (numéro, code ou nom)']";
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
const post = async (user, path, body, expect = 201) =>
  (await api(user, path, { method: "POST", body, expect })).data;
const tab = (page, name) => page.locator(`[data-tab='${name}']`).click();
const quantity = async () =>
  (await api("dev-storekeeper", `/api/stock/levels?itemCode=${ART}`)).data.lots.reduce(
    (n, l) => n + l.quantity,
    0,
  );

await importCatalogs();
await api("dev-storekeeper", "/api/stock/items/import", {
  method: "POST",
  csv: `code,libelle_fr,libelle_ar,famille,unite,responsable,date_maj\n${ART},Compresse fictive ${suffix},ضمادة وهمية,consommable,paquet,Magasinier test,2026-11-01\n`,
  expect: 200,
});
await api("dev-storekeeper", `/api/stock/thresholds/${ART}`, {
  method: "PUT",
  body: { minimum: 50 },
  expect: 200,
});

const browser = await chromium.launch();
try {
  const keeper = await login(browser, "dev-storekeeper");
  await keeper.locator("[data-tab='orders']").waitFor();

  // 1. Commande : l'article sous le seuil est proposé avec la quantité manquante.
  await tab(keeper, "orders");
  const form = keeper.locator("[data-new-order]");
  await form.locator("[data-order-low]").click();
  assert.equal(await form.locator(`[data-wanted='${ART}'] input`).inputValue(), "50");
  // Les articles des autres essais ne font pas partie de cette commande.
  while (await form.locator(`[data-wanted]:not([data-wanted='${ART}'])`).count())
    await form.locator(`[data-wanted]:not([data-wanted='${ART}']) button`).first().click();
  assert.equal(await form.locator("[data-order-save]").isDisabled(), true, "fournisseur demandé");
  await form.locator("label:has-text('Fournisseur') input").fill(`Fournisseur ${suffix}`);
  await form.locator("[data-order-save]").click();
  const order = keeper.locator(`[data-order]:has-text('Fournisseur ${suffix}')`);
  await order.waitFor();
  console.log("  ✔ commande créée à partir du seuil");

  // 2. Réception partielle, en deux lots.
  await order.locator("[data-order-receive]").click();
  const arrival = order.locator(`[data-arrival='${ART}']`);
  await order.locator("select").selectOption({ label: "Magasin central" });
  await arrival.locator("button:has-text('Autre lot')").click();
  const row = async (i, lot, qty) => {
    const r = arrival.locator(".fields").nth(i);
    await r.locator("input").nth(0).fill(lot);
    await r.locator("input[type=date]").fill(expires);
    await r.locator("input").nth(2).fill(String(qty));
  };
  await row(0, `A${suffix}`, 20);
  await row(1, `B${suffix}`, 40);
  assert.equal(await order.locator("[data-receipt-save]").isDisabled(), true, "60 pour 50");
  await order.locator(".why:has-text('plus que le reste à recevoir (50)')").waitFor();
  await row(1, `B${suffix}`, 10);
  await clean(keeper, "réception");
  await shot(keeper, "stk-1-reception");
  await order.locator("[data-receipt-save]").click();
  await order.locator("[data-order-status='partially_received']").waitFor();
  assert.equal(await quantity(), 30);
  await order.locator("[data-order-print]").click();
  const paper = keeper.frameLocator("iframe.report-frame").locator("body");
  assert.match(await paper.innerText(), new RegExp(`Bon de commande[\\s\\S]*${suffix}`));
  await sleep(300);
  await shot(keeper, "stk-2-bon");
  await keeper.locator("dialog[open] .actions button").first().click();
  console.log("  ✔ réception partielle en deux lots, dépassement refusé, bon de commande");

  // 3. Le reste ne viendra pas : commande soldée avec un motif.
  await order.locator("[data-order-cancel]").click();
  await keeper.locator("dialog[open] input").fill("Rupture chez le fournisseur");
  await keeper.locator("dialog[open] button.primary").click();
  await order.waitFor({ state: "detached" });
  await keeper.locator("[data-order-filter]").selectOption("all");
  await order.locator("text=Rupture chez le fournisseur").waitFor();
  assert.equal(await quantity(), 30, "ce qui est reçu reste");
  await clean(keeper, "commandes");
  console.log("  ✔ commande soldée, stock reçu conservé");

  // 4. Inventaire : aucune quantité attendue pendant le comptage ; elle n'apparaît qu'avec les écarts.
  await tab(keeper, "inventory");
  const start = keeper.locator("[data-inventory-start]");
  await start.locator("select").selectOption({ label: "Magasin central" });
  await start.locator("[data-count-start]").click();
  const counting = keeper.locator("[data-counting]");
  await counting.locator(`[data-count='A${suffix}'] input`).waitFor();
  assert.doesNotMatch(await counting.innerText(), /Attendu/);
  await counting.locator(`[data-count='A${suffix}'] input`).fill("18");
  // Le comptage survit à un changement d'onglet.
  await tab(keeper, "levels");
  await tab(keeper, "inventory");
  assert.equal(await counting.locator(`[data-count='A${suffix}'] input`).inputValue(), "18");
  await counting.locator(`[data-count='B${suffix}'] input`).fill("10");
  await clean(keeper, "comptage");
  await shot(keeper, "stk-3-comptage");
  // Une sortie a lieu pendant le comptage.
  const use = () =>
    post("dev-storekeeper", "/api/stock/consumptions", {
      depot: "MG",
      itemCode: ART,
      quantity: 1,
      reason: "Essai pendant le comptage",
    });
  await use();
  await counting.locator("[data-count-preview]").click();
  const gap = keeper.locator(`[data-gap='A${suffix}']`);
  await gap.locator("text=A bougé pendant le comptage").waitFor();
  assert.match(await gap.innerText(), /19[\s\S]*18[\s\S]*−1/);
  await keeper.locator("[data-gaps] label input").fill("Inventaire de fin de mois");
  // Une autre sortie entre l'écart affiché et la correction : rien n'est appliqué.
  await use();
  const apply = () => keeper.locator("[data-count-apply]").click();
  await confirmed(keeper, apply, /Corriger 1 lot/);
  await keeper.locator("[role=alert]:has-text('a changé depuis le calcul')").waitFor();
  assert.equal(await quantity(), 28);
  assert.match(await gap.innerText(), /18[\s\S]*18[\s\S]*0/);
  await keeper.locator("button:has-text('Revenir au comptage')").click();
  await counting.locator(`[data-count='A${suffix}'] input`).fill("15");
  await counting.locator("[data-count-preview]").click();
  await gap.waitFor();
  assert.doesNotMatch(await gap.innerText(), /A bougé/, "lot recompté");
  await clean(keeper, "écarts");
  await shot(keeper, "stk-4-ecarts");
  await confirmed(keeper, apply, /Corriger 1 lot/);
  await keeper.locator("[role=status]:has-text('Inventaire INV-')").waitFor();
  assert.equal(await quantity(), 25, "niveau corrigé");
  await keeper.locator("[data-inventory]").first().locator("summary").click();
  await keeper.locator("[data-inventory] li:has-text('18 → 15')").first().waitFor();
  console.log("  ✔ inventaire à l'aveugle, sorties simultanées détectées, niveau corrigé et tracé");

  // 5. Rappel : le magasin a le nombre, la pharmacie les noms.
  const patient = await post("dev-reception", "/api/patients", {
    givenName: "Rappel",
    familyName: `Lot${suffix}`,
    sex: "female",
    birthDate: "1988-03-03",
    phone: `0077${suffix}5`,
    confirmNotDuplicate: true,
  });
  await post("dev-storekeeper", "/api/stock/consumptions", {
    depot: "MG",
    itemCode: ART,
    quantity: 2,
    patientId: patient.id,
    reason: "Pansement",
  });
  const find = async (page) => {
    await tab(page, "trace");
    await page.locator(SEARCH).fill(`A${suffix}`);
    await page.locator(`[data-found-lot='A${suffix}']`).click();
    await page.locator(`[data-trace='A${suffix}']`).waitFor();
  };
  await find(keeper);
  assert.equal(await keeper.locator("[data-trace-count]").innerText(), "1");
  assert.ok(!(await keeper.locator("main").innerText()).includes(`Lot${suffix}`));
  const pharmacy = await login(browser, "dev-pharmacy");
  await pharmacy.locator("nav button:has-text('Stocks')").click();
  await find(pharmacy);
  await pharmacy.locator(`[data-trace]:has-text('Lot${suffix}')`).waitFor();
  assert.equal(await pharmacy.locator("[data-withdraw]").isDisabled(), true, "article du magasin");
  await clean(pharmacy, "rappel");
  await shot(pharmacy, "stk-5-rappel");
  await pharmacy.locator("[data-trace-print]").click();
  assert.ok(
    (await pharmacy.frameLocator("iframe.report-frame").locator("body").innerText()).includes(
      patient.identifier,
    ),
  );
  await keeper.locator("[data-withdraw]").click();
  await keeper.locator("dialog[open] input").fill("Rappel du fabricant");
  await keeper.locator("dialog[open] button.primary").click();
  await keeper.locator("[data-trace]:has-text('Il ne reste rien')").waitFor();
  assert.equal(await quantity(), 10, "seul l'autre lot reste");
  console.log("  ✔ rappel : nombre au magasin, noms à la pharmacie, lot retiré");

  // 6. Dépôts.
  await tab(keeper, "depots");
  await keeper.locator("[data-depot-code]").fill(`D${suffix}`);
  await keeper.locator("[data-depot-name]").fill(`Réserve essai ${suffix}`);
  await keeper.locator("[data-depot-save]").click();
  const depot = keeper.locator(`[data-depot-row='D${suffix}']`);
  await depot.locator("button").click();
  await keeper.locator("[data-depot-active]").uncheck();
  await clean(keeper, "dépôts");
  await shot(keeper, "stk-6-depots");
  await keeper.locator("[data-depot-save]").click();
  await depot.locator("text=Fermé").waitFor();
  await keeper.locator("[data-depot-row='LAB'] button").click();
  await keeper.locator("[data-depot-active]").uncheck();
  await keeper.locator("[data-depot-save]").click();
  await keeper.locator("[role=alert]:has-text('approvisionne un service')").waitFor();
  await tab(keeper, "receive");
  await keeper.locator("select[aria-label='Dépôt'] option").first().waitFor({ state: "attached" });
  assert.equal(
    await keeper.locator(`select[aria-label='Dépôt'] option[value='D${suffix}']`).count(),
    0,
    "un dépôt fermé n'est plus proposé",
  );
  console.log("  ✔ dépôt créé puis fermé ; dépôt d'un service protégé");

  // 7. Arabe sur téléphone.
  const ar = await login(browser, "dev-storekeeper", "ar", { width: 390, height: 844 });
  for (const name of ["orders", "inventory", "trace", "depots"]) {
    await tab(ar, name);
    if (name === "orders") await ar.locator("[data-order-filter]").selectOption("all");
    if (name === "inventory") {
      await ar.locator("[data-inventory-start] select").selectOption("MG");
      await ar.locator("[data-count-start]").click();
      await ar.locator(`[data-count='B${suffix}'] input`).waitFor();
    }
    await sleep(900);
    await clean(ar, `${name} en arabe sur téléphone`);
    await shot(ar, `stk-7-ar-${name}`);
  }
  console.log("OK : commandes, inventaire, rappel de lot et dépôts vérifiés.");
} finally {
  await browser.close();
}
