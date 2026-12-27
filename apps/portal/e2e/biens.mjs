// Biens et pannes : le magasin ajoute un ordinateur, l'imagerie signale sa panne, le
// magasin répare ; un lot de mobilier est mis au rebut ; la direction lit les nombres sans aucun nom de bien.
import assert from "node:assert/strict";
import { api, chromium, login, shot } from "./lib.mjs";

const suffix = String(Date.now()).slice(-6);
const device = `E2E-${suffix}`;
const chairs = `E2E-CH-${suffix}`;
const open = async (page) => {
  await page.click("nav[aria-label='principal'] button:has-text('Biens et pannes')");
  await page.locator("[data-tab='list']").waitFor();
};
const find = async (page, code) => {
  await page.locator(".asset-filters input").fill(code);
  await page.locator(`[data-asset='${code}']`).click();
  await page.locator(`[data-asset-file='${code}']`).waitFor();
};

const browser = await chromium.launch();
try {
  // 1. Le magasinier ajoute un ordinateur au service d'imagerie.
  const keeper = await login(browser, "dev-storekeeper");
  await open(keeper);
  await keeper.click("[data-tab='new']");
  const form = keeper.locator("[data-new-asset]");
  await form.locator("[data-field='code']").fill(device);
  await form.locator("[data-field='label']").fill(`Ordinateur ${suffix}`);
  await form.locator("[data-field='category']").selectOption("it");
  await form.locator("[data-field='departmentCode']").selectOption("IMG");
  await form.locator("[data-field='floor']").selectOption("0");
  await form.locator("[data-field='room']").fill("Salle 3");
  await form.locator("[data-field='serialNumber']").fill(`SN-${suffix}`);
  await form.locator("button:has-text('Ajouter le bien')").click();
  await keeper.locator(`text=Bien ${device} ajouté.`).waitFor();
  // Une ambulance n'entre pas ici : l'écran dit où elle va.
  await form.locator("[data-field='label']").fill(`Ambulance ${suffix}`);
  await form.locator("[data-field='category']").selectOption("vehicle");
  await form.locator("[data-field='quantity']").fill("1");
  await form.locator("button:has-text('Ajouter le bien')").click();
  await form.locator("[role=alert]:has-text('« Ambulances »')").waitFor();
  await shot(keeper, "biens-ambulance");
  await keeper.click("[data-tab='list']");
  const imagingFold = keeper.locator("[data-fold='IMG']");
  assert.equal(await imagingFold.locator("[data-asset]").count(), 0, "replié : aucun bien affiché");
  await imagingFold.locator("> h3 > button").click();
  await imagingFold.locator(`[data-asset='${device}']`).waitFor();
  await shot(keeper, "biens-liste");
  console.log("  ✔ magasin : bien ajouté et rangé dans son service");

  // 2. L'imagerie signale la panne ; elle ne peut pas gérer l'inventaire.
  const imaging = await login(browser, "dev-imaging");
  await open(imaging);
  assert.equal(await imaging.locator("[data-tab='new']").count(), 0, "pas d'ajout sans le droit");
  await find(imaging, device);
  assert.equal(await imaging.locator("[data-edit-asset], [data-remove-asset]").count(), 0);
  const report = imaging.locator("[data-report-fault]");
  assert.equal(await report.locator("button.primary").isDisabled(), true, "rien n'est rempli");
  await report.locator("[data-field='description']").fill("Ne s'allume plus");
  await report.locator("[data-field='blocking']").selectOption("true");
  await report.locator("button.primary").click();
  await imaging.locator(`[data-asset-file='${device}'] [data-fault][data-status='open']`).waitFor();
  assert.equal(await imaging.locator("[data-start-fault], [data-close-fault]").count(), 0);
  await shot(imaging, "biens-panne");
  // Un appareil médical ne se signale pas ici : le lien mène au bon endroit.
  await imaging.locator("[data-medical-fault]").click();
  await imaging.locator("[data-equipment-faults]").waitFor();
  console.log("  ✔ imagerie : panne signalée ; appareil médical renvoyé au service biomédical");

  // 3. Le magasin prend en charge puis remet en service.
  await keeper.click("[data-tab='faults']");
  const fault = keeper.locator(`[data-fault]:has([data-open-asset='${device}'])`);
  await fault.locator("[data-start-fault]").click();
  await keeper
    .locator(`[data-fault][data-status='in_progress']:has([data-open-asset='${device}'])`)
    .waitFor();
  await fault.locator("[data-close-fault] > summary").click();
  await fault.locator("[data-field='outcome']").selectOption("repaired");
  await fault.locator("[data-field='note']").fill("Alimentation remplacée");
  await shot(keeper, "biens-pannes");
  await fault.locator("[data-close-fault] button.primary").click();
  await fault.waitFor({ state: "hidden" }); // rangée dans les pannes closes, repliées
  await keeper.click("[data-tab='list']");
  await find(keeper, device);
  await keeper.locator(`[data-asset-file='${device}'] h2 >> text=En service`).waitFor();
  console.log("  ✔ magasin : panne prise en charge, bien remis en service");

  // 4. Un lot de chaises : quatre cassées, mises au rebut, le nombre diminue tout seul.
  await api("dev-storekeeper", "/api/assets", {
    method: "POST",
    body: { code: chairs, label: `Chaise ${suffix}`, category: "furniture", quantity: 10 },
    expect: 201,
  });
  await api("dev-nurse", `/api/assets/items/${chairs}/faults`, {
    method: "POST",
    body: { description: "Pieds cassés", blocking: true, quantity: 4 },
    expect: 201,
  });
  await find(keeper, chairs);
  const file = keeper.locator(`[data-asset-file='${chairs}']`);
  await file.locator("[data-close-fault] > summary").click();
  await file.locator("[data-field='outcome']").selectOption("scrapped");
  await file.locator("[data-close-fault] [data-field='note']").fill("Irréparables");
  await file.locator("[data-close-fault] button.primary").click();
  await keeper.locator("dialog[open] button:has-text('Irréparable')").click();
  await file.locator("li:has-text('4 sorti(s)')").waitFor();
  assert.equal(
    (await api("dev-storekeeper", `/api/assets/items/${chairs}`)).data.quantity,
    6,
    "quatre chaises ont quitté l'inventaire",
  );
  console.log("  ✔ mise au rebut : le nombre diminue, le motif reste");

  // 5. La direction : des nombres par service, jamais un bien, et pas d'écran de gestion.
  const direction = await login(browser, "dev-direction");
  const card = direction.locator("[data-direction-assets]");
  await card.waitFor();
  const { assets } = (await api("dev-direction", "/api/dashboard")).data;
  assert.equal(
    Number((await card.locator("[data-tile='assetsTotal'] .tile-value").innerText()).trim()),
    assets.total,
  );
  assert.ok(!(await card.innerText()).includes(suffix), "aucun nom de bien");
  assert.equal(await direction.locator("button:has-text('Biens et pannes')").count(), 0);
  await card.scrollIntoViewIfNeeded();
  await shot(direction, "biens-direction");
  console.log("  ✔ direction : nombres seulement");
} finally {
  await browser.close();
}
