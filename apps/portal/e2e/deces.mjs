/* global window, innerWidth */
// Décès et morgue (P5-01) : décès déclaré dans un séjour, lit rendu, patient signalé à l'accueil, corps reçu, remise bloquée puis
// autorisée, personne inconnue arrivée décédée, erreur annulée par l'administration, direction ; arabe et téléphone. Personnes fictives.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  ACTS_CSV,
  api,
  chromium,
  confirmed,
  importCatalogs,
  login,
  payPending,
  settled,
  shot,
  sleep,
} from "./lib.mjs";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const suffix = String(Date.now()).slice(-6);
const NAME = `Fictif${suffix}`;
const PLACE = `P${suffix}`;
const clean = async (page, what, scope = "main") => {
  await settled(page);
  if (!(await page.evaluate(() => Boolean(window.axe)))) await page.addScriptTag({ path: axePath });
  const bad = await page.evaluate(async (s) => {
    const r = await window.axe.run(s, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa"] });
    return r.violations.map((v) => `${v.id} : ${v.nodes[0]?.html.slice(0, 160)}`);
  }, scope);
  assert.deepEqual(bad, [], `accessibilité ${what}`);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(wide <= 0, `${what} déborde de ${wide} px`);
};
const nav = (page, id) =>
  page.locator("nav[aria-label='principal'] button", { hasText: id }).first().click();
const now = () => new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 16);
/** Ouvre une action de la fiche et rend son formulaire. */
const action = async (card, id) => {
  const box = card.locator(`[data-action='${id}']`);
  if ((await box.getAttribute("open")) === null) await box.locator("summary").first().click();
  return box;
};
/** Numéro rendu par la prochaine déclaration. */
const declared = async (page) => {
  const res = await page.waitForResponse(
    (r) => r.url().endsWith("/api/deaths") && r.request().method() === "POST",
  );
  assert.equal(res.status(), 201, await res.text());
  return (await res.json()).number;
};
const pick = (page, number) => page.locator(`[data-death='${number}'] button`).click();

