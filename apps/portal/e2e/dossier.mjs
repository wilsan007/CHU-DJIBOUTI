// Dossier du patient après la consultation (P0-06) : la consultation est close, le patient a quitté la file ; le médecin
// rouvre son dossier, relit le compte rendu, demande une analyse, et la caisse reçoit la facture.
import assert from "node:assert/strict";
import { api, chromium, importCatalogs, login, payPending, shot, sleep } from "./lib.mjs";

const suffix = String(Date.now()).slice(-6);
const admission = (patientId) =>
  api("dev-reception", "/api/admissions", {
    method: "POST",
    body: { patientId, departmentCode: "CONS", payerCode: "DIRECT", actCode: "CONS-GEN" },
    expect: 201,
  });

const browser = await chromium.launch();
try {
  await importCatalogs();
  await api("dev-cashier", "/api/billing/cash-sessions/open", { method: "POST" });
  const patient = (
    await api("dev-reception", "/api/patients", {
      method: "POST",
      body: {
        givenName: "Dossier",
        familyName: `Essai${suffix}`,
        sex: "female",
        birthDate: "1990-06-15",
        phone: `0077${suffix}8`,
        confirmNotDuplicate: true,
      },
      expect: 201,
    })
  ).data;
  const adm = (await admission(patient.id)).data;
  await payPending(patient.id);
  const consultation = (
    await api("dev-doctor", "/api/consultations", {
      method: "POST",
      body: { patientId: patient.id, encounterId: adm.encounter.id },
      expect: 201,
    })
  ).data;
  await api("dev-doctor", `/api/consultations/${consultation.id}/diagnoses`, {
    method: "POST",
    body: { code: "J06", primary: true },
    expect: 201,
  });
  await api("dev-doctor", `/api/consultations/${consultation.id}/close`, {
    method: "POST",
    expect: 200,
  });

  const doc = await login(browser, "dev-doctor");
  // Le patient quitte la file (événement traité après coup, puis mise à jour de la liste).
  await doc.waitForSelector('h1:has-text("File d\'attente")');
  await doc
    .locator("button.row", { hasText: `Essai${suffix}` })
    .waitFor({ state: "detached", timeout: 20000 });

  const open = async () => {
    await doc.click("nav[aria-label='principal'] button:has-text('Dossiers patients')");
    await doc.locator("[data-recent] button", { hasText: `Essai${suffix}` }).click();
    await doc.locator(`[data-record='${patient.identifier}'] [data-history]`).waitFor();
  };
  await open();
  const record = doc.locator("[data-record]");
  await record
    .locator("[data-history-item='consultation'] button:has-text('Compte rendu')")
    .click();
  await doc.frameLocator("iframe.report-frame").locator("body:has-text('J06')").waitFor();
  await doc.locator("dialog button:has-text('Fermer')").click();
  await doc.locator("iframe.report-frame").waitFor({ state: "detached" });
  await shot(doc, "60-dossier-historique");

  // Les onglets sans contenu le disent.
  await record.locator("[data-tab='results']").click();
  await record.locator(".empty:has-text('Aucun résultat validé')").waitFor();
  await record.locator("[data-tab='imaging']").click();
  await record.locator('.empty:has-text("Aucun compte rendu d\'imagerie")').waitFor();
  await record.locator("[data-tab='history']").click();

  // Analyse oubliée : demandée depuis le dossier, facturée à la caisse.
  await record.locator("label:has-text('Glycémie') input").click();
  await record.locator("button:has-text('Envoyer à la caisse')").click();
  const sent = await doc.waitForSelector("[role=status]:has-text('envoyée à la caisse')");
  const number = (await sent.textContent()).match(/O-\d{6}/)[0];
  await record.locator(`[data-history-item='order']:has-text('${number}')`).waitFor();
  await record.locator("[data-kind='order']").uncheck();
  assert.equal(await record.locator("[data-history-item='order']").count(), 0, "filtre");
  await record.locator("[data-kind='order']").check();
  await shot(doc, "61-dossier-demande");
  let invoice;
  for (let i = 0; i < 40 && !invoice; i += 1) {
    invoice = (
      await api("dev-cashier", `/api/billing/invoices?status=pending&orderNumber=${number}`, {
        expect: 200,
      })
    ).data.invoices[0];
    if (!invoice) await sleep(500);
  }
  assert.ok(invoice, "facture de la demande");
  const cashier = await login(browser, "dev-cashier");
  await cashier.locator(`main :text('${invoice.number}')`).first().waitFor({ timeout: 20000 });
  await cashier.context().close();

  // Hospitaliser un patient déjà sorti de la file.
  await doc.click("nav[aria-label='principal'] button:has-text('Hospitalisation')");
  await doc.click("[data-tab='new']");
  await doc
    .locator("optgroup[label='Mes patients récents'] option", { hasText: `Essai${suffix}` })
    .waitFor({ state: "attached" });

  // Consultation en cours, donc dans les deux listes : la file arrive après « Mes patients récents », le choix est gardé.
  const twice = (
    await api("dev-reception", "/api/patients", {
      method: "POST",
      body: {
        givenName: "Double",
        familyName: `Liste${suffix}`,
        sex: "male",
        birthDate: "1985-02-10",
        phone: `0077${suffix}9`,
        confirmNotDuplicate: true,
      },
      expect: 201,
    })
  ).data;
  const encounterId = (await admission(twice.id)).data.encounter.id;
  await payPending(twice.id);
  await api("dev-doctor", "/api/consultations", {
    method: "POST",
    body: { patientId: twice.id, encounterId },
    expect: 201,
  });
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await doc.route("**/api/queue?*", async (route) => {
    await held;
    await route.continue();
  });
  await doc.reload();
  await doc.click("nav[aria-label='principal'] button:has-text('Hospitalisation')");
  await doc.click("[data-tab='new']");
  const choice = doc.locator('select[aria-label="Patient de la file d\'attente"]');
  const mine = choice.locator("option", { hasText: `Liste${suffix}` });
  await choice.locator("optgroup option", { hasText: `Liste${suffix}` }).waitFor({
    state: "attached",
  });
  await choice.selectOption(await mine.getAttribute("value"));
  release();
  await choice
    .locator(":scope > option", { hasText: `Liste${suffix}` })
    .waitFor({ state: "attached" });
  assert.equal(await mine.count(), 1, "une seule fois dans la liste");
  assert.equal(await choice.inputValue(), encounterId, "choix gardé");
  await doc.unroute("**/api/queue?*");

  // Nouvelle admission : l'ancienne est terminée. Le patient est de nouveau dans la file, plus de demande depuis le dossier.
  await admission(patient.id);
  await open();
  await record
    .locator('[data-no-order]:has-text("le patient doit repasser à l\'accueil")')
    .waitFor();
  assert.equal(await record.locator("#demandes").count(), 0);

  // Recherche d'un patient, et téléphone.
  await doc.locator("input[aria-label='Nom, numéro ou téléphone']").fill(patient.identifier);
  await doc.locator("[data-patient-search] button.row", { hasText: patient.identifier }).click();
  await doc.locator(`[data-record='${patient.identifier}'] [data-history]`).waitFor();
  await doc.setViewportSize({ width: 360, height: 740 });
  await shot(doc, "62-dossier-telephone");
  await doc.setViewportSize({ width: 1200, height: 900 });

  // Patient décédé : le dossier se lit toujours, l'écran dit pourquoi rien ne se demande. Déclaration d'essai annulée ensuite.
  const death = (
    await api("dev-doctor", "/api/deaths", {
      method: "POST",
      body: {
        patientId: patient.id,
        diedAt: new Date(Date.now() - 1000).toISOString(),
        place: "ward",
        medicoLegal: false,
      },
      expect: 201,
    })
  ).data;
  try {
    await doc.reload();
    await open();
    await record.locator("[data-deceased]").waitFor();
    await record.locator("[data-no-order]:has-text('Patient décédé')").waitFor();
    assert.equal(await record.locator("#demandes").count(), 0);
    await sleep(600);
    await shot(doc, "63-dossier-deces");
  } finally {
    await api("dev-admin", `/api/deaths/${death.id}/void`, {
      method: "POST",
      body: { reason: "Déclaration d'essai" },
    });
  }

  console.log("OK : dossier du patient après la consultation vérifié dans le navigateur.");
} finally {
  await browser.close();
}
