// P9-09 : examens spécialisés dans un vrai navigateur — examen des yeux (droite/gauche), schéma dentaire, compte rendu
// d'acte obligatoire avant la fin (P9-06), affichage en arabe et sur téléphone.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import {
  ACTS_CSV,
  api,
  chromium,
  confirmed,
  importCatalogs,
  login,
  payPending,
  shot,
  sleep,
} from "./lib.mjs";

const suffix = String(Date.now()).slice(-6);
const FORMS = new URL("../../../services/api/data/specialty-forms/", import.meta.url);
const form = (code) => JSON.parse(readFileSync(new URL(`${code}.json`, FORMS), "utf8"));

const EXTRA = `CONS-OPH,Consultation d'ophtalmologie,استشارة عيون,3000,OPH,consultation,Responsable test,2026-11-01
CONS-DENT,Consultation dentaire,استشارة أسنان,3000,DENT,consultation,Responsable test,2026-11-01
OPH-FO,Fond d'œil,فحص قاع العين,3000,OPH,autre,Responsable test,2026-11-01
`;

const until = async (fn, what, tries = 80) => {
  for (let i = 0; i < tries; i += 1) {
    const v = await fn();
    if (v) return v;
    await sleep(400);
  }
  throw new Error(`Délai dépassé : ${what}`);
};

const ensureDepartment = async (code, nameFr, nameAr) => {
  const r = await api("dev-admin", "/api/catalog/departments", { expect: 200 });
  const list = Array.isArray(r.data) ? r.data : r.data.departments;
  if (!list.some((d) => d.code === code))
    await api("dev-admin", "/api/catalog/departments", {
      method: "POST",
      body: { code, nameFr, nameAr },
      expect: 201,
    });
};

const newPatient = async (givenName, department, actCode, n) => {
  const patient = (
    await api("dev-reception", "/api/patients", {
      method: "POST",
      body: {
        givenName,
        familyName: `${givenName}${suffix}`,
        sex: "female",
        birthDate: "1991-03-04",
        phone: `0066${suffix}${n}`,
        confirmNotDuplicate: true,
      },
      expect: 201,
    })
  ).data;
  await api("dev-reception", "/api/admissions", {
    method: "POST",
    body: { patientId: patient.id, departmentCode: department, payerCode: "DIRECT", actCode },
    expect: 201,
  });
  return patient;
};

const payOrder = async (orderNumber) => {
  const inv = await until(
    async () =>
      (
        await api(
          "dev-cashier",
          `/api/billing/invoices?status=pending&orderNumber=${orderNumber}`,
          {
            expect: 200,
          },
        )
      ).data.invoices[0],
    `facture de ${orderNumber}`,
  );
  await api("dev-cashier", `/api/billing/invoices/${inv.id}/pay`, {
    method: "POST",
    body: { method: "cash", receivedAmount: 1_000_000 },
    expect: 200,
  });
  return inv;
};

const openConsultation = async (page, department, name) => {
  await page.selectOption("[data-department]", department);
  const row = page.locator("button.row", { hasText: name });
  await row.waitFor({ timeout: 20000 });
  await row.click();
  await page.locator("button:has-text('Commencer la consultation')").click();
  const panel = page.locator("[data-consultation]");
  await panel.waitFor({ timeout: 20000 });
  return panel;
};

const overflow = (page) =>
  page.evaluate("({ doc: document.documentElement.scrollWidth, win: window.innerWidth })");

