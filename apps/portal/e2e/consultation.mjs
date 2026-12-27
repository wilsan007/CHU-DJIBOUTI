// Écran de consultation du médecin, dans un vrai navigateur : dossier, constantes, diagnostics, ordonnance avec
// alertes, demande d'analyse payée à la caisse, valeur critique avec accusé, clôture.
import assert from "node:assert/strict";
import {
  api,
  cardPayload,
  chromium,
  confirmed,
  clearCriticalNotifications,
  importCatalogs,
  login,
  payPending,
  shot,
  sleep,
} from "./lib.mjs";

const until = async (fn, what, tries = 40) => {
  for (let i = 0; i < tries; i += 1) {
    const v = await fn();
    if (v) return v;
    await sleep(500);
  }
  throw new Error(`Délai dépassé : ${what}`);
};

const suffix = String(Date.now()).slice(-6);
const AMO = `ZA${suffix}`;
const PAR = `ZP${suffix}`;
// Produits propres à ce passage : leur stock ne dépend pas des autres parcours.
const STOCKED = `ZS${suffix}`;
const EMPTY = `ZR${suffix}`;

const browser = await chromium.launch();
try {
  await importCatalogs();
  await clearCriticalNotifications("dev-doctor");
  await api("dev-admin", "/api/catalog/drugs/import", {
    method: "POST",
    csv: `code,dci,forme,dosage,libelle_ar,classe_allergie,classe_interaction,responsable,date_maj\n${AMO},Amoxicilline,Gélule,500 mg,أموكسيسيلين,penicillin,,Pharmacien test,2026-11-01\n${PAR},Paracétamol,Comprimé,500 mg,باراسيتامول,,,Pharmacien test,2026-11-01\n${STOCKED},Essai${suffix},Comprimé,1 mg,تجربة,,,Pharmacien test,2026-11-01\n${EMPTY},Essai${suffix},Comprimé,2 mg,تجربة,,,Pharmacien test,2026-11-01\n`,
    expect: 200,
  });
  await api("dev-pharmacy", "/api/stock/receipts", {
    method: "POST",
    body: {
      depot: "PC",
      lines: [
        { itemCode: STOCKED, lotNumber: `L${suffix}`, expiresOn: "2030-01-31", quantity: 40 },
      ],
    },
    expect: 201,
  });
  await api("dev-cashier", "/api/billing/cash-sessions/open", { method: "POST" });
  await api("dev-biologist", "/api/lab/tests/GLY/ranges", {
    method: "PUT",
    body: {
      ranges: [
        {
          sex: "any",
          ageMinDays: 6570,
          ageMaxDays: 32850,
          criticalLow: 2.2,
          low: 3.9,
          high: 6.1,
          criticalHigh: 25,
        },
      ],
      validatedBy: "Biologiste test",
      validatedOn: "2026-11-01",
    },
    expect: 200,
  });

  // Un patient admis en consultation : il arrive dans la file d'attente.
  const patient = (
    await api("dev-reception", "/api/patients", {
      method: "POST",
      body: {
        givenName: "Consult",
        familyName: `Essai${suffix}`,
        sex: "male",
        birthDate: "1985-03-02",
        phone: `0077${suffix}1`,
        confirmNotDuplicate: true,
      },
      expect: 201,
    })
  ).data;
  const adm = (
    await api("dev-reception", "/api/admissions", {
      method: "POST",
      body: {
        patientId: patient.id,
        departmentCode: "CONS",
        payerCode: "DIRECT",
        actCode: "CONS-GEN",
      },
      expect: 201,
    })
  ).data;
  // Avant le paiement de l'admission, le médecin voit « à payer » et ne peut pas commencer la consultation.
  const early = await login(browser, "dev-doctor");
  await early.locator("button.row", { hasText: `Essai${suffix}` }).click();
  await early
    .locator("button.row", { hasText: `Essai${suffix}` })
    .locator("[data-unpaid]")
    .waitFor();
  assert.equal(
    await early.locator("button:has-text('Commencer la consultation')").isDisabled(),
    true,
  );
  assert.match(
    await early.locator("button:has-text('Commencer la consultation') + small.why").textContent(),
    /payer la consultation à la caisse/,
  );
  await early.context().close();
  await payPending(patient.id);

  const doc = await login(browser, "dev-doctor");
  const row = doc.locator("button.row", { hasText: `Essai${suffix}` });
  await row.waitFor({ timeout: 20000 });
  await row.click();
  await doc.waitForSelector("h2:has-text('Consult')");

  // Allergie ajoutée au dossier : elle s'affiche en alerte.
  await doc.locator("summary:has-text('Ajouter une allergie')").click();
  await doc.fill("input[placeholder='Classe (ex. penicillin)']", "penicillin");
  await doc.fill("input[placeholder='Libellé']", "pénicilline");
  await doc.click("details button:has-text('Ajouter')");
  await doc.locator("[data-allergies]:has-text('pénicilline')").waitFor();

  // Début de consultation et saisie du brouillon.
  await doc.click("button:has-text('Commencer la consultation')");
  const panel = doc.locator("[data-consultation]");
  await panel.waitFor();
  await panel
    .locator("label:has-text('Motif de consultation') textarea")
    .fill("Toux depuis trois jours");
  await panel.locator("label:has-text('Examen clinique') textarea").fill("Auscultation normale");
  await panel.locator("button:has-text('Enregistrer le brouillon')").click();
  await doc.locator("[role=status]:has-text('Brouillon enregistré (version 2)')").waitFor();

  // Modification simultanée : une autre session enregistre entre-temps ; rien n'est écrasé.
  const current = (
    await api("dev-doctor", `/api/encounters/${adm.encounter.id}/consultation`, { expect: 200 })
  ).data;
  await api("dev-doctor", `/api/consultations/${current.id}`, {
    method: "PUT",
    body: { expectedVersion: current.version, notes: "Note ajoutée depuis un autre poste" },
    expect: 200,
  });
  await panel.locator("label:has-text('Notes') textarea").fill("Ma note");
  await panel.locator("button:has-text('Enregistrer le brouillon')").click();
  await doc.locator("[role=alert]:has-text('modifié entre-temps')").waitFor();
  assert.ok(
    (await doc.locator("[role=alert]:has-text('modifié entre-temps')").textContent()).includes(
      "Note ajoutée depuis un autre poste",
    ),
    "la version enregistrée est montrée",
  );
  await doc.click("button:has-text('Garder ma version')");
  await doc.locator("[role=status]:has-text('Brouillon enregistré (version 4)')").waitFor();

  // Second conflit : cette fois on reprend la version enregistrée par l'autre poste.
  const latest = (
    await api("dev-doctor", `/api/encounters/${adm.encounter.id}/consultation`, { expect: 200 })
  ).data;
  await api("dev-doctor", `/api/consultations/${latest.id}`, {
    method: "PUT",
    body: { expectedVersion: latest.version, notes: "Note de l'autre poste, à reprendre" },
    expect: 200,
  });
  await panel.locator("label:has-text('Notes') textarea").fill("Ma note perdue");
  await panel.locator("button:has-text('Enregistrer le brouillon')").click();
  await doc.locator("[role=alert]:has-text('modifié entre-temps')").waitFor();
  await doc.click("button:has-text('Reprendre la version enregistrée')");
  await doc.locator("[role=alert]:has-text('modifié entre-temps')").waitFor({ state: "detached" });
  assert.equal(
    await panel.locator("label:has-text('Notes') textarea").inputValue(),
    "Note de l'autre poste, à reprendre",
    "la version de l'autre poste est reprise",
  );

  // Constantes : normale, inhabituelle (confirmation), impossible (refusée).
  const vital = async (kind, value) => {
    await panel.locator("select[aria-label='Mesure']").selectOption(kind);
    await panel.locator("input[aria-label='Valeur']").fill(String(value));
    await panel.locator("button:has-text('Ajouter')").first().click();
  };
  await vital("temperature", 38.5);
  await panel.locator("[data-vitals] li:has-text('38.5')").waitFor();
  await vital("temperature", 42);
  await doc.locator("button:has-text('je confirme la mesure')").click();
  await panel.locator("[data-vitals] li:has-text('42')").waitFor();
  await vital("temperature", 50);
  await panel.locator("[role=alert].error, p.error").first().waitFor();

  // Diagnostic CIM-10 : recherche sans accents.
  await panel.locator("input[aria-label='Chercher un diagnostic (code ou mot)']").fill("diabete");
  await panel.locator("button.row:has-text('E11')").click();
  await panel.locator("[data-diagnoses] li:has-text('E11')").waitFor();
  await panel.locator("[data-diagnoses] .badge:has-text('principal')").waitFor();

  // Ordonnance : alerte d'allergie bloquante tant que le médecin ne la justifie pas par écrit.
  const rx = panel.locator("[data-prescription]");
  // Le stock de la pharmacie se lit dans la recherche puis sur la ligne ; une rupture n'empêche rien.
  const drugSearch = rx.locator("input[aria-label='Chercher un médicament (DCI)']");
  await drugSearch.fill(EMPTY);
  await rx.locator("button.row:has-text('Rupture en pharmacie')").waitFor();
  await drugSearch.fill(STOCKED);
  await rx.locator("button.row:has-text('En pharmacie : 40')").click();
  const line = rx.locator(`[data-rx-line="${STOCKED}"]`);
  await line.locator("text=En pharmacie : 40").waitFor();
  await shot(doc, "20-consultation-stock");
  // Lecture du stock impossible : l'écran le dit et la saisie continue.
  await doc.route("**/api/pharmacy/availability*", (r) => r.abort());
  await drugSearch.fill("amoxicilline");
  await line.locator("text=Stock de la pharmacie non connu").waitFor();
  await doc.unroute("**/api/pharmacy/availability*");
  await line.locator("button:has-text('Retirer')").click();
  await rx.locator("input[aria-label='Chercher un médicament (DCI)']").fill("amoxicilline");
  await rx
    .locator("button.row", { hasText: AMO.length ? "Amoxicilline" : "" })
    .first()
    .click();
  // La voie n'est jamais supposée : tant qu'elle n'est pas choisie, rien ne se signe.
  const signer = rx.locator("button:has-text('Signer l\\'ordonnance')");
  assert.equal(await signer.isDisabled(), true, "voie obligatoire");
  await rx.locator("select[aria-label^='Voie']").selectOption("injectable");
  await signer.click();
  await rx.locator("[data-alert='allergy']").waitFor();
  await rx.locator("[role=alert].error, p.error").first().waitFor();
  await shot(doc, "20-consultation-alerte");
  await rx
    .locator("[data-alert='allergy'] textarea")
    .fill("Allergie ancienne, tolérance vérifiée en service.");
  const [popup] = await Promise.all([
    doc.waitForEvent("popup"),
    rx.locator("button:has-text('Signer l\\'ordonnance')").click(),
  ]);
  await doc.locator("[role=status]:has-text('signée')").waitFor();
  await popup.waitForLoadState();
  const paper = await popup.content();
  assert.ok(paper.includes("Ordonnance"), "ordonnance imprimable ouverte");
  assert.ok(paper.includes("injectable") && !paper.includes("voie orale"), "voie choisie imprimée");
  await popup.close();
  const rxOf = async () =>
    (await api("dev-pharmacy", `/api/prescriptions?patientId=${patient.id}`, { expect: 200 })).data
      .prescriptions;
  const prescriptions = (
    await api("dev-pharmacy", `/api/prescriptions?patientId=${patient.id}`, { expect: 200 })
  ).data.prescriptions;
  assert.equal(prescriptions.length, 1);
  const full = (
    await api("dev-doctor", `/api/prescriptions/${prescriptions[0].id}`, { expect: 200 })
  ).data;
  assert.equal(
    full.overrides[0].justification,
    "Allergie ancienne, tolérance vérifiée en service.",
  );

  // Renouveler : l'alerte d'allergie bloque aussi tant qu'elle n'est pas justifiée.
  const mine = panel.locator("[data-patient-rx]");
  await mine.locator("summary").click();
  const first = mine.locator(`[data-rx="${full.number}"]`);
  await first.locator("button:has-text('Renouveler')").click();
  const renew = doc.locator("[data-renew]");
  await renew.locator(".rx-stock[data-available]:not([data-available=''])").waitFor();
  await renew.locator("[data-sign-rx]").click();
  await renew.locator("[role=alert]:has-text('justifiez par écrit')").waitFor();
  assert.equal((await rxOf()).length, 1, "rien n'est signé sans justification");
  await shot(doc, "20b-renouvellement");
  await renew.locator("[data-alert='allergy'] textarea").fill("Tolérance vérifiée ce jour.");
  const popupOf = async (action) => {
    const [w] = await Promise.all([doc.waitForEvent("popup"), action()]);
    await w.close();
  };
  await popupOf(() => renew.locator("[data-sign-rx]").click());
  await renew.waitFor({ state: "detached" });
  const renewed = (await rxOf()).find((p) => p.renewalOf === full.id);
  assert.ok(renewed, "ordonnance renouvelée");

  // Réviser : motif exigé, voie et durée changées, l'ancienne version devient « remplacée ».
  await mine.locator(`[data-rx="${renewed.number}"] button:has-text('Réviser')`).click();
  const revise = doc.locator("[data-revise]");
  await revise.locator(`input[aria-label^='Jours']`).fill("7");
  assert.equal(await revise.locator(`select[aria-label^='Voie']`).inputValue(), "injectable");
  await revise.locator(`select[aria-label^='Voie']`).selectOption("cutaneous");
  assert.equal(await revise.locator("[data-sign-rx]").isDisabled(), true, "motif exigé");
  await revise.locator("label:has-text('Motif de la révision') input").fill("Durée allongée");
  await revise.locator("[data-sign-rx]").click();
  await revise.locator("[data-alert='allergy'] textarea").fill("Tolérance vérifiée ce jour.");
  await shot(doc, "20c-revision");
  await popupOf(() => revise.locator("[data-sign-rx]").click());
  await mine.locator(`[data-rx="${renewed.number}"][data-status=superseded]`).waitFor();
  const revised = (await rxOf()).find((p) => p.supersedes === renewed.id);
  const revisedLines = (
    await api("dev-doctor", `/api/prescriptions/${revised.id}`, { expect: 200 })
  ).data.lines;
  assert.deepEqual([revisedLines[0].days, revisedLines[0].route], [7, "cutaneous"]);

  // Annuler, avec un motif : la pharmacie ne la voit plus à servir.
  await mine.locator(`[data-rx="${revised.number}"] button:has-text("Annuler")`).click();
  await doc.locator("dialog input").fill("Doublon de traitement");
  await doc.locator("dialog button.danger").click();
  await mine.locator(`[data-rx="${revised.number}"][data-status=cancelled]`).waitFor();
  await mine.locator("text=Doublon de traitement").waitFor();
  await shot(doc, "20d-ordonnances");

  // Une ordonnance commencée mais pas signée bloque la clôture au lieu d'être perdue.
  await rx.locator("input[aria-label='Chercher un médicament (DCI)']").fill("paracetamol");
  await rx.locator("button.row", { hasText: "Paracétamol" }).first().click();
  await panel.locator('.closing small.why:has-text("Signez l\'ordonnance")').waitFor();
  await rx.locator("button:has-text('Retirer')").click();
  await panel.locator(".closing small.why").waitFor({ state: "detached" });

  // Allergie : classe inconnue du catalogue signalée ; erreur de saisie retirée avec un motif, l'autre reste.
  await doc.fill("input[placeholder='Classe (ex. penicillin)']", `inconnue${suffix}`);
  await doc.locator("[data-unknown-class]").waitFor();
  await doc.fill("input[placeholder='Libellé']", "saisie par erreur");
  await doc.click("details button:has-text('Ajouter')");
  await doc.locator("[data-allergies]:has-text('saisie par erreur')").waitFor();
  const known = doc.locator("[data-allergy-list]");
  await known.locator("summary").click();
  await known.locator("li:has-text('saisie par erreur') button").click();
  await doc.locator("dialog input").fill("Confusion de dossier");
  await doc.locator("dialog button.danger").click();
  await doc
    .locator("[data-allergies]:has-text('saisie par erreur')")
    .waitFor({ state: "detached" });
  await doc.locator("[data-allergies]:has-text('pénicilline')").waitFor();

  // Demande d'analyse : payée à la caisse avant exécution, puis valeur critique avec accusé de réception.
  await doc.click("label:has-text('Glycémie') input");
  await doc.click("button:has-text('Envoyer à la caisse')");
  const sent = await doc.waitForSelector("[role=status]:has-text('envoyée à la caisse')");
  const orderNumber = (await sent.textContent()).match(/O-\d{6}/)[0];
  const inv = await until(
    async () =>
      (await api("dev-cashier", `/api/billing/invoices?status=pending&orderNumber=${orderNumber}`))
        .data.invoices[0],
    "facture de la demande",
  );
  await api("dev-cashier", `/api/billing/invoices/${inv.id}/pay`, {
    method: "POST",
    body: { method: "cash", receivedAmount: 100000 },
    expect: 200,
  });
  const request = await until(
    async () =>
      (await api("dev-lab", `/api/lab/requests?patientId=${patient.id}`)).data.requests[0],
    "demande du laboratoire",
  );
  const sp = (
    await api("dev-lab", `/api/lab/requests/${request.id}/collect`, {
      method: "POST",
      body: { patientScan: await cardPayload(patient.id), specimenType: "Sérum" },
      expect: 201,
    })
  ).data;
  await api("dev-lab", "/api/lab/specimens/receive", {
    method: "POST",
    body: { scan: sp.payload },
    expect: 200,
  });
  await api("dev-lab", `/api/lab/specimens/${sp.id}/results`, {
    method: "POST",
    body: { testCode: "GLY", value: 30 },
    expect: 201,
  });

  const note = doc.locator("[data-notification='critical']");
  await note.waitFor({ timeout: 20000 });
  assert.match(await note.textContent(), /Glycémie = 30/);
  await shot(doc, "21-valeur-critique");
  assert.equal(
    await doc.locator("[data-results]").count(),
    0,
    "le médecin ne voit pas un résultat non validé",
  );
  await api("dev-lab", `/api/lab/specimens/${sp.id}/validate-technical`, {
    method: "POST",
    expect: 200,
  });
  await api("dev-biologist", `/api/lab/specimens/${sp.id}/validate-biological`, {
    method: "POST",
    expect: 200,
  });
  const results = doc.locator("[data-results]");
  await results.waitFor({ timeout: 20000 });
  assert.ok((await results.textContent()).includes("CRITIQUE haut"));
  await note.locator("button:has-text('Accusé de réception')").click();
  await note.waitFor({ state: "detached" });

  // Urgence vitale : le médecin justifie par écrit ; le service d'imagerie reçoit son ticket avant le paiement.
  await doc.click("label:has-text('Radiographie') input");
  await doc.locator("[data-emergency]").check();
  await doc.locator("button:has-text('Envoyer à la caisse')").waitFor();
  assert.equal(
    await doc.locator("button:has-text('Envoyer à la caisse')").isDisabled(),
    true,
    "justification obligatoire",
  );
  await doc
    .locator("label:has-text('Justification écrite obligatoire') textarea")
    .fill("Traumatisme thoracique grave, radiographie immédiate");
  await doc.click("button:has-text('Envoyer à la caisse')");
  const urgent = await doc.waitForSelector("[role=status]:has-text('URGENCE')");
  const urgentNumber = (await urgent.textContent()).match(/O-\d{6}/)[0];
  const urgentOrder = (
    await api("dev-doctor", `/api/service-orders?patientId=${patient.id}`, { expect: 200 })
  ).data.orders.find((o) => o.number === urgentNumber);
  assert.equal(urgentOrder.status, "released", "libérée avant paiement");
  assert.equal(urgentOrder.emergency, true);
  await until(
    async () =>
      (await api("dev-imaging", `/api/imaging/requests?patientId=${patient.id}`)).data.requests
        .length === 1,
    "examen d'imagerie créé sans attendre le paiement",
  );

  // Pièces jointes : refus expliqués avant l'envoi, ajout, ouverture, photo trop lourde réduite, retrait motivé.
  const files = panel.locator("[data-attachments]");
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
  const pick = (name, mimeType, buffer) =>
    files.locator("[data-file-input]").setInputFiles({ name, mimeType, buffer });
  const send = files.locator("[data-send-file]");
  await files.locator("summary").click();
  assert.equal(await send.isDisabled(), true);
  await pick("notes.txt", "text/plain", Buffer.from("texte"));
  await files.locator("small.why:has-text('PNG ou JPEG')").waitFor();
  await pick("gros.pdf", "application/pdf", Buffer.alloc(5 * 1024 * 1024 + 1, 65));
  await files.locator("small.why:has-text('5 Mo au plus')").waitFor();
  assert.equal(await send.isDisabled(), true);

  await pick("radio.png", "image/png", png);
  await files.locator("[data-file-title]").fill("Radio apportée par le patient");
  await send.click();
  await files.locator("li:has-text('Radio apportée par le patient')").waitFor();
  await files.locator("li:has-text('Radio apportée') button:has-text('Ouvrir')").click();
  await doc.locator("dialog img.picture").waitFor();
  assert.equal(await doc.locator("dialog img.picture").evaluate((i) => i.naturalWidth), 1);
  await doc.locator("dialog button:has-text('Fermer')").click();

  // Le même fichier une seconde fois est refusé.
  await files.locator("summary").click();
  await pick("radio.png", "image/png", png);
  await send.click();
  await files.locator("[role=alert]:has-text('déjà joint')").waitFor();

  // Photo de plus de 5 Mo (bruit, donc peu compressible) : réduite puis envoyée.
  const heavy = Buffer.from(
    await doc.evaluate(async () => {
      const c = document.createElement("canvas");
      c.width = 1800;
      c.height = 1400;
      const pen = c.getContext("2d");
      const px = pen.createImageData(c.width, c.height);
      for (let i = 0; i < px.data.length; i += 1)
        px.data[i] = i % 4 === 3 ? 255 : Math.random() * 256;
      pen.putImageData(px, 0, 0);
      return c.toDataURL("image/png").split(",")[1];
    }),
    "base64",
  );
  assert.ok(heavy.length > 5 * 1024 * 1024, "la photo d'essai dépasse la limite");
  await pick("photo.png", "image/png", heavy);
  await send.click();
  await doc.getByText("sa taille a été réduite").waitFor();
  await files.locator("li:has-text('photo.jpg')").waitFor();

  // Un PDF s'ouvre dans un nouvel onglet.
  await files.locator("summary").click();
  await pick("courrier.pdf", "application/pdf", Buffer.from("%PDF-1.4\n%%EOF"));
  await send.click();
  const letter = files.locator("li:has-text('courrier.pdf')");
  await letter.waitFor();
  const [tab] = await Promise.all([
    doc.waitForEvent("popup"),
    letter.locator("button:has-text('Ouvrir')").click(),
  ]);
  await tab.close();

  await letter.locator("button:has-text('Retirer')").click();
  await doc.locator("dialog input").fill("Mauvais patient");
  await doc.locator("dialog button.danger").click();
  await files.locator("li[data-file=voided]:has-text('Mauvais patient')").waitFor();
  assert.equal(
    await files.locator("li[data-file=voided] button").count(),
    0,
    "une pièce retirée ne s'ouvre plus",
  );
  assert.equal(await doc.locator("[data-open-report]").count(), 0, "pas de compte rendu avant");
  await shot(doc, "21-pieces-jointes");

  // Clôture : impossible sans diagnostic (déjà posé ici), puis plus aucune modification.
  await confirmed(
    doc,
    () => panel.locator("button:has-text('Clôturer la consultation')").click(),
    /ne se modifiera plus/,
  );
  await doc.locator("[role=status]:has-text('clôturée')").waitFor();
  await panel.locator("label:has-text('Motif de consultation') textarea[disabled]").waitFor();
  assert.equal(await panel.locator("[data-prescription]").count(), 0);
  const closed = (
    await api("dev-doctor", `/api/encounters/${adm.encounter.id}/consultation`, { expect: 200 })
  ).data;
  assert.equal(closed.status, "closed");
  assert.equal(closed.diagnoses[0].code, "E11");
  await shot(doc, "22-consultation-cloturee");

  // Compte rendu : aperçu puis impression, seulement après la clôture.
  await doc.locator("[data-open-report]").click();
  const report = doc.frameLocator("iframe.report-frame");
  await report.locator("h2:has-text('Compte rendu de consultation')").waitFor();
  const text = await report.locator("body").innerText();
  for (const part of ["Radio apportée par le patient", "photo.jpg", "Amoxicilline", "E11"])
    assert.ok(text.includes(part), `le compte rendu porte « ${part} »`);
  assert.ok(!text.includes("courrier.pdf"), "la pièce retirée n'y figure pas");
  await doc.locator("iframe.report-frame").evaluate((f) => {
    f.contentWindow.print = () => (globalThis.printed = true);
  });
  await doc.locator("[data-print-report]").click();
  assert.equal(await doc.evaluate(() => globalThis.printed), true);
  await shot(doc, "23-compte-rendu");
  await doc.locator("dialog button:has-text('Fermer')").click();

  // Un résultat reçu après la clôture se joint encore.
  await files.locator("summary").click();
  await pick("resultat.pdf", "application/pdf", Buffer.from("%PDF-1.4 tard\n%%EOF"));
  await send.click();
  await files.locator("li:has-text('resultat.pdf')").waitFor();

  // Documents du patient, toutes consultations confondues.
  await doc.locator("[data-documents] > summary").click();
  await doc.locator("[data-documents] [data-report]").waitFor();
  await doc.locator("[data-documents] li:has-text('resultat.pdf')").waitFor();
  await shot(doc, "24-documents");
  await doc.context().close();

  // Plus tard, sur téléphone et en arabe : le patient a quitté la file, ses documents se retrouvent par son nom.
  const ar = await login(browser, "dev-doctor", "ar", { width: 375, height: 800 });
  assert.equal(await ar.locator("button.row", { hasText: `Essai${suffix}` }).count(), 0);
  const find = ar.locator("[data-find-documents]");
  await find.locator("summary").click();
  await find.locator("input").fill(`Essai${suffix}`);
  await find.locator("button.row", { hasText: `Essai${suffix}` }).click();
  await ar.locator("dialog [data-report] button").waitFor();
  await ar.locator("dialog li:has-text('Radio apportée')").waitFor();
  await shot(ar, "25-documents-ar");
  await ar.locator("dialog [data-report] button").click();
  await ar.frameLocator("iframe.report-frame").locator("h2:has-text('تقرير الاستشارة')").waitFor();
  assert.ok(
    await ar.evaluate(() => document.documentElement.scrollWidth <= globalThis.innerWidth),
    "pas de défilement horizontal",
  );
  await shot(ar, "26-compte-rendu-ar");
  // Fermer le compte rendu ramène à la liste, sans la fermer.
  await ar.keyboard.press("Escape");
  await ar.locator("iframe.report-frame").waitFor({ state: "detached" });
  assert.equal(await ar.locator("dialog [data-report]").count(), 1);

  // Ordonnances hors consultation : on révise, mais renouveler demande une consultation ouverte.
  const arRx = ar.locator("dialog [data-patient-rx]");
  await arRx.locator("summary").click();
  const live = arRx.locator(`[data-rx="${full.number}"]`);
  await live.waitFor();
  assert.equal(await live.locator("button:has-text('تجديد')").isDisabled(), true);
  assert.equal(await live.locator("button:has-text('مراجعة')").isDisabled(), false);
  await live.scrollIntoViewIfNeeded();
  await shot(ar, "27-ordonnances-ar");
  await live.locator("button:has-text('مراجعة')").click();
  await ar.locator("[data-revise]").waitFor();
  assert.ok(
    await ar.evaluate(() => document.documentElement.scrollWidth <= globalThis.innerWidth),
    "pas de défilement horizontal",
  );
  await shot(ar, "28-revision-ar");

  console.log("OK : consultation du médecin vérifiée dans le navigateur.");
} finally {
  await browser.close();
}
