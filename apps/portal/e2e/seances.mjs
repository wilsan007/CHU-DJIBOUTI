/* global window, innerWidth */
// Séances (P5-03) : postes, programme prescrit, séances placées, refus sans paiement, caisse, installation, surveillance, fin,
// absence, déplacement, panne, registre, dossier du médecin, direction ; arabe et téléphone. Personnes et consignes fictives.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { api, chromium, login, payPending, settled, shot, sleep } from "./lib.mjs";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const suffix = String(Date.now()).slice(-6);
const [ONE, TWO, CHAIR] = [`Poste A${suffix}`, `Poste B${suffix}`, `Fauteuil ${suffix}`];
const NAME = `Seance${suffix}`;
const today = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
const local = (minutes) =>
  new Date(Date.now() + 3 * 3_600_000 + minutes * 60_000).toISOString().slice(0, 16);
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
const nav = (page, id) =>
  page.locator("nav[aria-label='principal'] button", { hasText: id }).first().click();
const field = (page, name) => page.locator(`[data-field='${name}']`);
const pickStation = async (page, name, station) => {
  const option = field(page, name).locator("option", { hasText: station });
  await option.waitFor({ state: "attached" });
  await field(page, name).selectOption(await option.getAttribute("value"));
};
const addStation = async (page, name, kind) => {
  await page.click("[data-station-new]");
  const form = page.locator("[data-station-card='new']");
  await form.waitFor();
  assert.equal(await form.locator("[data-save-station]").isDisabled(), true);
  if (kind) await form.locator(`input[value='${kind}']`).check({ force: true });
  await field(page, "name").fill(name);
  await page.click("[data-save-station]");
  await page.locator(`[data-station-card='${name}']`).waitFor();
};
const card = (page, status) =>
  page.locator(`[data-session-card]${status ? `[data-status='${status}']` : ""}`);
const newSession = async (page, station, minutes) => {
  const single = page.locator("[data-single]");
  if ((await single.getAttribute("open")) === null) await single.locator("summary").click();
  await pickStation(page, "singleStation", station);
  await field(page, "singleAt").fill(local(minutes));
  await page.click("[data-add-single]");
  await page.getByText("Séance placée.", { exact: true }).waitFor();
};
const openToday = async (page, station) => {
  await page.click("[data-tab='day']");
  await page.locator(`[data-station='${station}'] button`).click();
  await card(page).waitFor();
};
const dialog = async (page, reason) => {
  await page.fill("dialog input", reason);
  await page.locator("dialog button.danger").click();
};