const browser = await chromium.launch();
try {
  /* ------------------------------------------------------------ préparation */
  await importCatalogs();
  await ensureDepartment("OPH", "Ophtalmologie", "طب العيون");
  await ensureDepartment("DENT", "Dentisterie", "طب الأسنان");
  await api("dev-admin", "/api/catalog/acts/import", {
    method: "POST",
    csv: ACTS_CSV + EXTRA,
    expect: 200,
  });
  for (const code of ["OPH-EXAM", "DENT-EXAM", "OPH-FO-CR"])
    await api("dev-admin", "/api/clinical/forms", { method: "PUT", body: form(code), expect: 200 });
  await api("dev-cashier", "/api/billing/cash-sessions/open", { method: "POST" });

  const eyePatient = await newPatient("Yeux", "OPH", "CONS-OPH", "1");
  await payPending(eyePatient.id);
  const dentPatient = await newPatient("Dents", "DENT", "CONS-DENT", "2");
  await payPending(dentPatient.id);

  /* ------------------------------------------------------------ 1. examen des yeux */
  const doc = await login(browser, "dev-doctor");
  const eyePanel = await openConsultation(doc, "OPH", `Yeux${suffix}`);
  const eyeForm = eyePanel.locator("[data-form='OPH-EXAM']");
  await eyeForm.waitFor({ timeout: 20000 });
  const pressure = eyeForm.locator("[role=group][aria-label^='Pression intraoculaire']");
  await pressure.locator("label:has-text('Droite') input").fill("15");
  await pressure.locator("label:has-text('Gauche') input").fill("16");
  const lens = eyeForm.locator("[role=group][aria-label^='Cristallin']");
  await lens.locator("label:has-text('Gauche') select").selectOption("opacity");

  // P9-02/P9-06 : un diagnostic posé, une saisie non enregistrée bloque la clôture.
  await eyePanel
    .locator("input[aria-label='Chercher un diagnostic (code ou mot)']")
    .fill("diabete");
  await eyePanel.locator("button.row:has-text('E11')").click();
  await eyePanel.locator("[data-diagnoses] .badge:has-text('principal')").waitFor();
  await eyePanel.locator("button:disabled:has-text('Clôturer la consultation')").waitFor({
    timeout: 10000,
  });
  const closeEye = eyePanel.locator("button:has-text('Clôturer la consultation')");
  assert.equal(await closeEye.isDisabled(), true, "clôture bloquée par la saisie non enregistrée");
  assert.ok(
    (await eyePanel.locator(".closing .why").textContent())?.includes(
      "Enregistrez d'abord l'examen spécialisé",
    ),
  );
  await eyeForm.locator('button:has-text("Enregistrer l\'examen")').click();
  await doc.locator("[role=status]:has-text('Examen enregistré')").waitFor();
  assert.equal(await closeEye.isDisabled(), false, "clôture possible après enregistrement");
  await shot(doc, "p9-1-yeux");
  const eyeCid = await eyePanel.getAttribute("data-consultation");
  const eyeRecord = await until(
    async () =>
      (
        await api("dev-doctor", `/api/consultations/${eyeCid}/forms`, { expect: 200 })
      ).data.forms.find((f) => f.definition.code === "OPH-EXAM")?.record,
    "enregistrement de l'examen des yeux",
  );
  assert.deepEqual(eyeRecord.answers.pressure, { right: 15, left: 16 });
  assert.deepEqual(eyeRecord.answers.lens, { left: "opacity" });

  /* ------------------------------------------------------------ 2. schéma dentaire */
  const dentPanel = await openConsultation(doc, "DENT", `Dents${suffix}`);
  const dentForm = dentPanel.locator("[data-form='DENT-EXAM']");
  await dentForm.waitFor({ timeout: 20000 });
  await dentForm.locator("select[data-tooth-state]").selectOption("caries");
  await dentForm.locator("button[data-tooth='16']").click();
  assert.equal(
    await dentForm.locator("button[data-tooth='16']").getAttribute("aria-pressed"),
    "true",
  );
  await dentForm.locator('button:has-text("Enregistrer l\'examen")').click();
  await doc.locator("[role=status]:has-text('Examen enregistré')").waitFor();
  await shot(doc, "p9-2-dents");
  const dentCid = await dentPanel.getAttribute("data-consultation");
  const dentRecord = await until(
    async () =>
      (
        await api("dev-doctor", `/api/consultations/${dentCid}/forms`, { expect: 200 })
      ).data.forms.find((f) => f.definition.code === "DENT-EXAM")?.record,
    "enregistrement du schéma dentaire",
  );
  assert.deepEqual(dentRecord.answers.teeth, { 16: ["caries"] });

  /* ------------------------------------------------------------ 3. acte avec compte rendu */
  const entry = (
    await api("dev-doctor", "/api/queue?department=OPH", { expect: 200 })
  ).data.queue.find((e) => e.patientId === eyePatient.id);
  assert.ok(entry?.encounterId, "admission du patient des yeux retrouvée");
  const order = (
    await api("dev-doctor", "/api/service-orders", {
      method: "POST",
      body: {
        patientId: eyePatient.id,
        encounterId: entry.encounterId,
        items: [{ actCode: "OPH-FO", quantity: 1 }],
      },
      expect: 201,
    })
  ).data;
  await payOrder(order.number);

  const nurse = await login(browser, "dev-nurse");
  await nurse.click("nav[aria-label='principal'] button:has-text('Prestations')");
  await nurse.selectOption("[data-department]", "OPH");
  const card = nurse.locator("[data-ticket]", { hasText: `Yeux${suffix}` });
  await card.waitFor({ timeout: 30000 });
  await card.locator("button:has-text('Commencer')").click();
  const actForm = card.locator("[data-form='OPH-FO-CR']");
  await actForm.waitFor({ timeout: 30000 });

  const ticket = (
    await api("dev-nurse", "/api/department-tickets?department=OPH", { expect: 200 })
  ).data.tickets.find((x) => x.orderNumber === order.number);
  assert.equal(ticket.status, "in_progress", "prestation commencée");
  const refused = await api("dev-nurse", `/api/department-tickets/${ticket.id}/complete`, {
    method: "POST",
    expect: 409,
  });
  assert.equal(refused.data.error.code, "result_missing", "P9-06 côté API");

  await actForm.locator("label:has-text('Conclusion') textarea").fill("Rétine normale (essai).");
  await card.locator("button:disabled:has-text('Terminer')").waitFor({ timeout: 10000 });
  const finish = card.locator("button:has-text('Terminer')");
  assert.equal(
    await finish.isDisabled(),
    true,
    "Terminer bloqué tant que la saisie n'est pas enregistrée",
  );
  assert.ok(
    (await card.locator(".why").first().textContent())?.includes(
      "Enregistrez d'abord l'examen spécialisé",
    ),
  );
  await actForm.locator('button:has-text("Enregistrer l\'examen")').click();
  await nurse.locator("[role=status]:has-text('Examen enregistré')").waitFor();
  await card.locator("button:not(:disabled):has-text('Terminer')").waitFor({ timeout: 10000 });
  assert.equal(await finish.isDisabled(), false);
  await shot(nurse, "p9-3-acte");
  await finish.click();
  await nurse.locator("[role=status]").filter({ hasText: "terminée" }).first().waitFor();
  await card.waitFor({ state: "detached", timeout: 20000 });

  const history = (
    await api("dev-doctor", `/api/patients/${eyePatient.id}/specialty-records`, { expect: 200 })
  ).data.records;
  const actRecord = history.find((r) => r.titleFr === "Compte rendu de fond d'œil");
  assert.ok(actRecord, "compte rendu dans l'historique du patient");
  const printed = (
    await api("dev-doctor", `/api/specialty-records/${actRecord.id}/print`, { expect: 200 })
  ).data.html;
  assert.ok(printed.includes("Rétine normale (essai)."), "compte rendu imprimable en français");
  assert.ok(printed.includes("تقرير قاع العين"), "compte rendu imprimable en arabe");

  /* ------------------------------------------------------------ 4. arabe et téléphone */
  const phone = { width: 360, height: 740 };
  const ar = await login(browser, "dev-doctor", "ar", phone);
  assert.equal(await ar.evaluate(() => document.documentElement.dir), "rtl");
  await ar.selectOption("[data-department]", "OPH");
  const arRow = ar.locator("button.row", { hasText: `Yeux${suffix}` });
  await arRow.waitFor({ timeout: 20000 });
  await arRow.click();
  const arPanel = ar.locator("[data-consultation]");
  await arPanel.waitFor({ timeout: 20000 });
  const arEye = arPanel.locator("[data-form='OPH-EXAM']");
  await arEye.waitFor({ timeout: 20000 });
  assert.equal((await arEye.locator("h4").textContent())?.trim(), "فحص العيون");
  assert.ok((await arEye.textContent()).includes("ضغط العين"));
  const m1 = await overflow(ar);
  assert.ok(m1.doc <= m1.win + 1, `examen des yeux en arabe sur téléphone : ${m1.doc} > ${m1.win}`);
  await shot(ar, "p9-4-ar-oph");

  // Schéma dentaire : toujours de gauche à droite, même en arabe, et sans débordement de la page.
  await ar.selectOption("[data-department]", "DENT");
  const arDentRow = ar.locator("button.row", { hasText: `Dents${suffix}` });
  await arDentRow.waitFor({ timeout: 20000 });
  await arDentRow.click();
  const arDent = ar.locator("[data-form='DENT-EXAM']");
  await arDent.waitFor({ timeout: 20000 });
  assert.equal(await arDent.locator(".jaw").getAttribute("dir"), "ltr");
  assert.equal(
    await arDent.locator("button[data-tooth='16']").getAttribute("aria-pressed"),
    "true",
    "la dent enregistrée reste marquée en arabe",
  );
  assert.ok(
    (await arDent.locator("select[data-tooth-state]").textContent()).includes("تسوس"),
    "les états dentaires sont traduits en arabe",
  );
  const m2 = await overflow(ar);
  assert.ok(m2.doc <= m2.win + 1, `schéma dentaire en arabe sur téléphone : ${m2.doc} > ${m2.win}`);
  await shot(ar, "p9-5-ar-dent");
  /* ------------------------------------------------------------ 5. administrateur : validation et rendez-vous en ligne */
  // Formulaire d'essai, retiré à la fin : son titre change à chaque passage, donc sa version repart « à valider ».
  const trial = { ...form("OPH-FO-CR"), code: "E2E-VALIDATION", fr: `Essai ${suffix}` };
  const version = (
    await api("dev-admin", "/api/clinical/forms", {
      method: "PUT",
      body: { ...trial, acts: [], departments: ["DENT"] },
      expect: 200,
    })
  ).data.version;
  await api("dev-admin", "/api/clinical/forms/E2E-VALIDATION", {
    method: "PATCH",
    body: { version, active: true },
    expect: 200,
  });
  await api("dev-admin", "/api/catalog/departments/OPH", {
    method: "PUT",
    body: { onlineBooking: false },
    expect: 200,
  });
  const admin = await login(browser, "dev-admin");
  await admin.click("nav[aria-label='principal'] button:has-text('Catalogues')");
  await admin.click("button:has-text('Formulaires')");
  const row = admin.locator("tr[data-form='E2E-VALIDATION']");
  await row.waitFor({ timeout: 20000 });
  const doctorName = row.locator("input[type='text'], input:not([type])").first();
  assert.equal(await doctorName.inputValue(), "", "le nom du médecin n'est jamais prérempli");
  const validate = row.locator("button:has-text('Valider')");
  assert.equal(await validate.isDisabled(), true, "pas de validation sans nom de médecin");
  await doctorName.fill("Dr Référent Essai");
  await confirmed(admin, () => validate.click(), /Dr Référent Essai/);
  await row.locator(":text('Validé par Dr Référent Essai')").waitFor({ timeout: 10000 });
  await shot(admin, "p9-6-validation");
  await api("dev-admin", "/api/clinical/forms/E2E-VALIDATION", {
    method: "PATCH",
    body: { version, active: false },
    expect: 200,
  });

  await admin.locator("[role=tab], button").getByText("Services", { exact: true }).first().click();
  const online = admin.locator("tr[data-department='OPH'] input[data-online-booking]");
  await online.waitFor({ timeout: 20000 });
  assert.equal(
    await online.isChecked(),
    false,
    "case décochée quand le service est fermé en ligne",
  );
  const isOpen = async () => {
    const { data } = await api("dev-admin", "/api/catalog/departments", { expect: 200 });
    return (Array.isArray(data) ? data : data.departments).find((d) => d.code === "OPH")
      .onlineBooking;
  };
  await online.click();
  await until(isOpen, "ophtalmologie ouverte aux rendez-vous en ligne");
  await shot(admin, "p9-7-en-ligne");
  await online.click();
  await until(async () => !(await isOpen()), "ophtalmologie refermée");

  // Créer une analyse avec un code existant : refusé, l'analyse et ses plages restent intactes.
  const gly = async () =>
    JSON.stringify(
      (await api("dev-admin", "/api/lab/tests", { expect: 200 })).data.tests.find(
        (x) => x.code === "GLY",
      ),
    );
  const before = await gly();
  await admin.locator("[role=tab], button").getByText("Analyses", { exact: true }).first().click();
  const create = admin.locator(".card.form");
  await create.locator("input[placeholder='FERRITINE']").fill("GLY");
  const inputs = create.locator("input");
  await inputs.nth(1).fill("Essai doublon");
  await inputs.nth(2).fill("تجربة");
  await inputs.nth(3).fill("1");
  await inputs.nth(4).fill("2345-7");
  await create.locator("button:not(:disabled)").last().click();
  await admin.locator("[role=alert]:has-text('existe déjà')").waitFor({ timeout: 10000 });
  assert.equal(await gly(), before, "analyse existante intacte");
  // Seuils critiques seuls (sans plage normale) : enregistrés eux aussi.
  await inputs.nth(0).fill(`E2E${suffix}`);
  // Une première valeur refusée (bas supérieur au haut) ne bloque pas la reprise avec le même code.
  await create.locator("label:has-text('normale minimale') input").fill("9");
  await create.locator("label:has-text('normale maximale') input").fill("3");
  const wrong = admin.waitForResponse((r) =>
    r.url().includes(`/api/lab/tests/E2E${suffix}/ranges`),
  );
  await create.locator("button:not(:disabled)").last().click();
  assert.equal((await wrong).status(), 400);
  await create.locator("label:has-text('normale minimale') input").fill("");
  await create.locator("label:has-text('normale maximale') input").fill("");
  await create.locator("label:has-text('critique bas') input").fill("2");
  const saved = admin.waitForResponse((r) =>
    r.url().includes(`/api/lab/tests/E2E${suffix}/ranges`),
  );
  await create.locator("button:not(:disabled)").last().click();
  const range = await saved;
  assert.equal(range.status(), 200);
  assert.equal(range.request().postDataJSON().ranges[0].criticalLow, 2);

  /* ------------------------------------------------------------ 6. pharmacie : ses propres prestations */
  const pharmacist = await login(browser, "dev-pharmacy");
  await pharmacist.click("nav[aria-label='principal'] button:has-text('Prestations')");
  await pharmacist.locator("h1:has-text('Prestations du service')").waitFor();
  assert.equal(await pharmacist.locator("select[data-department]").count(), 0);
  assert.equal(await pharmacist.locator("[role=alert]").count(), 0);

  console.log(
    "OK : examens spécialisés (yeux, dents, acte avec compte rendu), arabe et téléphone.",
  );
} finally {
  await browser.close();
}
