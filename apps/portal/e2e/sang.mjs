/* global window, innerWidth */
// Banque du sang (P4-05) : livrée éteinte, réglages et mise en service, poche reçue puis qualifiée, groupe du patient par deux
// personnes, demande, épreuve, délivrance, double vérification au lit, réaction, traçabilité et rappel d'un don ; arabe et téléphone.
// Personnes, numéros et TOUTES les valeurs médicales sont fictifs. À la fin, le module est de nouveau éteint et ses réglages vidés.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { api, cardPayload, chromium, confirmed, login, settled, shot } from "./lib.mjs";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const suffix = String(Date.now()).slice(-6);
const day = (n) => new Date(Date.now() + 3 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const today = day(0);
const VALID = { validatedBy: "Responsable fictif", validatedOn: today };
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
  const raw = await page.evaluate(
    () => document.querySelector("main").innerText.match(/\b(blood|bset)\.[a-z_.]+/gi) ?? [],
  );
  assert.deepEqual(raw, [], `texte manquant ${what}`);
};
const open = async (page, icon) => {
  await page.locator(`nav[aria-label='principal'] button:has(.icon-${icon})`).first().click();
};
const field = (root, key) => root.locator(`[data-field='${key}']`);
const PRODUCT = { labelFr: "Concentré de globules rouges", labelAr: "كريات حمراء مركزة" };
const TEST = { labelFr: "Examen fictif (essai)", labelAr: "فحص وهمي (تجربة)" };

/** Rend l'état livré : module éteint, aucune valeur médicale active. */
async function restore() {
  const { data } = await api("dev-admin", "/api/blood/settings");
  if (data.enabled)
    await api("dev-admin", "/api/blood/service", {
      method: "POST",
      body: { enabled: false, reason: "Fin de l'essai" },
      expect: 200,
    });
  await api("dev-admin", "/api/blood/settings", {
    method: "PUT",
    body: {
      crossmatchValidHours: null,
      startWithinMinutes: null,
      returnWithinMinutes: null,
      emergencyUnknownGroup: null,
      ...VALID,
    },
    expect: 200,
  });
  await api("dev-admin", "/api/blood/products/CGR", {
    method: "PUT",
    body: { ...PRODUCT, component: "red_cells", shelfLifeDays: null },
    expect: 200,
  });
  for (const x of data.screening)
    if (x.active)
      await api("dev-admin", `/api/blood/screening/${x.code}`, {
        method: "PUT",
        body: { labelFr: x.labelFr, labelAr: x.labelAr, active: false, ...VALID },
        expect: 200,
      });
}

const person = async (familyName) => {
  const { data } = await api("dev-reception", "/api/patients", {
    method: "POST",
    body: {
      givenName: "Transfusion",
      familyName: `${familyName}${suffix}`,
      sex: "female",
      birthDate: "1985-01-01",
      phone: `77 ${suffix.slice(0, 2)} ${suffix.slice(2, 4)} ${suffix.slice(4, 6)}`,
      confirmNotDuplicate: true,
    },
    expect: 201,
  });
  return { ...data, name: `${familyName}${suffix}`, card: await cardPayload(data.id) };
};

