// Suivi complet d'un hospitalisé, dans un vrai navigateur : tournée (personne occupée non planifiable), note du médecin,
// prescription, prises déduites du stock, feuille de soins et correction, stérilisation, opération et son matériel déduit
// du stock, rééducation, changement de lit, compte rendu signé et imprimé ; puis les refus de double affectation.
import assert from "node:assert/strict";
import { api, chromium, confirmed, importCatalogs, login, payPending, shot } from "./lib.mjs";

const suffix = String(Date.now()).slice(-6);
const local = (min) => new Date(Date.now() + (180 + min) * 60_000).toISOString();
const today = local(0).slice(0, 10);
const time = (min) => local(min).slice(11, 16);
const at = (min) => `${local(min).slice(0, 16)}:00+03:00`;
assert.equal(local(8).slice(0, 10), today, "ne pas lancer à cheval sur minuit (heure de Djibouti)");

/* ------------------------------------------------ préparation : comptes rattachés, patient au lit, stock */
await importCatalogs();
await api("dev-cashier", "/api/billing/cash-sessions/open", { method: "POST" });
const me = {};
for (const [user, category, family] of [
  ["dev-doctor", "physician", "Medecin"],
  ["dev-doctor2", "physician", "Chirurgien"],
  ["dev-nurse", "nurse", "Infirmier"],
  ["dev-imaging", "care_assistant", "Kine"],
]) {
  const { id } = (await api(user, "/api/me", { expect: 200 })).data;
  // Une fiche à soi : celle qu'un autre scénario a rattachée peut avoir un congé ou une garde.
  const all = (await api("dev-hr", "/api/staff", { expect: 200 })).data.staff;
  const mine = all.find((m) => m.name === `Essai ${family}`);
  const linked = all.find((m) => m.userId === id);
  if (!mine || mine.id !== linked?.id) {
    if (linked)
      await api("dev-hr", `/api/staff/${linked.id}/unlink`, { method: "POST", expect: 200 });
    const target =
      mine ??
      (
        await api("dev-hr", "/api/staff", {
          method: "POST",
          body: {
            givenName: "Essai",
            familyName: family,
            category,
            jobTitle: "Essai",
            departmentCode: "HOSP",
            hiredOn: "2020-01-15",
          },
          expect: 201,
        })
      ).data;
    await api("dev-hr", `/api/staff/${target.id}/link`, {
      method: "POST",
      body: { userId: id },
      expect: 200,
    });
  }
  me[user] = { id };
}
// Noms du registre : un autre scénario peut avoir rattaché ces comptes à d'autres fiches.
const { staff } = (
  await api(
    "dev-doctor",
    `/api/staff/availability?${new URLSearchParams({ kind: "round", department: "HOSP", from: at(0), to: at(5) })}`,
    { expect: 200 },
  )
).data;
for (const who of Object.values(me)) {
  who.name = staff.find((m) => m.userId === who.id)?.name;
  assert.ok(who.name, "chaque compte de soin a une fiche active");
}
// Rejouable : ce qu'une exécution précédente a laissé en cours est annulé.
for (const r of (await api("dev-doctor", `/api/rounds?date=${today}`)).data.rounds)
  if (r.status === "planned")
    await api("dev-doctor", `/api/rounds/${r.id}/cancel`, {
      method: "POST",
      body: { reason: "Remise en état du test" },
      expect: 200,
    });
for (const o of (await api("dev-doctor", `/api/theatre/operations?date=${today}`)).data.operations)
  if (o.status === "scheduled")
    await api("dev-doctor", `/api/theatre/operations/${o.id}/postpone`, {
      method: "POST",
      body: { reason: "Remise en état du test" },
      expect: 200,
    });

