/* global window, innerWidth */
// Laboratoire (P1-08) : cibles, contrôle conforme puis rejeté et action corrective, alerte à la saisie, résultat en texte et
// nombre à virgule, automate (code refusé, relié, accepté), escalade vue au laboratoire, compte rendu ; arabe et téléphone.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  ACTS_CSV,
  LAB_TESTS_CSV,
  api,
  cardPayload,
  chromium,
  clearCriticalNotifications,
  confirmed,
  importCatalogs,
  login,
  payPending,
  shot,
  sleep,
  settled,
} from "./lib.mjs";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const suffix = String(Date.now()).slice(-6);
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
const tab = (page, name) => page.locator(`[data-tab='${name}']`).click();

// Une analyse rendue en texte, FICTIVE, en plus du catalogue d'essai.
await importCatalogs();
const head = (csv) => csv.split("\n")[0];
await api("dev-admin", "/api/catalog/acts/import", {
  method: "POST",
  csv: `${head(ACTS_CSV)}\nLAB-ESSAI,Recherche fictive,بحث وهمي,1000,LAB,laboratoire,Direction test,2026-11-01\n`,
  expect: 200,
});
await api("dev-biologist", "/api/lab/tests/import", {
  method: "POST",
  csv: `${head(LAB_TESTS_CSV)}\nESSAI,0000-0,LAB-ESSAI,Recherche fictive,بحث وهمي,Sérum,,text,Biologiste test,2026-11-01\n`,
  expect: 200,
});
const patient = await post(
  "dev-reception",
  "/api/patients",
  {
    givenName: "Qualite",
    familyName: `Labo${suffix}`,
    sex: "female",
    birthDate: "1990-05-12",
    phone: `0077${suffix}1`,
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
await api("dev-cashier", "/api/billing/cash-sessions/open", { method: "POST" });
await post(
  "dev-doctor",
  "/api/service-orders",
  {
    patientId: patient.id,
    encounterId: admission.encounter.id,
    items: [
      { actCode: "LAB-GLY", quantity: 1 },
      { actCode: "LAB-ESSAI", quantity: 1 },
    ],
  },
  201,
);
const request = await until(async () => {
  await payPending(patient.id);
  return (await api("dev-lab", `/api/lab/requests?patientId=${patient.id}`)).data.requests[0];
}, "demande du laboratoire");
const specimen = await post(
  "dev-lab",
  `/api/lab/requests/${request.id}/collect`,
  { patientScan: await cardPayload(patient.id), specimenType: "Sérum" },
  201,
);
await post("dev-lab", "/api/lab/specimens/receive", { scan: specimen.payload }, 200);

const level = `N${suffix}`;
const analyzer = `ESSAI-${suffix}`;
const browser = await chromium.launch();
try {
  // 1. Le biologiste fixe la cible.
  const bio = await login(browser, "dev-biologist");
  await tab(bio, "qc");
  const targets = bio.locator("[data-qc-targets]");
  await targets.locator("select[data-target='testCode'] option[value='GLY']").waitFor({
    state: "attached",
  });
  assert.equal(
    await targets.locator("select[data-target='testCode'] option[value='ESSAI']").count(),
    0,
    "pas de cible pour une analyse en texte",
  );
  await targets.locator("select[data-target='testCode']").selectOption("GLY");
  for (const [k, v] of Object.entries({ level, lot: "L-01", mean: "5,0", sd: "0,2" }))
    await targets.locator(`input[data-target='${k}']`).fill(v);
  await targets.locator("[data-target-save]").click();
  await targets.locator(`[data-target-row='GLY|${level}']`).waitFor();
  console.log("  ✔ cible fixée par le biologiste, avec une virgule");

  // 2. Le technicien ne voit pas les cibles ; une valeur hors cible est rejetée.
  const tech = await login(browser, "dev-lab");
  assert.equal(await tech.locator("[data-tab='settings']").count(), 0);
  const card = tech.locator(`[data-specimen='${specimen.number}']`);
  await card.locator("[data-test='GLY'] [data-qc-alert]").waitFor();
  await tab(tech, "qc");
  await tech.locator(`[data-qc='GLY|${level}'] button`).click();
  assert.equal(
    await tech.locator("[data-qc-targets]").count(),
    0,
    "cibles réservées au biologiste",
  );
  const box = tech.locator("[data-qc-level]");
  const measure = async (v, state) => {
    await box.locator("[data-qc-value]").fill(v);
    await box.locator("[data-qc-save]").click();
    await tech
      .locator(`[data-qc='GLY|${level}'] .flag:has-text('${state}')`)
      .waitFor({ timeout: 10_000 });
  };
  await measure("5,1", "Conforme");
  await measure("5,5", "En alerte");
  await measure("5,7", "Rejeté");
  await box.locator("[role=status]:has-text('REJETÉ')").waitFor();
  await box.locator("[data-qc-run='reject'] [data-qc-action]").click();
  await box.locator("[data-qc-run='reject'] input").fill("Réactif remplacé");
  await box.locator("[data-qc-run='reject'] button:has-text('Enregistrer')").click();
  await box.locator("[data-qc-run='reject']:has-text('Réactif remplacé')").waitFor();
  assert.equal(await box.locator("svg .qc-reject").count(), 1);
  assert.equal(await box.locator("svg .qc-line").count(), 6, "lignes à 1, 2 et 3 écarts types");
  // Le tableau donne les mêmes valeurs que le tracé, et le clavier les parcourt.
  assert.equal(await box.locator("[data-qc-run]").count(), 3);
  await box.locator("[data-control-chart] [role=group]").focus();
  await tech.keyboard.press("Home");
  assert.match(await box.locator(".trend-value").innerText(), /5\.1 mmol\/L\u2069? · Conforme/);
  await clean(tech, "contrôle qualité");
  await shot(tech, "labo-1-qualite");
  console.log("  ✔ conforme, alerte, rejet ; action corrective ; graphique, tableau et clavier");

  // 3. Saisie : alerte du contrôle rejeté, nombre à virgule, résultat en texte.
  await tab(tech, "work");
  await card.locator("[data-test='GLY'] [data-qc-alert='reject']").waitFor();
  await card.locator("[data-test='ESSAI'] input").fill("Négatif");
  await card.locator("[data-test='ESSAI'] button").click();
  await card.locator("[data-test='ESSAI'] .reading:has-text('Négatif')").waitFor();
  await card.locator("[data-test='GLY'] input").fill("5,4");
  await card.locator("[data-test='GLY'] button").click();
  await card.locator("[data-test='GLY'] .reading:has-text('5.4')").waitFor();
  await shot(tech, "labo-2-saisie");
  console.log("  ✔ résultat en texte et nombre à virgule enregistrés, contrôle rejeté signalé");

  // 4. Automate : code inconnu refusé et noté, relié, puis accepté.
  const send = (value) =>
    api("dev-lab", `/api/lab/analyzers/${analyzer}/messages`, {
      method: "POST",
      body: { message: `H|${analyzer}\nO|${specimen.payload}\nR|GLU|${value}|mmol/L` },
      expect: 200,
    });
  assert.equal((await send("5.6")).data.rejected.length, 1);
  await tab(bio, "analyzers");
  await bio.locator(`[data-analyzer='${analyzer}'] button`).click();
  await bio.locator("[data-refusal='GLU'] button").click();
  const mapping = bio.locator("[data-mapping]").last();
  await mapping.locator("select").selectOption("GLY");
  await bio.locator("[data-mapping-save]").click();
  await bio.locator(`[data-analyzer='${analyzer}'] td.num`).first().waitFor();
  await until(
    async () =>
      (await bio.locator(`[data-analyzer='${analyzer}'] td.num`).first().innerText()) === "1",
    "un code relié",
  );
  assert.equal((await send("5.6")).data.accepted.length, 1);
  await clean(bio, "automates");
  await shot(bio, "labo-3-automates");
  await tab(tech, "analyzers");
  await tech.locator(`[data-analyzer='${analyzer}']`).waitFor();
  assert.equal(await tech.locator("[data-mappings]").count(), 0, "codes réservés au biologiste");
  console.log("  ✔ automate : refus noté, code relié d'un clic, résultat accepté");

  // 5. Validation puis compte rendu, au laboratoire et chez le médecin.
  await tab(tech, "work");
  await card.locator("button:has-text('Validation technique')").click();
  await tab(bio, "work");
  await bio
    .locator(`[data-specimen='${specimen.number}'] button:has-text('Validation biologique')`)
    .click();
  await until(
    async () =>
      (await api("dev-lab", `/api/lab/requests?patientId=${patient.id}`)).data.requests[0]
        .status === "completed",
    "demande terminée",
  );
  await tab(tech, "reports");
  await tech.locator(`[data-lab-report='${request.number}']`).click();
  const paper = tech.frameLocator("iframe.report-frame").locator("body");
  const text = await paper.innerText();
  assert.match(text, /Négatif/);
  assert.match(text, /5\.6/);
  assert.match(text, /Validé par le biologiste/);
  assert.match(text, /التحاليل/);
  await sleep(400);
  await shot(tech, "labo-4-compte-rendu");
  await tech.locator("dialog[open] .actions button").first().click();
  await clean(tech, "comptes rendus");
  console.log("  ✔ compte rendu imprimable avec les deux résultats");

  // 6. Réglages : personne ne reçoit l'escalade, puis le biologiste.
  await tab(bio, "settings");
  const settings = bio.locator("[data-lab-settings]");
  await settings.waitFor();
  await settings.locator("[data-ack-minutes]").fill("0");
  assert.equal(await settings.locator("[data-settings-save]").isDisabled(), true);
  await settings.locator("[data-ack-minutes]").fill("30");
  await settings.locator("[data-escalation-user]").selectOption({ label: "dev-biologist" });
  await settings.locator("[data-settings-save]").click();
  await bio.locator("[role=status]:has-text('Réglages enregistrés')").waitFor();
  assert.equal((await api("dev-biologist", "/api/lab/settings")).data.escalationReady, true);
  await clean(bio, "réglages");
  await shot(bio, "labo-5-reglages");

  // 7. Niveau retiré : plus attendu, mais ses mesures se relisent.
  await tab(bio, "qc");
  const row = bio.locator(`[data-target-row='GLY|${level}']`);
  await confirmed(
    bio,
    () => row.locator("button:has-text('Retirer')").click(),
    /Retirer le niveau/,
  );
  await row.locator("button:has-text('Remettre')").waitFor();
  // L'autre liste se relit juste après : on attend que la ligne en sorte.
  await bio.locator(`[data-qc='GLY|${level}']`).waitFor({ state: "detached" });
  await row.locator("button:has-text('Voir')").click();
  await bio.locator("[data-qc-level] [data-qc-run]").first().waitFor();
  assert.equal(await bio.locator("[data-qc-value]").count(), 0, "plus de saisie");
  console.log("  ✔ réglages ; niveau retiré, mesures conservées");

  // 8. Arabe sur téléphone. Le niveau est remis en service pour montrer la carte de contrôle.
  await row.locator("button:has-text('Remettre')").click();
  await bio.locator(`[data-qc='GLY|${level}']`).waitFor();
  const ar = await login(browser, "dev-biologist", "ar", { width: 390, height: 844 });
  for (const name of ["work", "reports", "qc", "analyzers", "settings"]) {
    await tab(ar, name);
    if (name === "qc") {
      await ar.locator(`[data-qc='GLY|${level}'] button`).click();
      await ar.locator("[data-control-chart]").waitFor();
    }
    await sleep(900);
    await clean(ar, `${name} en arabe sur téléphone`);
    await shot(ar, `labo-6-ar-${name}`);
  }
  for (const b of await bio.locator(".toast button").all()) await b.click().catch(() => undefined);
  await confirmed(
    bio,
    () => row.locator("button:has-text('Retirer')").click(),
    /Retirer le niveau/,
  );
  await clearCriticalNotifications("dev-doctor");
  console.log("OK : contrôle qualité, automates, réglages et comptes rendus vérifiés.");
} finally {
  await browser.close();
}