const browser = await chromium.launch();
let step = "";
try {
  await restore();
  const patient = await person("Sang");
  const other = await person("Voisin");
  const unit = `P-${suffix}`;
  const donation = `D-${suffix}`;

  step = "module éteint";
  const lab = await login(browser, "dev-lab");
  await open(lab, "blood");
  await lab.locator("[data-blood-off]").waitFor();
  await lab.click("[data-tab='units']");
  await lab.locator("[data-receive] summary").click();
  assert.equal(await lab.locator("[data-receive] button.primary").isDisabled(), true);
  await shot(lab, "sang-eteint");
  await clean(lab, "module éteint");
  console.log("OK livrée éteinte : l'écran le dit et rien ne se saisit");

  step = "réglages et mise en service";
  const admin = await login(browser, "dev-admin");
  await open(admin, "catalog");
  await admin.click("[data-tab='blood']");
  const settings = admin.locator("[data-blood-settings]");
  const start = settings.locator("[data-service-start]");
  await start.waitFor();
  assert.equal(await start.isDisabled(), true, "rien n'est réglé");
  await clean(admin, "réglages");
  const validate = async (form) => {
    await field(form, "validatedBy").fill(VALID.validatedBy);
    await field(form, "validatedOn").fill(today);
    const saved = admin.waitForResponse(
      (r) => r.request().method() === "PUT" && r.url().includes("/api/blood/"),
    );
    await form.locator("button.primary").click();
    assert.equal((await saved).status(), 200);
  };
  const rules = settings.locator("[data-settings-form='rules']");
  await field(rules, "crossmatchValidHours").fill("5");
  await field(rules, "startWithinMinutes").fill("17");
  await field(rules, "returnWithinMinutes").fill("11");
  await validate(rules);
  await settings.locator("[data-product='CGR'] summary").click();
  const product = settings.locator("[data-settings-form='CGR']");
  await field(product, "shelfLifeDays").fill("23");
  await validate(product);
  const known = settings.locator("[data-screening='EXAM-ESSAI']");
  const mine = (await known.count()) ? known : settings.locator("[data-screening='new']");
  await mine.locator("summary").click();
  if (await field(mine, "code").count()) {
    await field(mine, "code").fill("EXAM-ESSAI");
    await field(mine, "labelFr").fill(TEST.labelFr);
    await field(mine, "labelAr").fill(TEST.labelAr);
  } else await field(mine, "active").selectOption("true");
  await validate(mine);
  const service = settings.locator("[data-service='off']");
  await field(service, "validatedBy").fill(VALID.validatedBy);
  await admin.waitForFunction(
    () => !document.querySelector("[data-service-start]")?.hasAttribute("disabled"),
  );
  await shot(admin, "sang-reglages");
  await start.click();
  await settings.locator("[data-service='on']").waitFor();
  await settings.locator("[data-compatibility='plasma'] summary").click();
  await clean(admin, "réglages remplis");
  console.log("OK mise en service refusée puis permise, au nom d'une personne");

  step = "poche reçue, examen, sortie de quarantaine";
  await lab.reload();
  await open(lab, "blood");
  await lab.click("[data-tab='units']");
  await lab.locator("[data-receive] summary").click();
  const receive = lab.locator("[data-receive]");
  await field(receive, "number").fill(unit);
  await field(receive, "donationNumber").fill(donation);
  await field(receive, "productCode").selectOption("CGR");
  await field(receive, "bloodGroup").selectOption("O-");
  await field(receive, "collectedOn").fill(today);
  await field(receive, "expiresOn").fill(day(9));
  await field(receive, "source").fill("Don fictif");
  await receive.locator("button.primary").click();
  const bag = lab.locator(`[data-unit='${unit}']`);
  await bag.waitFor();
  await shot(lab, "sang-quarantaine");
  await clean(lab, "quarantaine");
  await bag
    .locator("[data-todo='EXAM-ESSAI']")
    .getByRole("button", { name: "Conforme", exact: true })
    .click();
  await bag.locator("[data-result='compliant']").waitFor();
  assert.equal(await bag.locator("[data-qualify]").count(), 0, "seul le biologiste qualifie");
  const bio = await login(browser, "dev-biologist");
  await open(bio, "blood");
  await bio.click("[data-tab='units']");
  await bio.locator(`[data-unit='${unit}'] [data-qualify]`).click();
  await bio.locator(`[data-unit='${unit}']`).waitFor({ state: "detached" });
  await bio.click("[data-tab='stock']");
  await bio.locator(`[data-unit='${unit}'] [data-unit-status='available']`).waitFor();
  console.log("OK poche en stock après examen et décision du biologiste");

  step = "groupe du patient, deux personnes";
  const find = async (page) => {
    await page.click("[data-tab='patient']");
    await page.fill("[data-patient-search] input", patient.identifier);
    await page.locator("[data-patient-search] button.row").first().click();
    await page.locator(`[data-patient-blood='${patient.identifier}']`).waitFor();
  };
  const determine = async (page, sample) => {
    const form = page.locator("[data-add-group]");
    await form.locator("summary").click();
    await field(form, "bloodGroup").selectOption("O+");
    await field(form, "sampleRef").fill(sample);
    await form.locator("button.primary").click();
  };
  await find(lab);
  await determine(lab, `T1-${suffix}`);
  await lab.locator("[data-group-status='partial']").waitFor();
  assert.equal(await lab.locator("[data-determination] .blood-group").count(), 0, "à l'aveugle");
  await clean(lab, "dossier transfusionnel");
  await find(bio);
  await determine(bio, `T2-${suffix}`);
  await bio.locator("[data-group-status='confirmed'] [data-group='O+']").waitFor();
  console.log("OK groupe confirmé par deux personnes, la première valeur restée cachée");

  step = "demande du médecin";
  const doctor = await login(browser, "dev-doctor");
  await open(doctor, "blood");
  await find(doctor);
  const ask = doctor.locator("[data-new-blood-request]");
  await ask.locator("summary").click();
  await field(ask, "productCode").selectOption("CGR");
  await field(ask, "quantity").fill("2");
  await field(ask, "urgency").selectOption("vital");
  await field(ask, "vitalReason").waitFor();
  await field(ask, "urgency").selectOption("urgent");
  await field(ask, "departmentCode").selectOption({ index: 1 });
  await field(ask, "indication").fill(`Indication fictive ${suffix}`);
  await shot(doctor, "sang-demande");
  await clean(doctor, "demande");
  await ask.locator("button.primary").click();
  const line = doctor.locator("[data-blood-request]").first();
  await line.waitFor();
  const number = await line.getAttribute("data-blood-request");

  step = "réservation, épreuve, délivrance";
  const pick = async (page) => {
    await page.click("[data-tab='requests']");
    await page.locator(`[data-request='${number}']`).click();
    await page.locator(`[data-request-card='${number}']`).waitFor();
  };
  await pick(lab);
  const card = lab.locator(`[data-request-card='${number}']`);
  await card.locator(`[data-candidate='${unit}'] button`).click();
  const reserved = card.locator(`[data-unit='${unit}']`);
  await reserved.waitFor();
  assert.equal(await reserved.locator("[data-open-issue]").isDisabled(), true, "sans épreuve");
  await reserved.getByText("Aucune épreuve compatible n'est saisie").waitFor();
  await shot(lab, "sang-sans-epreuve");
  await clean(lab, "poche réservée");
  await reserved.locator("[data-open-cross]").click();
  const cross = reserved.locator("[data-cross-form]");
  await field(cross, "result").selectOption("compatible");
  await field(cross, "sampleRef").fill(`T3-${suffix}`);
  await cross.locator("button.primary").click();
  await reserved.locator("[data-crossmatch='compatible']").waitFor();
  await reserved.locator("[data-open-issue]").click();
  await reserved.locator("[data-issue-form] input").fill("Agent fictif");
  await reserved.locator("[data-issue-form] button.primary").click();
  await reserved.locator("[data-unit-status='issued']").waitFor();
  await clean(lab, "poche sortie");
  console.log("OK délivrance refusée sans épreuve, puis permise");

  step = "double vérification au lit";
  const nurse = await login(browser, "dev-nurse");
  await open(nurse, "blood");
  await nurse.locator(`[data-waiting='${unit}']`).waitFor();
  const first = nurse.locator("[data-scan-form]").first();
  const scan = async (form, holder) => {
    // Comme une douchette : chaque lecture finit par Entrée.
    await form.locator("[data-scan-card]").fill(holder.card);
    await form.locator("[data-scan-card]").press("Enter");
    await form.locator("[data-scan-unit]").fill(unit);
    await form.locator("[data-scan-unit]").press("Enter");
  };
  await scan(first, other);
  await nurse.locator("[role=alert]", { hasText: "ARRÊTEZ" }).waitFor();
  await shot(nurse, "sang-mauvais-patient");
  await clean(nurse, "refus au lit");
  await scan(first, patient);
  const pending = nurse.locator(`[data-pending='${unit}']`);
  await pending.waitFor();
  assert.equal(await pending.locator("button.primary").isDisabled(), true, "même personne");
  await pending.getByText("Une autre personne doit le faire").waitFor();
  await shot(nurse, "sang-seconde-personne");
  await clean(nurse, "première vérification");
  await doctor.click("[data-tab='bedside']");
  const second = doctor.locator(`[data-pending='${unit}']`);
  await second.waitFor();
  await scan(second.locator("[data-scan-form]"), patient);
  const running = doctor.locator(`[data-running='${unit}']`);
  await running.waitFor();
  console.log(
    "OK mauvaise carte arrêtée, même personne refusée, deux personnes : la transfusion commence",
  );

  step = "réaction";
  await running.locator("[data-open-reaction]").click();
  const reaction = running.locator("[data-blood-form='reaction']");
  await reaction.locator("input[value='fever']").check();
  await field(reaction, "severity").selectOption("serious");
  await field(reaction, "stopped").selectOption("true");
  await shot(doctor, "sang-reaction");
  await clean(doctor, "réaction");
  await reaction.locator("button.primary").click();
  const told = running.locator("[data-reaction]");
  await told.waitFor();
  const incident = await told.getAttribute("data-reaction");
  assert.match(incident, /^EI-/);
  const { data: incidents } = await api("dev-quality", "/api/quality/incidents");
  assert.ok(JSON.stringify(incidents).includes(incident), "la cellule qualité voit la déclaration");
  await lab.reload();
  await open(lab, "blood");
  await pick(lab);
  await card.locator("[data-blocked]").waitFor();
  assert.equal(await card.locator("[data-candidates]").count(), 0, "plus aucune poche proposée");
  await clean(lab, "demande bloquée");
  console.log("OK réaction : déclaration à la cellule qualité et demande bloquée");

  step = "traçabilité et rappel";
  await lab.click("[data-tab='trace']");
  await lab.fill("[data-trace-input]", donation);
  await lab.locator("[data-trace] button.primary").click();
  const traced = lab.locator(`[data-traced='${unit}']`);
  await traced.waitFor();
  assert.match(
    await traced.locator("[data-trace-patient]").textContent(),
    new RegExp(patient.name),
  );
  await shot(lab, "sang-trace");
  await clean(lab, "traçabilité");
  await lab.click("[data-tab='recalls']");
  const recall = lab.locator("[data-new-recall]");
  await field(recall, "donationNumber").fill(donation);
  await field(recall, "reason").fill("Rappel fictif");
  await recall.locator("button.primary").click();
  const recalled = lab.locator(`[data-recall='${donation}'] [data-recalled-unit='${unit}']`);
  await recalled.waitFor();
  assert.match(await recalled.textContent(), new RegExp(patient.name));
  await clean(lab, "rappels");
  await shot(lab, "sang-rappel");
  await bio.click("[data-tab='recalls']");
  const closing = bio.locator(`[data-recall='${donation}'] [data-close-recall]`);
  await closing.locator("summary").click();
  await field(closing, "outcome").selectOption("destroyed");
  await field(closing, "note").fill("Fin de l'essai");
  await closing.locator("button.primary").click();
  await closing.waitFor({ state: "detached" });
  console.log("OK de la poche au patient, du don au patient, rappel ouvert et clos");

  step = "urgence vitale sans épreuve";
  const bare = `V-${suffix}`;
  const made = await api("dev-lab", "/api/blood/units", {
    method: "POST",
    body: {
      number: bare,
      donationNumber: `DV-${suffix}`,
      source: "Don fictif",
      productCode: "CGR",
      bloodGroup: "O-",
      collectedOn: today,
      expiresOn: day(9),
    },
    expect: 201,
  });
  await api("dev-lab", "/api/blood/donation-tests", {
    method: "POST",
    body: { donationNumber: `DV-${suffix}`, testCode: "EXAM-ESSAI", result: "compliant" },
    expect: 201,
  });
  await api("dev-biologist", `/api/blood/units/${made.data.id}/qualify`, {
    method: "POST",
    expect: 200,
  });
  const { data: vital } = await api("dev-doctor", `/api/blood/patients/${patient.id}/requests`, {
    method: "POST",
    body: {
      productCode: "CGR",
      quantity: 1,
      urgency: "vital",
      vitalReason: "Hémorragie fictive pour l'essai",
      indication: "Indication fictive",
      departmentCode: "HOSP",
    },
    expect: 201,
  });
  await lab.click("[data-tab='requests']");
  await lab.locator(`[data-request='${vital.number}']`).click();
  const urgent = lab.locator(`[data-request-card='${vital.number}']`);
  await urgent.locator(`[data-candidate='${bare}'] button`).click();
  await urgent.locator("[data-open-issue]").click();
  await urgent.locator("[data-issue-form] input").fill("Agent fictif");
  await confirmed(
    lab,
    () => urgent.locator("[data-issue-form] button.primary").click(),
    /SANS épreuve/,
  );
  await urgent.locator("[data-unit-status='issued']").waitFor();
  await clean(lab, "urgence vitale");
  await shot(lab, "sang-vitale");
  const boss = await login(browser, "dev-direction");
  const tile = boss.locator("[data-tile='bloodBare']");
  await tile.waitFor();
  assert.ok(Number((await tile.textContent()).match(/\d+/)?.[0]) >= 1, "compté pour la direction");
  await api("dev-lab", `/api/blood/units/${made.data.id}/discard`, {
    method: "POST",
    body: { reason: "Fin de l'essai" },
    expect: 200,
  });
  console.log("OK urgence vitale : motif, confirmation, chiffre à la direction");

  step = "arabe et téléphone";
  const phone = { width: 360, height: 780 };
  const tour = async (user, tabs) => {
    const page = await login(browser, user, "ar", phone);
    await open(page, "blood");
    for (const tab of tabs) {
      await page.click(`[data-tab='${tab}']`);
      await page.waitForLoadState("networkidle").catch(() => {});
      await clean(page, `${tab} en arabe (${user})`);
      await shot(page, `sang-ar-${user}-${tab}`);
    }
    return page;
  };
  const arLab = await tour("dev-lab", ["requests", "units", "trace", "recalls"]);
  await arLab.click("[data-tab='requests']");
  await arLab.locator(`[data-request='${number}']`).click();
  await arLab.locator(`[data-request-card='${number}']`).waitFor();
  await clean(arLab, "demande en arabe");
  await shot(arLab, "sang-ar-demande");
  const arNurse = await tour("dev-nurse", ["bedside"]);
  await arNurse.click("[data-tab='patient']");
  await arNurse.fill("[data-patient-search] input", patient.identifier);
  await arNurse.locator("[data-patient-search] button.row").first().click();
  await arNurse.locator("[data-patient-blood]").waitFor();
  await clean(arNurse, "dossier en arabe");
  await shot(arNurse, "sang-ar-dossier");
  const arAdmin = await login(browser, "dev-admin", "ar", phone);
  await open(arAdmin, "catalog");
  await arAdmin.click("[data-tab='blood']");
  await arAdmin.locator("[data-blood-settings]").waitFor();
  for (const s of await arAdmin.locator("[data-blood-settings] summary").all()) await s.click();
  await clean(arAdmin, "réglages en arabe");
  await shot(arAdmin, "sang-ar-reglages");
  console.log("OK arabe, 360 px : aucun débordement, aucun défaut");
} catch (e) {
  console.error(`ÉCHEC à l'étape « ${step} »`);
  throw e;
} finally {
  await browser.close();
  await restore();
}
const { data: after } = await api("dev-lab", "/api/blood/settings");
assert.equal(after.enabled, false, "le module est de nouveau éteint");
assert.equal(after.missing.required.length, 4, "plus aucune valeur d'essai");
console.log("Banque du sang : tout est passé, module de nouveau éteint.");