const browser = await chromium.launch();
let step = "";
let unknownNumber = null;
try {
  step = "préparation";
  await importCatalogs();
  await api("dev-admin", "/api/catalog/acts/import", {
    method: "POST",
    csv: `${ACTS_CSV}HOSP-1J,Hospitalisation par jour,إيواء ليوم واحد,10000,HOSP,hospitalisation,Responsable test,2026-11-01\n`,
    expect: 200,
  });
  await api("dev-cashier", "/api/billing/cash-sessions/open", { method: "POST" });
  const { data: patient } = await api("dev-reception", "/api/patients", {
    method: "POST",
    body: {
      givenName: "Deces",
      familyName: NAME,
      sex: "male",
      birthDate: "1950-01-01",
      phone: `77 ${suffix.slice(0, 2)} ${suffix.slice(2, 4)} ${suffix.slice(4, 6)}`,
      confirmNotDuplicate: true,
    },
    expect: 201,
  });
  const { data: adm } = await api("dev-reception", "/api/admissions", {
    method: "POST",
    body: {
      patientId: patient.id,
      departmentCode: "CONS",
      payerCode: "DIRECT",
      actCode: "CONS-GEN",
    },
    expect: 201,
  });
  const { data: stay } = await api("dev-doctor", "/api/stays", {
    method: "POST",
    body: {
      patientId: patient.id,
      encounterId: adm.encounter.id,
      items: [{ actCode: "HOSP-1J", quantity: 1 }],
    },
    expect: 201,
  });
  const { data: beds } = await api("dev-nurse", "/api/beds", { expect: 200 });
  const free = beds.beds.find((b) => !b.stay);
  assert.ok(free, "aucun lit libre");
  for (let i = 0; ; i += 1) {
    await payPending(patient.id);
    const { status } = await api("dev-nurse", `/api/stays/${stay.id}/admit`, {
      method: "POST",
      body: { bedCode: free.code },
    });
    if (status === 200) break;
    assert.ok(i < 40, `entrée au lit refusée : ${status}`);
    await sleep(500);
  }
  step = "place de la morgue";
  const morgue = await login(browser, "dev-mortuary");
  await morgue.waitForSelector("[data-tab='present']");
  await morgue.click("[data-tab='settings']");
  const places = morgue.locator("[data-settings='places']");
  const add = await action(places, "add-places");
  assert.equal(await add.locator("button.primary").isDisabled(), true);
  await add.locator("[data-field='code']").fill(PLACE);
  await add.locator("[data-field='labelFr']").fill(`Place ${suffix}`);
  await add.locator("[data-field='labelAr']").fill(`مكان ${suffix}`);
  await add.locator("button.primary").click();
  await places.locator(`[data-setting='${PLACE}']`).waitFor();
  assert.equal(await morgue.locator("[data-action='add-checks']").count(), 0, "réservé");
  assert.equal(await morgue.locator("[data-action='certificate']").count(), 0, "réservé");
  await shot(morgue, "deces-reglages");
  await clean(morgue, "réglages");
  console.log("OK place ajoutée ; vérifications et texte imprimé réservés à l'administration");

  step = "déclaration dans le séjour";
  const doctor = await login(browser, "dev-doctor");
  await nav(doctor, "Hospitalisation");
  await doctor.locator(".list button", { hasText: NAME }).first().click();
  await doctor.click("[data-declare-open]");
  const form = doctor.locator("[data-declare-death]");
  const send = form.locator("[data-declare-send]");
  assert.equal(await send.isDisabled(), true);
  await form.locator("[data-field='diedAt']").fill(now());
  await form.locator("[data-field='medicoLegal']").selectOption("true");
  await form.locator(".search input").fill("E11");
  await form.locator("[data-diagnosis='E11']").click();
  await form.getByText("Vérifiez l'identité, puis cochez la case.").waitFor();
  assert.equal(await send.isDisabled(), true, "identité pas encore cochée");
  await form.locator("[data-identity-checked]").check();
  await shot(doctor, "deces-declarer");
  await clean(doctor, "déclaration", "dialog[open]");
  const answer = declared(doctor);
  await confirmed(doctor, () => send.click(), /Déclarer ce décès/);
  const number = await answer;
  await doctor.getByText(`Décès ${number} enregistré`).first().waitFor();
  await doctor.locator(".patient-band [data-deceased]").waitFor();
  const { data: after } = await api("dev-nurse", "/api/beds", { expect: 200 });
  assert.equal(Boolean(after.beds.find((b) => b.code === free.code).stay), false, "lit rendu");
  console.log("OK décès déclaré après double vérification, lit libéré");

  step = "accueil";
  const desk = await login(browser, "dev-reception");
  await desk.locator(".list-pane .search input").fill(NAME);
  const row = desk.locator(".list-pane .list button", { hasText: NAME });
  await row.locator("[data-deceased]").waitFor();
  await row.click();
  await desk.getByText("Patient décédé : aucun nouvel acte n'est possible.").waitFor();
  await shot(desk, "deces-accueil");
  await clean(desk, "accueil");
  console.log("OK patient signalé décédé à l'accueil, admission impossible et expliquée");

  step = "morgue";
  await morgue.click("[data-tab='present']");
  await pick(morgue, number);
  const card = morgue.locator(`[data-death-card='${number}']`);
  await card.waitFor();
  const seen = await card.textContent();
  assert.equal(/E11|Diabète/.test(seen), false, "la cause ne se lit pas à la morgue");
  assert.equal(await card.locator("[data-causes]").count(), 0);
  const receive = await action(card, "receive");
  await receive.locator("[data-field='location']").selectOption(PLACE);
  await receive.locator("[data-field='belongings']").fill("Montre fictive");
  await receive.locator("button.primary").click();
  await morgue.locator(`[data-death-card='${number}'][data-state='received']`).waitFor();
  await card.locator("[data-blocker='authorization_required']").waitFor();
  const release = await action(card, "release");
  await release.locator("[data-field='releasedTo']").fill("Proche fictif");
  await release.locator("[data-field='document']").fill("Document d'essai");
  assert.equal(await release.locator("button.primary").isDisabled(), true, "autorisation attendue");
  await shot(morgue, "deces-bloque");
  await clean(morgue, "fiche");
  const authorize = await action(card, "authorize");
  await authorize.locator("[data-field='reference']").fill("ESSAI-1");
  await authorize.locator("[data-field='authority']").fill("Autorité fictive");
  await authorize.locator("[data-field='authorizedOn']").fill(now().slice(0, 10));
  await authorize.locator("button.primary").click();
  await card.locator("[data-blocker]").waitFor({ state: "detached" });
  const again = await action(card, "release");
  await again.locator("[data-field='releasedTo']").fill("Proche fictif");
  await again.locator("[data-field='link']").fill("Frère");
  await again.locator("[data-field='document']").fill("Document d'essai");
  await confirmed(
    morgue,
    () => again.locator("button.primary").click(),
    /Remettre le corps de .* à Proche fictif/,
  );
  await morgue.locator(`[data-death-card='${number}'][data-state='released']`).waitFor();
  assert.equal(await card.locator("[data-action='release']").count(), 0, "une seule remise");
  const [paper] = await Promise.all([
    morgue.context().waitForEvent("page"),
    card.locator("[data-print-death]").click(),
  ]);
  await paper.getByText("Document interne, à valider par le CHU").first().waitFor();
  assert.equal(/E11|Diabète/.test(await paper.textContent("body")), false);
  await paper.close();
  console.log("OK corps reçu, remise bloquée puis autorisée, imprimé sans cause marqué à valider");

  step = "personne inconnue arrivée décédée";
  await nav(doctor, "Décès et morgue");
  await doctor.click("[data-tab='declare']");
  await shot(doctor, "deces-arrivee");
  await clean(doctor, "déclarer sans séjour");
  await doctor.click("[data-declare-unknown]");
  await doctor.locator("[data-unknown-fields] select").first().selectOption("male");
  await doctor.click("[data-unknown-next]");
  await form.locator("[data-field='diedAt']").fill(now());
  await form.locator("[data-time-unknown]").check();
  await form.locator("[data-identity-checked]").check();
  assert.equal(await form.locator("[data-field='place']").inputValue(), "arrival");
  const second = declared(doctor);
  await send.click();
  await doctor.locator("dialog[data-confirm] [data-confirm-yes]").click();
  unknownNumber = await second;
  await pick(doctor, unknownNumber);
  const mine = doctor.locator(`[data-death-card='${unknownNumber}']`);
  await mine.locator("[data-blocker='medico_legal_unknown']").waitFor();
  await mine.locator("[data-causes]").waitFor();
  const correct = await action(mine, "correct");
  await correct.locator("[data-field='medicoLegal']").selectOption("false");
  assert.equal(await correct.locator("button.primary").isDisabled(), true, "motif attendu");
  await correct.locator("[data-field='reason']").fill("Examen fait, essai");
  await correct.locator("button.primary").click();
  await mine.locator("[data-blocker]").waitFor({ state: "detached" });
  await mine.locator("[data-events]", { hasText: "Examen fait, essai" }).waitFor();
  await shot(doctor, "deces-medecin");
  await clean(doctor, "fiche du médecin");
  console.log("OK personne inconnue arrivée décédée, déclaration corrigée avec un motif");

  step = "maternité : mère décédée et enfant mort-né";
  const { data: mother } = await api("dev-reception", "/api/patients", {
    method: "POST",
    body: {
      givenName: "Mere",
      familyName: NAME,
      sex: "female",
      birthDate: "1995-01-01",
      phone: `77 ${suffix.slice(2, 4)} ${suffix.slice(0, 2)} ${suffix.slice(4, 6)}`,
      confirmNotDuplicate: true,
    },
    expect: 201,
  });
  const { data: pregnancy } = await api("dev-nurse", `/api/patients/${mother.id}/pregnancies`, {
    method: "POST",
    body: { gravidity: 1, parity: 0 },
    expect: 201,
  });
  await api("dev-nurse", `/api/pregnancies/${pregnancy.id}/delivery`, {
    method: "POST",
    body: {
      deliveredAt: `${now()}:00+03:00`,
      mode: "vaginal",
      motherOutcome: "deceased",
      practitioner: "Sage-femme fictive",
      newborns: [{ vitalStatus: "stillborn", sex: "female" }],
    },
    expect: 201,
  });
  await nav(doctor, "Maternité");
  await doctor.locator("[data-patient-search] input").first().fill(mother.identifier);
  await doctor.locator("[data-patient-search] button.row").first().click();
  await doctor.locator("[data-pregnancy='delivered']").waitFor();
  await doctor.locator("main .subtabs button").getByText("Accouchement", { exact: true }).click();
  const born = doctor.locator("[data-born='stillborn']");
  await born.locator("[data-declare-open]").click();
  await form.getByText(`Enfant mort-né de Mere ${NAME}`).waitFor();
  assert.equal(await form.locator("[data-field='diedAt']").count(), 0, "heure de la naissance");
  await form.locator("[data-field='medicoLegal']").selectOption("false");
  await form.locator("[data-identity-checked]").check();
  await shot(doctor, "deces-mort-ne");
  await clean(doctor, "enfant mort-né", "dialog[open]");
  const third = declared(doctor);
  await confirmed(doctor, () => send.click(), /inscrire cet enfant au registre/);
  await born.getByText(`Décès ${await third} enregistré`).waitFor();
  assert.equal(
    await doctor.locator("[data-pregnancy] .patient-band [data-deceased]").count(),
    0,
    "mère inchangée",
  );
  const delivery = doctor.locator("[data-delivery]");
  await delivery.getByText("ce décès n'est pas encore déclaré").waitFor();
  await shot(doctor, "deces-maternite");
  await clean(doctor, "accouchement");
  await delivery.locator("[data-declare-open]").click();
  await form.getByText(`Mere ${NAME} (${mother.identifier})`).waitFor();
  await form.locator("[data-field='diedAt']").fill(now());
  await form.locator("[data-field='medicoLegal']").selectOption("false");
  await form.locator("[data-identity-checked]").check();
  const fourth = declared(doctor);
  await confirmed(doctor, () => send.click(), /Déclarer ce décès/);
  await fourth;
  await doctor.locator("[data-pregnancy] .patient-band [data-deceased]").waitFor();
  await delivery.locator("[data-declare-open]").waitFor({ state: "detached" });
  await clean(doctor, "dossier de la mère");
  const { data: kept } = await api("dev-mortuary", "/api/deaths?open=true", { expect: 200 });
  const pair = kept.deaths.filter((d) => d.person.identifier === mother.identifier);
  assert.deepEqual(pair.map((d) => d.kind).sort(), ["death", "stillbirth"]);
  console.log("OK mère et enfant mort-né déclarés depuis la maternité, chacun à son nom");

  step = "annulation par l'administration";
  const admin = await login(browser, "dev-admin");
  await nav(admin, "Décès et morgue");
  await pick(admin, unknownNumber);
  const wrong = admin.locator(`[data-death-card='${unknownNumber}']`);
  await wrong.waitFor();
  assert.equal(await wrong.locator("[data-causes]").count(), 0);
  const cancel = await action(wrong, "void");
  await cancel.locator("[data-field='reason']").fill("Déclaration d'essai");
  await confirmed(
    admin,
    () => cancel.locator("button.primary").click(),
    /annuler cette déclaration/,
  );
  await admin.locator(`[data-death-card='${unknownNumber}'][data-state='voided']`).waitFor();
  await admin.click("[data-tab='register']");
  await admin.locator(`[data-death='${unknownNumber}'] [data-state='voided']`).waitFor();
  await clean(admin, "registre");
  await shot(admin, "deces-registre");
  await admin.click("[data-tab='settings']");
  await admin.locator("[data-action='certificate']").waitFor();
  await clean(admin, "réglages de l'administration");
  unknownNumber = null;
  console.log("OK déclaration annulée avec son motif, gardée au registre");

  step = "direction";
  const boss = await login(browser, "dev-direction");
  await boss.waitForSelector("[data-death-summary] [data-count='deaths']");
  const text = await boss.textContent("[data-death-summary]");
  assert.equal(text.includes(suffix) || text.includes(number), false, "aucun nom ni numéro");
  await boss.locator("[data-death-summary]").scrollIntoViewIfNeeded();
  await shot(boss, "deces-direction");
  await clean(boss, "direction");

  step = "arabe et téléphone";
  const phone = { width: 360, height: 780 };
  const ar = await login(browser, "dev-mortuary", "ar", phone);
  for (const tab of ["present", "register", "counts", "settings"]) {
    await ar.click(`[data-tab='${tab}']`);
    await ar.waitForLoadState("networkidle").catch(() => {});
    await clean(ar, `${tab} en arabe`);
    await shot(ar, `deces-ar-${tab}`);
  }
  await ar.click("[data-tab='register']");
  await pick(ar, number);
  await ar.locator(`[data-death-card='${number}']`).waitFor();
  await clean(ar, "fiche en arabe");
  await shot(ar, "deces-ar-fiche");
  const arDoctor = await login(browser, "dev-doctor", "ar", phone);
  await nav(arDoctor, "الوفيات والمشرحة");
  await arDoctor.click("[data-tab='declare']");
  await arDoctor.click("[data-declare-unknown]");
  await arDoctor.click("[data-unknown-next]");
  await arDoctor.locator("[data-declare-death]").waitFor();
  await clean(arDoctor, "déclarer en arabe");
  await shot(arDoctor, "deces-ar-declarer");
  console.log("OK direction sans nom ; arabe, 360 px : aucun débordement, aucun défaut");
} catch (e) {
  console.error(`ÉCHEC à l'étape « ${step} »`);
  throw e;
} finally {
  // Remise en état : la déclaration d'essai est annulée si elle ne l'est pas déjà, la place est retirée du service.
  if (unknownNumber) {
    const { data } = await api("dev-admin", "/api/deaths?open=true");
    const left = data?.deaths?.find((d) => d.number === unknownNumber);
    if (left)
      await api("dev-admin", `/api/deaths/${left.id}/void`, {
        method: "POST",
        body: { reason: "Déclaration d'essai" },
      });
  }
  const { data: set } = await api("dev-admin", "/api/mortuary/settings");
  const place = set?.places?.find((p) => p.code === PLACE);
  if (place && !place.occupied)
    await api("dev-admin", `/api/mortuary/places/${PLACE}`, {
      method: "PUT",
      body: { labelFr: place.labelFr, labelAr: place.labelAr, active: false },
      expect: 204,
    });
  await browser.close();
}
console.log("Décès et morgue : tout est passé.");