const patient = (
  await api("dev-reception", "/api/patients", {
    method: "POST",
    body: {
      givenName: "Suivi",
      familyName: `Essai${suffix}`,
      sex: "male",
      birthDate: "1981-03-04",
      phone: `0077${suffix}5`,
      confirmNotDuplicate: true,
    },
    expect: 201,
  })
).data;
const admission = (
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
/** Les factures arrivent par événement : on encaisse jusqu'à ce que la condition soit vraie. */
const payUntil = async (what, done) => {
  for (let i = 0; i < 40; i += 1) {
    await payPending(patient.id);
    const v = await done();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`délai dépassé : ${what}`);
};
await payPending(patient.id);
const free = (await api("dev-nurse", "/api/beds")).data.beds.filter((b) => b.active && !b.occupied);
const [bed] = free;
const other = free.find((b) => b.code !== bed?.code);
assert.ok(bed && other, "il faut deux lits libres");
const stay = (
  await api("dev-doctor", "/api/stays", {
    method: "POST",
    body: {
      patientId: patient.id,
      encounterId: admission.encounter.id,
      items: [{ actCode: "HOSP-1J", quantity: 1 }],
    },
    expect: 201,
  })
).data;
await payUntil(
  "entrée au lit",
  async () =>
    (
      await api("dev-nurse", `/api/stays/${stay.id}/admit`, {
        method: "POST",
        body: { bedCode: bed.code },
      })
    ).status === 200,
);
for (const [user, depot, itemCode] of [
  ["dev-pharmacy", "HOSP", "AMO-500"],
  ["dev-storekeeper", "BLOC", "COMPRESSE"],
])
  await api(user, "/api/stock/receipts", {
    method: "POST",
    body: {
      depot,
      lines: [{ itemCode, lotNumber: `E-${suffix}`, expiresOn: "2029-12-31", quantity: 20 }],
    },
    expect: 201,
  });
const inStock = async (depot, code) =>
  (await api("dev-storekeeper", `/api/stock/levels?depot=${depot}`)).data.lots
    .filter((l) => l.itemCode === code)
    .reduce((n, l) => n + Number(l.quantity), 0);
const stock = { amo: await inStock("HOSP", "AMO-500"), gauze: await inStock("BLOC", "COMPRESSE") };

/* ------------------------------------------------ outils d'écran */
const go = (page, name) =>
  page.click(`nav[aria-label='principal'] button:has-text('${name}')`, { timeout: 8000 });
const openStay = async (page) => {
  await go(page, "Hospitalisation");
  await page.click("[data-tab='stays']");
  await page.locator(`[data-stay='${stay.number}']`).click();
  await page.locator(`[data-stay-panel='${stay.number}']`).waitFor();
};
const period = async (box, from, to) => {
  await box.locator("input[type=date]").first().fill(local(from).slice(0, 10));
  await box.locator("[data-time]").nth(0).fill(time(from));
  await box.locator("[data-time]").nth(1).fill(time(to));
};
/** Champ dont l'intitulé commence par ce texte (les choix d'une liste comptent aussi comme texte). */
const field = (box, label) => box.locator("label").filter({ hasText: new RegExp(`^${label}`) });
const pick = async (box, label, name) => {
  const select = field(box, label).locator("select");
  const option = select.locator("option:not([disabled])", { hasText: name });
  await option.first().waitFor({ state: "attached" });
  await select.selectOption(await option.first().getAttribute("value"));
};
const reason = async (scope, button, text) => {
  await scope.locator(`button:has-text("${button}")`).first().click();
  await scope.locator(".reason-box input").fill(text);
  await scope.locator(".reason-box button.primary").click();
};

const browser = await chromium.launch();
const errors = [];
const open = async (user, ...rest) => {
  const page = await login(browser, user, ...rest);
  page.on("pageerror", (e) => errors.push(`${user} : ${e.message}`));
  page.setDefaultTimeout(8000);
  // Le message de réussite recouvre un instant le bas de la page : on le ferme, comme le ferait la personne.
  const toast = page.locator(".toast button").first();
  await page.addLocatorHandler(toast, () => toast.click({ timeout: 1000 }).catch(() => {}));
  return page;
};
try {
  const doc = await open("dev-doctor");
  const nurse = await open("dev-nurse");
  const surgeon = await open("dev-doctor2");

  /* ------------------------------------------------ tournée */
  await go(doc, "Hospitalisation");
  await doc.click("[data-tab='rounds']");
  await doc.click("[data-new-round]");
  const form = doc.locator("[data-round-form]");
  assert.ok(await form.locator("[data-save-round]").isDisabled(), "rien n'est encore choisi");
  await form.locator("select").first().selectOption(bed.ward);
  await period(form, 0, 60);
  await pick(form, "Médecin", me["dev-doctor"].name);
  await pick(form, "Infirmier", me["dev-nurse"].name);
  await shot(doc, "suivi-1-tournee");
  await form.locator("[data-save-round]").click();
  const round = doc.locator("[data-round-panel='planned']");
  await round.waitFor();
  await doc.locator("[data-round='planned'] [data-phase='running']").first().waitFor();

  // Le médecin en tournée n'est plus planifiable ailleurs : liste grisée, et la base refuse aussi l'appel direct.
  await doc.click("[data-new-round]");
  await form.locator("select").first().selectOption(bed.ward);
  await period(form, 10, 40);
  const busy = field(form, "Médecin").locator("option[disabled]", {
    hasText: me["dev-doctor"].name,
  });
  await busy.waitFor({ state: "attached" });
  assert.match(await busy.textContent(), /—/, "l'écran dit par quoi la personne est prise");
  await shot(doc, "suivi-2-occupe");
  const twice = await api("dev-doctor", "/api/rounds", {
    method: "POST",
    body: { ward: bed.ward, doctorId: me["dev-doctor"].id, startsAt: at(10), endsAt: at(40) },
  });
  assert.equal(twice.status, 409);
  assert.equal(twice.data.error.code, "staff_busy", JSON.stringify(twice.data));
  await form.locator("button:has-text('Annuler')").click();

  // Visite : la note écrite en tournée marque le patient comme vu.
  await doc.locator("[data-round='planned']").first().click();
  const row = round.locator("[data-round-patient]", { hasText: `Essai${suffix}` });
  await row.locator("[data-visit]").click();
  await row.locator("[data-note-text]").fill("État stable, afébrile.");
  await row.locator("[data-save-note]").click();
  await doc.locator("[data-round-patient='seen']", { hasText: `Essai${suffix}` }).waitFor();

  /* ------------------------------------------------ prescription du médecin */
  await row.locator("[data-open-stay]").click();
  await doc.locator(`[data-stay-panel='${stay.number}']`).waitFor();
  await doc.click("[data-tab='notes']");
  await doc.locator("[data-note='valid']", { hasText: "écrite en tournée" }).waitFor();
  await doc.click("[data-tab='treatments']");
  const rx = doc.locator("[data-prescribe]");
  await doc.click("[data-open-prescribe]");
  await rx.locator(".search input").fill("Amoxi");
  await rx.locator("[data-drug='AMO-500']").click();
  await rx.locator("label", { hasText: "Unités par prise" }).locator("input").fill("2");
  await rx.locator("[data-times]").fill(`${time(3)}, 23:59`);
  await rx.locator("[data-send-treatment]").click();
  await doc.locator("[data-treatment='active']", { hasText: "Amoxicilline" }).waitFor();
  await rx.waitFor({ state: "detached" }); // signée : le formulaire se referme sur les traitements en cours
  await doc.click("[data-open-prescribe]");
  await field(rx, "Soin").first().click();
  await rx.locator("[data-care]").fill("Pansement à refaire");
  await rx.locator("[data-as-needed]").check();
  await rx.locator("[data-send-treatment]").click();
  await doc.locator("[data-treatment='active']", { hasText: "Pansement" }).waitFor();
  await shot(doc, "suivi-3-prescriptions");

  /* ------------------------------------------------ infirmier : prises et feuille de soins */
  await openStay(nurse);
  await nurse.click("[data-tab='treatments']");
  await nurse.click("[data-tab='today']");
  const dose = nurse.locator("[data-dose='todo']", { hasText: "Amoxicilline" }).first();
  await dose.locator("[data-give]").click();
  await nurse.locator("[data-dose='given']", { hasText: "Amoxicilline" }).waitFor();
  assert.equal(await inStock("HOSP", "AMO-500"), stock.amo - 2, "2 unités sorties du stock");
  await reason(
    nurse.locator("[data-dose='todo']", { hasText: "Amoxicilline" }),
    "Non donné",
    "Patient à jeun",
  ).catch((e) => assert.fail(`prise non donnée : ${e.message}`));
  await nurse.locator("[data-dose='withheld']").waitFor();
  assert.equal(
    await inStock("HOSP", "AMO-500"),
    stock.amo - 2,
    "une prise non donnée ne sort rien",
  );
  await nurse.locator("[data-dose='as-needed'] [data-give]").click();
  await nurse.locator("[data-dose='as-needed'] .dose-done").waitFor();
  await shot(nurse, "suivi-4-prises");

  await nurse.click("[data-tab='nursing']");
  const sheet = nurse.locator("[data-nursing]");
  assert.ok(await sheet.locator("[data-save-nursing]").isDisabled());
  await sheet.locator("[data-vital='temperature']").fill("37,2");
  await sheet.locator("[data-vital='pulse']").fill("78");
  await sheet.locator("[data-nursing-note]").fill("Patient calme.");
  await sheet.locator("[data-save-nursing]").click();
  await sheet.locator("[data-record='valid']", { hasText: "37.2" }).waitFor();
  await sheet.locator("[data-record='valid'] button:has-text('Corriger')").click();
  await sheet.locator("[data-vital='temperature']").fill("37,8");
  await sheet
    .locator("label", { hasText: "Motif de la correction" })
    .locator("input")
    .fill("Erreur de lecture");
  await sheet.locator("[data-save-nursing]").click();
  await sheet.locator("[data-record='corrected']", { hasText: "37.2" }).waitFor();
  await sheet.locator("[data-record='valid']", { hasText: "37.8" }).waitFor();
  // Une valeur inhabituelle se confirme avant d'être enregistrée ; deux relevés suffisent pour tracer la courbe.
  await sheet.locator("[data-vital='temperature']").fill("41,9");
  for (const [kind, value] of [
    ["pulse", "92"],
    ["systolic", "120"],
    ["diastolic", "80"],
    ["spo2", "98"],
    ["weight", "70"],
    ["height", "172"],
  ])
    await sheet.locator(`[data-vital='${kind}']`).fill(value);
  // L'heure se tape sans les deux-points ; une heure impossible bloque l'enregistrement.
  await sheet.locator("[data-time]").fill("2561");
  await sheet.locator("text=Écrivez l'heure sur 24 heures").waitFor();
  await sheet.locator("[data-time]").fill("");
  await sheet.locator("[data-save-nursing]").click();
  await sheet.locator("button:has-text('Valeur inhabituelle')").click();
  await sheet.locator("[data-record='valid']", { hasText: "Inhabituelle, confirmée" }).waitFor();
  await sheet.locator("[data-record='valid']", { hasText: "120/80" }).waitFor();
  await sheet.locator(".trend .trend-value", { hasText: "41.9" }).waitFor(); // le dernier relevé
  await shot(nurse, "suivi-5-feuille");

  /* ------------------------------------------------ changement de lit */
  await nurse.click("[data-tab='file']");
  await nurse.locator("[data-move-bed] select").selectOption(other.code);
  await reason(nurse.locator("[data-move-bed]"), "Changer de lit", "Rapprochement du poste");
  await nurse.locator("[data-moves]", { hasText: other.code }).waitFor();

  /* ------------------------------------------------ stérilisation */
  const tray = `PL-${suffix}`;
  await go(nurse, "Stérilisation");
  const add = nurse.locator("[data-new-tray]");
  await add.locator("input").nth(0).fill(tray);
  await add.locator("input").nth(1).fill("Plateau d'essai");
  await add.locator("input").nth(2).fill("صينية تجريبية");
  await add.locator("button").click();
  await nurse.locator(`[data-tray='${tray}'][data-tray-status='dirty']`).waitFor();

  /* ------------------------------------------------ opération : programme refusé avec un plateau non stérile */
  await api("dev-doctor", `/api/stays/${stay.id}/orders`, {
    method: "POST",
    body: { items: [{ actCode: "CHIR-APPEN", quantity: 1 }] },
    expect: 201,
  });
  const operation = await payUntil(
    "opération payée",
    async () =>
      (await api("dev-doctor", `/api/theatre/operations?patientId=${patient.id}`)).data
        .operations[0],
  );
  await go(surgeon, "Bloc opératoire");
  await surgeon.locator("[data-operation='to_schedule']", { hasText: operation.number }).click();
  const plan = surgeon.locator("[data-schedule]");
  await plan.locator("select").first().selectOption({ index: 1 });
  await period(plan, 0, 90);
  await pick(plan, "Chirurgien", me["dev-doctor2"].name);
  // Le médecin et l'infirmier sont en tournée : ils ne peuvent pas entrer dans l'équipe.
  await field(plan, "Anesthésiste")
    .locator("option[disabled]", { hasText: me["dev-doctor"].name })
    .waitFor({ state: "attached" });
  await go(doc, "Hospitalisation");
  await doc.click("[data-tab='rounds']");
  await doc.locator("[data-round='planned']").first().click();
  await round.locator("[data-round-patient]").first().waitFor();
  const left = await round.locator("[data-round-patient='unseen']").count();
  if (left > 0) await reason(round, "Terminer la tournée", "Autres patients vus hier soir");
  else await round.locator("[data-finish-round]").click();
  await doc.locator("[data-round-panel='done']").waitFor();
  // Tournée terminée : les deux redeviennent libres (la disponibilité se relit quand la période change).
  await period(plan, 1, 90);
  await pick(plan, "Anesthésiste", me["dev-doctor"].name);
  await pick(plan, "Instrumentiste", me["dev-nurse"].name);
  await plan.locator("label", { hasText: tray }).locator("input").check();
  await plan.locator("[data-tray-warning]", { hasText: tray }).waitFor();
  await shot(surgeon, "suivi-6-programme");
  await plan.locator("[data-save-schedule]").click();
  const op = surgeon.locator("[data-operation-panel]");
  await surgeon.locator("[data-operation-panel='scheduled']").waitFor();
  const part = (name) => op.locator(`[data-tab='${name}']`).click();
  await part("checks");
  const start = op.locator("[data-start]");
  assert.ok(await start.isDisabled(), "plateau non stérile : l'opération ne démarre pas");

  // Cycle de stérilisation lancé puis contrôlé par l'infirmier.
  await nurse.click("[data-tab='cycles']");
  await nurse.click("[data-new-cycle]");
  const cycle = nurse.locator("[data-cycle-form]");
  await cycle.locator("input").nth(0).fill("Autoclave 1");
  await cycle.locator("input").nth(1).fill("Programme d'essai");
  await cycle.locator("label", { hasText: tray }).locator("input").check();
  await cycle.locator("[data-start-cycle]").click();
  const end = nurse.locator("[data-finish-cycle]");
  await end.waitFor();
  await end.locator("select").nth(0).selectOption("ok");
  await end.locator("select").nth(1).selectOption("ok");
  await end.locator("select").nth(2).selectOption("not_done");
  await end.locator("input[type=date]").fill("2029-12-31");
  await end.locator("button.primary").click();
  await nurse.locator("[data-cycle-panel='released']").waitFor();

  for (const phase of ["sign_in", "time_out"]) {
    const list = op.locator(`[data-checklist='${phase}']`);
    for (const box of await list.locator("input[type=checkbox]").all()) await box.check();
    await list.locator("button").click();
    await list.locator("text=Signé par").waitFor();
  }
  await surgeon.waitForFunction(() => !document.querySelector("[data-start]")?.disabled, null, {
    timeout: 15_000,
  });
  await confirmed(surgeon, () => start.click(), /Démarrer/);
  await surgeon.locator("[data-operation-panel='in_progress']").waitFor();

  await part("materials");
  const used = op.locator("[data-materials]");
  const addItem = async (quantity) => {
    await used.locator(".search input").fill("COMPRESSE");
    await used.locator("[data-item='COMPRESSE']").click();
    await used.locator("input[inputmode=numeric]").fill(String(quantity));
    const before = await used.locator("[data-material]").count();
    await used.locator("[data-add-material]").click();
    await used.locator("[data-material]").nth(before).waitFor();
  };
  await addItem(5);
  assert.equal(await inStock("BLOC", "COMPRESSE"), stock.gauze - 5, "matériel sorti du stock");
  await addItem(3);
  await reason(used.locator("[data-material='used']").nth(1), "Annuler la ligne", "Non ouvert");
  await used.locator("[data-material='voided']").waitFor();
  assert.equal(
    await inStock("BLOC", "COMPRESSE"),
    stock.gauze - 5,
    "ligne annulée remise en stock",
  );
  await shot(surgeon, "suivi-7-operation");

  await part("checks");
  const out = op.locator("[data-checklist='sign_out']");
  for (const box of await out.locator("input[type=checkbox]").all()) await box.check();
  await out.locator("button").click();
  await out.locator("text=Signé par").waitFor();
  assert.ok(await op.locator("[data-finish]").isDisabled(), "le matériel doit être relu");
  await op.locator("[data-reviewed]").check();
  await op.locator("[data-finish]").click();
  await surgeon.locator("[data-operation-panel='done']").waitFor();
  const report = op.locator("[data-report='surgery']");
  await report.locator("textarea").fill("Intervention d'essai sans incident.");
  await confirmed(surgeon, () => report.locator("button.primary").click(), /Signer/);
  await report.locator("button:has-text('Imprimer')").waitFor();
  assert.equal(await op.locator("[data-report='anaesthesia'] textarea").count(), 0);
  // Le cycle garde la trace du patient opéré ; le plateau est de nouveau à stériliser.
  await nurse.click("[data-tab='trays']");
  await nurse.locator(`[data-tray='${tray}'][data-tray-status='dirty']`).waitFor();
  await nurse.click("[data-tab='cycles']");
  await nurse.locator("[data-cycle='released']").first().click();
  await nurse.locator("[data-uses]", { hasText: operation.number }).waitFor();

  /* ------------------------------------------------ rééducation */
  await openStay(doc);
  // Les actes sont signés du nom de l'agent, pas de son identifiant de connexion.
  await doc.click("[data-tab='nursing']");
  await doc.locator("[data-record='valid']", { hasText: me["dev-nurse"].name }).first().waitFor();
  await doc.click("[data-tab='operations']");
  await doc.locator("[data-stay-operations]", { hasText: operation.number }).waitFor();
  await doc.click("[data-tab='rehab']");
  const rehab = doc.locator("[data-rehab]");
  await rehab.locator("select").first().selectOption("REEDU-SEANCE");
  await rehab.locator("input[inputmode=numeric]").fill("2");
  await rehab.locator("textarea").fill("Reprise de la marche");
  await rehab.locator("[data-new-rehab]").click();
  await rehab.locator("[data-program='active']").waitFor();
  await openStay(nurse);
  await nurse.click("[data-tab='rehab']");
  await payUntil("rééducation payée", async () =>
    (await api("dev-nurse", `/api/stays/${stay.id}/rehab`)).data.programs.every(
      (p) => p.orderStatus !== "awaiting_payment",
    ),
  );
  const session = nurse.locator("[data-plan-session]");
  await session.waitFor({ timeout: 15_000 });
  await period(session, 0, 30);
  // Médecins et infirmier sortent de tournée ou du bloc à cette minute même : une quatrième personne fait la séance.
  await pick(session, "Soignant", me["dev-imaging"].name);
  await session.locator("button.primary").click();
  await nurse.locator("[data-session='planned']").waitFor();
  await reason(nurse.locator("[data-session='planned']"), "Séance faite", "Quelques pas");
  await nurse.locator("[data-session='done']").waitFor();
  await shot(nurse, "suivi-8-reeducation");

  /* ------------------------------------------------ résultats et compte rendu */
  await doc.click("[data-tab='results']");
  await doc.click("[data-tab='summary']");
  const cr = doc.locator("[data-summary]");
  assert.ok(await cr.locator("[data-sign-summary]").isDisabled());
  await cr.locator("[data-summary-field='course']").fill("Opéré, suites simples.");
  await cr.locator("[data-summary-field='conditionAtExit']").fill("Bon état.");
  await cr.locator(".search input").fill("J06");
  await cr.locator("[data-diagnosis='J06']").click();
  await cr.locator("select").selectOption("home");
  await cr.locator("[data-save-summary]").click();
  // Enregistré : plus rien à sauver, et le serveur rend le brouillon.
  await cr.locator("[data-save-summary][disabled]").waitFor();
  const { summary } = (await api("dev-doctor", `/api/stays/${stay.id}/summary`)).data;
  assert.equal(summary.status, "draft");
  assert.equal(summary.outcome, "home");
  await confirmed(doc, () => cr.locator("[data-sign-summary]").click(), /Signer/);
  await doc.locator("[data-summary='signed']").waitFor();
  const [printed] = await Promise.all([
    doc.context().waitForEvent("page"),
    doc.locator("[data-print-summary]").click(),
  ]);
  await printed.waitForLoadState();
  assert.match(await printed.locator("body").innerText(), /suites simples/);
  await printed.close();
  await shot(doc, "suivi-9-compte-rendu");

  /* ------------------------------------------------ planning commun et espace personnel */
  // Tournée de demain matin (409 : déjà prévue par une exécution précédente).
  const tomorrow = local(1440).slice(0, 10);
  const next = await api("dev-doctor", "/api/rounds", {
    method: "POST",
    body: {
      ward: bed.ward,
      doctorId: me["dev-doctor"].id,
      startsAt: `${tomorrow}T08:00:00+03:00`,
      endsAt: `${tomorrow}T09:00:00+03:00`,
    },
  });
  assert.ok([201, 409].includes(next.status), JSON.stringify(next.data));
  const hr = await open("dev-hr");
  await go(hr, "Personnel");
  await hr.click("[data-tab='planning']");
  await hr.locator(".day-picker button").last().click();
  await hr.locator("[data-planning='all'] [data-person]").first().waitFor();
  assert.doesNotMatch(await hr.locator("[data-planning]").innerText(), new RegExp(suffix));
  await shot(hr, "suivi-10-planning");
  await go(nurse, "Mon espace");
  await nurse.locator("[data-planning='mine']").waitFor();

  /* ------------------------------------------------ réglages du bloc */
  const admin = await open("dev-admin");
  await go(admin, "Catalogues");
  await admin.click("[data-tab='theatre']");
  await admin.locator("[data-theatre-settings] [data-check-item]").first().waitFor();
  await shot(admin, "suivi-11-reglages");

  /* ------------------------------------------------ arabe, téléphone */
  const ar = await open("dev-doctor", "ar", { width: 360, height: 740 });
  assert.equal(await ar.locator("html").getAttribute("dir"), "rtl");
  await ar.click("nav[aria-label='principal'] button:has-text('غرفة العمليات')");
  await ar.locator("[data-operation]").first().click();
  await ar.locator("[data-operation-panel]").waitFor();
  await shot(ar, "suivi-12-arabe");

  assert.deepEqual(errors, []);
  console.log(
    "OK : tournée, prescriptions, prises et stock, feuille de soins, lit, stérilisation, opération, rééducation, compte rendu, planning.",
  );
} catch (e) {
  // Ce que chaque personne avait à l'écran au moment de l'échec.
  let n = 0;
  for (const c of browser.contexts())
    for (const page of c.pages()) await shot(page, `echec-${(n += 1)}`).catch(() => {});
  throw e;
} finally {
  await browser.close();
}
