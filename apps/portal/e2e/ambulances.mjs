/* global window, innerWidth, sessionStorage */
// Ambulances (P5-07) : véhicule, appel par la réception, départ avec équipage, étapes, message, arrivée préremplie aux urgences,
// transfert demandé depuis les urgences, relève, registre, direction ; arabe et téléphone. Personnes et lieux fictifs.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { api, chromium, login, shot } from "./lib.mjs";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const suffix = String(Date.now()).slice(-6);
const [ONE, TWO] = [`Ambulance A${suffix}`, `Ambulance B${suffix}`];
const PLACE = `Carrefour ${suffix}`;
const REASON = `Chute fictive ${suffix}`;
const clean = async (page, what) => {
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
const field = (page, name) => page.locator(`[data-call-form] [data-field='${name}']`);
const chooseVehicle = async (page, name) => {
  const option = page.locator("[data-pick-vehicle] option", { hasText: name });
  await option.waitFor({ state: "attached" });
  await page.selectOption("[data-pick-vehicle]", await option.getAttribute("value"));
};
const depart = async (page, vehicle, driver) => {
  await chooseVehicle(page, vehicle);
  await page.selectOption("[data-seat='0'] [data-seat-who]", "other");
  await page.fill("[data-seat='0'] [data-seat-name]", driver);
  await page.click("[data-send]");
};

const browser = await chromium.launch();
let step = "";
try {
  step = "véhicules";
  const desk = await login(browser, "dev-reception");
  await nav(desk, "Ambulances");
  await desk.click("[data-tab='vehicles']");
  for (const [name, plate] of [
    [ONE, `A${suffix} D`],
    [TWO, `B${suffix} D`],
  ]) {
    await desk.click("[data-vehicle-new]");
    const form = desk.locator("[data-vehicle-form]");
    await form.locator("h2", { hasText: "Ajouter un véhicule" }).waitFor();
    assert.equal(await form.locator("[data-save-vehicle]").isDisabled(), true);
    await form.locator("[data-field='name']").fill(name);
    await form.locator("[data-field='plate']").fill(plate);
    await form.locator("[data-field='equipment']").fill("Brancard");
    await form.locator("[data-save-vehicle]").click();
    await desk.locator(`[data-vehicle-card='${name}']`).waitFor();
  }
  await desk.click("[data-vehicle-new]");
  await desk.fill("[data-vehicle-form] [data-field='name']", "Doublon");
  await desk.fill("[data-vehicle-form] [data-field='plate']", `a${suffix}d`);
  await desk.click("[data-save-vehicle]");
  await desk.getByText(`Cette immatriculation est celle de ${ONE}.`).waitFor();
  await desk.locator(`[data-vehicle-row='${ONE}'] button`).click();
  await desk.locator(`[data-vehicle-card='${ONE}']`).waitFor();
  await shot(desk, "ambulances-vehicules");
  await clean(desk, "véhicules");
  console.log("OK véhicules : deux ajoutés, immatriculation en double refusée");

  step = "appel";
  await desk.click("[data-new-call]");
  assert.equal(await desk.locator("[data-save-call]").isDisabled(), true);
  await field(desk, "place").fill(PLACE);
  await field(desk, "reason").fill(REASON);
  await field(desk, "urgent").selectOption("yes");
  await field(desk, "callerName").fill("Voisin fictif");
  await field(desk, "callerPhone").fill("77 00 00 00");
  await field(desk, "sex").selectOption("male");
  await field(desk, "age").fill("40");
  await field(desk, "note").fill("Chemise rouge");
  await shot(desk, "ambulances-appel");
  await clean(desk, "appel");
  await desk.click("[data-save-call]");
  await desk.getByText(/Appel enregistré : mission MA-/).waitFor();
  const card = desk.locator("[data-mission-card]");
  await card.waitFor();
  const number = await card.getAttribute("data-mission-card");
  console.log("OK appel : urgent, personne décrite sans dossier");

  step = "départ";
  assert.equal(await desk.locator("[data-send]").isDisabled(), true);
  await shot(desk, "ambulances-depart");
  await clean(desk, "départ");
  await depart(desk, ONE, "Conducteur fictif");
  await desk.locator("[data-mission-card][data-status='dispatched']").waitFor();
  await desk.locator(`[data-fleet] [data-vehicle='${ONE}'] [data-status='dispatched']`).waitFor();
  await desk.locator("[data-crew]", { hasText: "Conducteur fictif" }).waitFor();
  // Le lieu change en route : l'ancien reste au journal.
  await desk.click("[data-correct]");
  await field(desk, "place").fill(`${PLACE} nord`);
  await desk.click("[data-save-call]");
  await desk.locator("[data-event='corrected']", { hasText: `${PLACE} → ${PLACE} nord` }).waitFor();

  step = "relève";
  await desk.click("[data-reassign]");
  await chooseVehicle(desk, TWO);
  await desk.fill("[data-reassign-reason]", "Crevaison en route");
  await desk.click("[data-send]");
  await desk.locator("[data-event='reassigned']", { hasText: TWO }).waitFor();
  await desk.locator(`[data-fleet] [data-vehicle='${ONE}']`, { hasText: "Disponible" }).waitFor();
  console.log("OK départ, lieu corrigé et véhicule changé en route ; le premier est libre");

  step = "sur place";
  await desk.click("[data-next]");
  await desk.locator("[data-mission-card][data-status='on_site']").waitFor();
  await desk.click("[data-next]");
  await desk.locator("[data-mission-card][data-status='transporting']").waitFor();
  await desk.fill("[data-note]", "Conscient, bras immobilisé");
  await desk.click("[data-add-note]");
  await desk.locator("[data-event='note']", { hasText: "bras immobilisé" }).waitFor();
  await shot(desk, "ambulances-mission");
  await clean(desk, "mission");

  step = "arrivée aux urgences";
  const nurse = await login(browser, "dev-nurse");
  await nav(nurse, "Urgences");
  const expected = nurse.locator(`[data-expected-mission='${number}']`);
  await expected.locator("[data-crew-note]", { hasText: "bras immobilisé" }).waitFor();
  await shot(nurse, "ambulances-attendue");
  await clean(nurse, "ambulance attendue");
  await expected.locator("[data-expected-register]").click();
  await nurse.waitForSelector("[data-arrival]");
  assert.equal(await nurse.inputValue("[data-arrival] [name='unknownAge']"), "40");
  assert.equal(await nurse.inputValue("[data-arrival] [name='unknownNote']"), "Chemise rouge");
  assert.equal(await nurse.inputValue("[data-arrival] [data-field='arrivalMode']"), "ambulance");
  await nurse.locator("[data-save-arrival]:not([disabled])").waitFor();
  await nurse.click("[data-save-arrival]");
  await nurse.locator(`[data-brought-by='${number}']`, { hasText: "bras immobilisé" }).waitFor();
  assert.equal(
    await nurse.inputValue("[data-triage-form] [data-field='complaint']"),
    REASON,
    "motif prérempli",
  );
  await expected.waitFor({ state: "detached" });
  await shot(nurse, "ambulances-urgences");
  await clean(nurse, "dossier aux urgences");
  await desk.locator("[data-mission-card][data-status='arrived']").waitFor({ timeout: 20_000 });
  console.log("OK urgences : personne inscrite avec ce que l'équipage a transmis, mission arrivée");

  step = "transfert";
  const { data: patient } = await api("dev-reception", "/api/patients", {
    method: "POST",
    body: {
      givenName: "Transfert",
      familyName: `Ambul${suffix}`,
      sex: "female",
      birthDate: "1980-01-01",
      phone: `77 ${suffix.slice(0, 2)} ${suffix.slice(2, 4)} ${suffix.slice(4, 6)}`,
      confirmNotDuplicate: true,
    },
    expect: 201,
  });
  const { data: acts } = await api(
    "dev-nurse",
    "/api/catalog/acts?department=URG&category=consultation",
  );
  const { data: visit } = await api("dev-nurse", "/api/emergency/arrivals", {
    method: "POST",
    body: { patientId: patient.id, payerCode: "DIRECT", actCode: acts[0].code },
    expect: 201,
  });
  const doctor = await login(browser, "dev-doctor");
  await nav(doctor, "Urgences");
  await doctor.locator(`[data-visit='${visit.encounterId}']`).click();
  await doctor.waitForSelector("[data-visit-panel='open']");
  await api("dev-doctor", `/api/emergency/visits/${visit.encounterId}/decisions`, {
    method: "POST",
    body: { outcome: "transfer", destination: "Autre hôpital fictif" },
    expect: 201,
  });
  await doctor.reload();
  await nav(doctor, "Urgences");
  await doctor.click("[data-tab='register']");
  await doctor
    .locator("button", { hasText: `Ambul${suffix}` })
    .first()
    .click();
  await doctor.waitForSelector("[data-transfer-ambulance='none']");
  assert.equal(await doctor.locator("[data-transfer-ask]").isDisabled(), true);
  await doctor.fill("[data-transfer-note]", "Patient sous oxygène");
  await doctor.selectOption("[data-transfer-urgent]", "yes");
  await clean(doctor, "demande de transfert");
  await doctor.click("[data-transfer-ask]");
  await doctor.waitForSelector("[data-transfer-ambulance='called']");
  await shot(doctor, "ambulances-transfert");
  await desk.click("[data-tab='missions']");
  await desk
    .locator("[data-mission]", { hasText: "Patient sous oxygène" })
    .locator("button")
    .click();
  await card.filter({ hasText: "Autre hôpital fictif" }).waitFor();
  await depart(desk, ONE, "Conducteur fictif");
  await desk.locator("[data-mission-card][data-status='dispatched']").waitFor();
  await desk.click("[data-next]");
  await desk.locator("[data-mission-card][data-status='on_site']").waitFor();
  await desk.click("[data-no-transport]");
  await desk.fill("dialog input", "Transfert refusé par la famille");
  await desk.locator("dialog button.danger").click();
  await desk.locator("[data-mission-card][data-status='no_transport']").waitFor();
  console.log("OK transfert : demandé depuis les urgences, puis clos sans transport");

  step = "registre";
  await desk.click("[data-tab='register']");
  await desk.locator(`[data-mission='${number}'] button`).click();
  await desk.locator("[data-registered]").waitFor();
  await shot(desk, "ambulances-registre");
  await clean(desk, "registre");
  const [file] = await Promise.all([desk.waitForEvent("download"), desk.click("[data-export]")]);
  assert.match(file.suggestedFilename(), /^ambulances-.*\.csv$/);

  step = "véhicule hors service";
  await desk.click("[data-tab='vehicles']");
  for (const name of [ONE, TWO]) {
    await desk.locator(`[data-vehicle-row='${name}'] button`).click();
    await desk.locator(`[data-vehicle-card='${name}']`).waitFor();
    assert.equal(await desk.locator("[data-state-save]").isDisabled(), true);
    await desk.selectOption("[data-new-state]", "retired");
    await desk.fill("[data-state-reason]", "Fin de l'essai");
    await desk.click("[data-state-save]");
    await desk.locator(`[data-vehicle-card='${name}'][data-status='retired']`).waitFor();
  }
  console.log("OK registre exporté, véhicules retirés avec un motif");

  step = "direction";
  const boss = await login(browser, "dev-direction");
  await boss.waitForSelector("[data-ambulance-summary] [data-count='amb.count.total']");
  const text = await boss.textContent("[data-ambulance-summary]");
  assert.equal(text.includes(suffix), false, "aucun nom");
  await boss.locator("[data-ambulance-summary]").scrollIntoViewIfNeeded();
  await shot(boss, "ambulances-direction");
  await clean(boss, "direction");

  step = "arabe et téléphone";
  const ar = await login(browser, "dev-nurse", "ar", { width: 360, height: 780 });
  await ar.evaluate(() => sessionStorage.setItem("screen", "ambulance"));
  await ar.reload();
  await ar.waitForSelector("[data-new-call]");
  for (const tab of ["missions", "vehicles", "register"]) {
    await ar.click(`[data-tab='${tab}']`);
    await ar.waitForLoadState("networkidle").catch(() => {});
    await clean(ar, `${tab} en arabe`);
    await shot(ar, `ambulances-ar-${tab}`);
  }
  await ar.click("[data-new-call]");
  await ar.waitForSelector("[data-call-form]");
  await clean(ar, "appel en arabe");
  await shot(ar, "ambulances-ar-appel");
  console.log("OK direction sans nom ; arabe, 360 px : aucun débordement, aucun défaut");
} catch (e) {
  console.error(`ÉCHEC à l'étape « ${step} »`);
  let n = 0;
  for (const c of browser.contexts())
    for (const p of c.pages()) await shot(p, `ambulances-echec-${(n += 1)}`);
  throw e;
} finally {
  await browser.close();
}