const browser = await chromium.launch();
let step = "";
try {
  // Minuit approche : une séance placée « maintenant » changerait de jour pendant l'essai.
  if (local(6).slice(0, 10) !== today) await sleep(7 * 60_000);

  step = "patient";
  await api("dev-cashier", "/api/billing/cash-sessions/open", { method: "POST" });
  const { data: patient } = await api("dev-reception", "/api/patients", {
    method: "POST",
    body: {
      givenName: "Fictif",
      familyName: NAME,
      sex: "male",
      birthDate: "1970-01-01",
      phone: `77 ${suffix.slice(0, 2)} ${suffix.slice(2, 4)} ${suffix.slice(4, 6)}`,
      confirmNotDuplicate: true,
    },
    expect: 201,
  });
  await api("dev-reception", "/api/admissions", {
    method: "POST",
    body: {
      patientId: patient.id,
      departmentCode: "CONS",
      payerCode: "DIRECT",
      actCode: "CONS-GEN",
    },
    expect: 201,
  });
  await payPending(patient.id);

  step = "postes";
  const nurse = await login(browser, "dev-nurse");
  await nav(nurse, "Dialyse et chimiothérapie");
  await nurse.click("[data-tab='stations']");
  await addStation(nurse, ONE);
  await addStation(nurse, TWO);
  await addStation(nurse, CHAIR, "chemotherapy");
  await nurse.click("[data-station-new]");
  await nurse.locator("[data-station-card='new']").waitFor();
  await field(nurse, "name").fill(ONE.toUpperCase());
  await nurse.click("[data-save-station]");
  await nurse.getByText("Un autre poste porte déjà ce nom.").waitFor();
  await nurse.locator(`[data-station-row='${ONE}'] button`).click();
  await nurse.locator(`[data-station-card='${ONE}']`).waitFor();
  await shot(nurse, "seances-postes");
  await clean(nurse, "postes");
  assert.equal(
    await nurse.locator("[data-new-programme]").count(),
    0,
    "l'infirmier ne prescrit pas",
  );
  console.log("OK postes : trois ajoutés, nom en double refusé");

  step = "programme";
  const doctor = await login(browser, "dev-doctor");
  await nav(doctor, "Dialyse et chimiothérapie");
  await doctor.click("[data-new-programme]");
  const form = doctor.locator("[data-programme-form]");
  await form.locator("input[value='chemotherapy']").check({ force: true });
  await form.getByText(/aucune dose/).waitFor();
  assert.equal(await field(doctor, "targetWeight").count(), 0);
  await form.locator("input[value='dialysis']").check({ force: true });
  await form.locator("input").and(form.getByLabel("Patient")).fill(NAME);
  await form.locator("button", { hasText: NAME }).first().click();
  await doctor.locator("[data-picked-patient]").waitFor();
  assert.equal(await doctor.locator("[data-save-programme]").isDisabled(), true);
  const dialysis = field(doctor, "actCode").locator("option", { hasText: "NEPH-DIAL" });
  await dialysis.waitFor({ state: "attached" });
  await field(doctor, "actCode").selectOption("NEPH-DIAL");
  await field(doctor, "indication").fill("Cas fictif pour l'essai");
  for (const d of [1, 4]) await doctor.locator(`[data-weekdays] input[value='${d}']`).check();
  await field(doctor, "startTime").fill("05:10");
  await field(doctor, "duration").fill("180");
  await pickStation(doctor, "stationId", ONE);
  await field(doctor, "targetWeight").fill("62,5");
  await field(doctor, "instructions").fill("Consigne fictive");
  await shot(doctor, "seances-prescription");
  await clean(doctor, "prescription");
  await doctor.click("[data-save-programme]");
  const programme = doctor.locator("[data-programme-card]");
  await programme.waitFor();
  const number = await programme.getAttribute("data-programme-card");
  await programme.getByText("62,5 kg").waitFor();
  console.log("OK programme : prescrit par le médecin, notice sans dose pour la chimiothérapie");

  step = "placement";
  await nurse.click("[data-tab='programmes']");
  await nurse.locator(`[data-programme='${number}'] button`).click();
  await nurse.locator(`[data-programme-card='${number}']`).waitFor();
  assert.equal(await nurse.locator("[data-edit-programme]").count(), 0);
  await nurse.click("[data-plan]");
  await nurse.getByText(/séance\(s\) placée\(s\)/).waitFor();
  await nurse.click("[data-plan]");
  await nurse.locator("[data-skipped]", { hasText: "déjà placée" }).waitFor();
  await shot(nurse, "seances-programme");
  await clean(nurse, "programme");
  await newSession(nurse, ONE, -1);

  step = "sans paiement";
  await openToday(nurse, ONE);
  assert.equal(await nurse.locator("[data-start]").isDisabled(), true);
  await nurse.getByText(/Aucune séance payée ne reste/).waitFor();
  await nurse.click("[data-open-programme]");
  await field(nurse, "quantity").fill("2");
  await nurse.click("[data-request]");
  await nurse.getByText(/envoyée à la caisse/).waitFor();
  for (let i = 0; i < 40; i += 1) {
    await payPending(patient.id);
    const { data } = await api("dev-nurse", "/api/sessions/programmes?status=active");
    if (data.programmes.find((p) => p.number === number).unitsLeft === 2) break;
    await sleep(250);
  }
  console.log("OK caisse : séance refusée sans paiement, deux séances demandées et payées");

  step = "séance";
  await openToday(nurse, ONE);
  await nurse.locator("[data-left='2']").waitFor();
  await field(nurse, "weightBefore").fill("5000");
  assert.equal(await nurse.locator("[data-start]").isDisabled(), true);
  await field(nurse, "weightBefore").fill("64,2");
  await shot(nurse, "seances-installer");
  await clean(nurse, "installation");
  await nurse.click("[data-start]");
  await card(nurse, "in_progress").waitFor();
  await nurse.locator("[data-left='1']").waitFor();
  await nurse.fill("[data-measure='systolic']", "130");
  assert.equal(await nurse.locator("[data-add-measure]").isDisabled(), true, "deux chiffres");
  await nurse.fill("[data-measure='diastolic']", "80");
  await nurse.fill("[data-measure='pulse']", "76");
  await nurse.fill("[data-measure='note']", "Se sent bien");
  await nurse.click("[data-add-measure]");
  await nurse.locator("[data-measures]", { hasText: "130/80" }).waitFor();
  await shot(nurse, "seances-en-cours");
  await clean(nurse, "séance en cours");

  step = "changement de poste";
  await nurse.click("[data-move]");
  assert.equal(await field(nurse, "moveAt").count(), 0, "l'heure d'une séance en cours reste");
  await pickStation(nurse, "station", TWO);
  await field(nurse, "moveReason").fill("Alarme de la machine");
  await nurse.click("[data-save-move]");
  await nurse.locator(`[data-station='${TWO}'] [data-status='in_progress']`).waitFor();

  step = "fin";
  assert.equal(await nurse.locator("[data-finish]").isDisabled(), true, "compte rendu obligatoire");
  await field(nurse, "weightAfter").fill("62,4");
  await field(nurse, "report").fill("Séance fictive\nBien supportée");
  await nurse.click("[data-finish]");
  await card(nurse, "done").waitFor();
  await nurse.locator("[data-report]", { hasText: "Bien supportée" }).waitFor();
  await nurse.fill("[data-note]", "Remarque après la fin");
  await nurse.click("[data-add-note]");
  await nurse.locator("[data-log] summary").click();
  await nurse.locator("[data-event='note']", { hasText: "Remarque après" }).waitFor();
  await shot(nurse, "seances-terminee");
  await clean(nurse, "séance terminée");
  console.log("OK séance : installée, surveillée, changée de poste, terminée avec compte rendu");

  step = "absence";
  await nurse.click("[data-open-programme]");
  await newSession(nurse, ONE, -1);
  await openToday(nurse, ONE);
  await nurse.click("[data-absent]");
  await dialog(nurse, "Pas venu, pas joint");
  await card(nurse, "absent").waitFor();
  await nurse.click("[data-reinstate]");
  await card(nurse, "planned").waitFor();
  await nurse.click("[data-start]");
  await card(nurse, "in_progress").waitFor();
  await nurse.click("[data-undo-start]");
  await dialog(nurse, "Mauvais patient installé");
  await card(nurse, "planned").waitFor();
  await nurse.locator("[data-left='1']").waitFor();

  step = "panne";
  await nurse.click("[data-tab='stations']");
  await nurse.locator(`[data-station-row='${ONE}'] button`).click();
  await nurse.selectOption("[data-new-state]", "out_of_service");
  await nurse.fill("[data-state-reason]", "Panne fictive");
  await nurse.click("[data-state-save]");
  await nurse.getByText(/séance\(s\) à déplacer/).waitFor();
  await openToday(nurse, ONE);
  await nurse.getByText(/n'est pas en service : déplacez/).waitFor();
  await shot(nurse, "seances-panne");
  await clean(nurse, "poste en panne");
  await nurse.click("[data-move]");
  await pickStation(nurse, "station", TWO);
  await field(nurse, "moveReason").fill("Poste en panne");
  await nurse.click("[data-save-move]");
  await nurse.getByText("Séance déplacée.").waitFor();
  await nurse.click("[data-cancel]");
  await dialog(nurse, "Fin de l'essai");
  await card(nurse, "cancelled").waitFor();
  console.log("OK absence reprise, début annulé, séance déplacée d'un poste en panne puis annulée");

  step = "registre";
  await nurse.click("[data-tab='register']");
  await nurse.locator("[data-register] [data-session]").first().waitFor();
  await clean(nurse, "registre");
  await shot(nurse, "seances-registre");
  const [file] = await Promise.all([nurse.waitForEvent("download"), nurse.click("[data-export]")]);
  assert.match(file.suggestedFilename(), /^seances-.*\.csv$/);

  step = "dossier du médecin";
  await nav(doctor, "Consultations");
  await doctor.locator("button", { hasText: NAME }).first().click();
  const past = doctor.locator("[data-patient-sessions]");
  await past.waitFor();
  await past.locator("summary").click();
  // Les séances à venir ne cachent pas les séances faites.
  await past.getByText("Bien supportée").waitFor();
  assert.equal(await past.getByText("Prévue", { exact: true }).count(), 0);
  await shot(doctor, "seances-dossier");
  await clean(doctor, "dossier du médecin");
  await nav(doctor, "Dialyse et chimiothérapie");
  await doctor.click("[data-tab='programmes']");
  await doctor.locator(`[data-programme='${number}'] button`).click();
  await doctor.click("[data-edit-programme]");
  await field(doctor, "duration").fill("240");
  assert.equal(await doctor.locator("[data-save-programme]").isDisabled(), true);
  await field(doctor, "reason").fill("Séance trop courte");
  await clean(doctor, "programme modifié");
  await doctor.click("[data-save-programme]");
  await programme.getByText("240 min").waitFor();
  await doctor.click("[data-end-programme]");
  await dialog(doctor, "Fin de l'essai");
  await doctor.locator("[data-programme-card][data-status='ended']").waitFor();
  await shot(doctor, "seances-programme-termine");
  await clean(doctor, "programme terminé");
  console.log("OK registre exporté ; programme modifié puis terminé avec un motif");

  step = "direction";
  const boss = await login(browser, "dev-direction");
  await boss.waitForSelector("[data-session-summary] [data-count='done']");
  assert.equal((await boss.textContent("[data-session-summary]")).includes(suffix), false);
  await boss.locator("[data-session-summary]").scrollIntoViewIfNeeded();
  await shot(boss, "seances-direction");
  await clean(boss, "direction");

  step = "arabe et téléphone";
  const ar = await login(browser, "dev-nurse", "ar", { width: 360, height: 780 });
  await nav(ar, "غسيل الكلى");
  for (const tab of ["day", "programmes", "stations", "register"]) {
    await ar.click(`[data-tab='${tab}']`);
    await ar.waitForLoadState("networkidle").catch(() => {});
    await clean(ar, `${tab} en arabe`);
    await shot(ar, `seances-ar-${tab}`);
  }
  await ar.locator("[data-register] [data-session] button").first().click();
  await card(ar).waitFor();
  await clean(ar, "séance en arabe");
  await shot(ar, "seances-ar-seance");
  const arDoctor = await login(browser, "dev-doctor", "ar", { width: 360, height: 780 });
  await nav(arDoctor, "غسيل الكلى");
  await arDoctor.click("[data-new-programme]");
  await arDoctor.locator("[data-programme-form]").waitFor();
  await clean(arDoctor, "prescription en arabe");
  await shot(arDoctor, "seances-ar-prescription");
  console.log("OK direction sans nom ; arabe, 360 px : aucun débordement, aucun défaut");

  // Les postes de l'essai ne restent pas sur le tableau.
  const { data: board } = await api("dev-nurse", `/api/sessions/board?date=${today}`);
  for (const s of board.stations.filter((x) => [ONE, TWO, CHAIR].includes(x.name)))
    await api("dev-nurse", `/api/sessions/stations/${s.id}/status`, {
      method: "POST",
      body: { status: "retired", reason: "Fin de l'essai" },
      expect: 200,
    });
} catch (e) {
  console.error(`ÉCHEC à l'étape « ${step} »`);
  let n = 0;
  for (const c of browser.contexts())
    for (const p of c.pages()) await shot(p, `seances-echec-${(n += 1)}`);
  throw e;
} finally {
  await browser.close();
}
