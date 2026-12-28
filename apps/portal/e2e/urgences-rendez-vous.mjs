/* global window, innerWidth, URL */
// Urgences et rendez-vous dans un vrai navigateur : agenda d'un médecin (semaine, absence), rendez-vous pris, reporté,
// annulé, liste d'attente ; personne non identifiée, tri, box, relevés, décisions (rendez-vous, lit, bloc, transfert, départ,
// décès), annulation d'une décision, registre ; rattachement d'identité, file d'attente et écran d'appel ; arabe et téléphone.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { api, chromium, confirmed, importCatalogs, login, shot, settled } from "./lib.mjs";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const suffix = String(Date.now()).slice(-6);
const localDay = (days) =>
  new Date(Date.now() + 3 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
/** Prochain dimanche (jour ouvré à Djibouti), au moins demain. */
let day = localDay(1);
for (let i = 2; new Date(`${day}T00:00:00Z`).getUTCDay() !== 0; i += 1) day = localDay(i);

await importCatalogs();
await api("dev-doctor", "/api/me", { expect: 200 }); // un compte est connu du portail après sa première connexion
// Le bloc n'existe pas sur une base neuve ; 409 = déjà créé par un passage précédent.
const bloc = await api("dev-admin", "/api/catalog/departments", {
  method: "POST",
  body: { code: "BLOC", nameFr: "Bloc opératoire", nameAr: "غرفة العمليات" },
});
assert.ok([200, 201, 409].includes(bloc.status), `service BLOC : ${bloc.status}`);
const acts = await api("dev-admin", "/api/catalog/acts/import", {
  method: "POST",
  csv: "code,libelle_fr,libelle_ar,tarif_fdj,service,categorie,responsable,date_maj\nURG-ACC,Consultation aux urgences,استشارة الطوارئ,3000,URG,consultation,Test,2026-11-01\nBLOC-ESSAI,Intervention d'essai,عملية تجريبية,50000,BLOC,autre,Test,2026-11-01\nHOSP-1J,Nuit d'hospitalisation,ليلة,4000,HOSP,hospitalisation,Test,2026-11-01\n",
  expect: 200,
});
assert.deepEqual(acts.data.rejected, [], "actes d'essai refusés");

const newPatient = async (givenName) =>
  (
    await api("dev-reception", "/api/patients", {
      method: "POST",
      body: {
        givenName,
        familyName: `Essai${suffix}`,
        sex: "male",
        birthDate: "1985-03-02",
        phone: `0077${suffix}`,
        confirmNotDuplicate: true,
      },
      expect: 201,
    })
  ).data;
const waiting = await newPatient("Warsame");

// Rejouable : les rendez-vous, l'attente et les patients laissés par un passage précédent sont soldés par les voies normales.
for (const a of (await api("dev-reception", `/api/appointments?date=${day}&status=booked`)).data
  .appointments)
  await api("dev-reception", `/api/appointments/${a.id}/cancel`, {
    method: "POST",
    body: { reason: "Nouvel essai" },
    expect: 200,
  });
for (const w of (await api("dev-reception", "/api/waitlist?department=CONS")).data.waitlist)
  await api("dev-reception", `/api/waitlist/${w.id}/cancel`, {
    method: "POST",
    body: { reason: "Nouvel essai" },
  });
for (const p of (await api("dev-doctor", "/api/emergency/board")).data.patients)
  if (!p.decision)
    await api("dev-doctor", `/api/emergency/visits/${p.encounterId}/decisions`, {
      method: "POST",
      body: { outcome: "left" },
      expect: 201,
    });

const browser = await chromium.launch();
const errors = [];
const watch = (page) => {
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(`script : ${e.message}`));
  page.on("response", (r) => {
    if (r.status() >= 500) errors.push(`${r.status()} ${r.url()}`);
  });
};
const go = (page, name) =>
  page.locator("nav[aria-label='principal']").getByText(name, { exact: true }).click();
const tab = (page, text) =>
  page.locator("main .subtabs button").getByText(text, { exact: true }).click();
const notice = (page, text) => page.getByText(text).first().waitFor();
const pick = async (scope, q) => {
  await scope.locator("[data-patient-search] input").first().fill(q);
  await scope.locator("[data-patient-search] button.row").first().click();
};
const clean = async (page, what) => {
  await page.waitForFunction(() => !document.querySelector("main .skeleton"));
  if (!(await page.evaluate(() => Boolean(window.axe)))) await page.addScriptTag({ path: axePath });
  await settled(page);
  const bad = await page.evaluate(async () => {
    const r = await window.axe.run("main", { runOnly: ["wcag2a", "wcag2aa", "wcag21aa"] });
    return r.violations.map((v) => `${v.id} : ${v.nodes[0]?.html.slice(0, 160)}`);
  });
  assert.deepEqual(bad, [], `accessibilité ${what}`);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(wide <= 0, `${what} déborde de ${wide} px`);
  assert.doesNotMatch(
    await page.locator("main").innerText(),
    /\b(emer|appt|agenda|sched|eset|display|queue|reception|why)\.[a-z]/,
    `texte manquant ${what}`,
  );
};

try {
  /* ------------------------------------------------------------ agenda du médecin */
  const admin = await login(browser, "dev-admin");
  watch(admin);
  await go(admin, "Agendas");
  await admin.locator("[data-add-practitioner]").waitFor();
  const { data } = await api("dev-admin", "/api/schedule/practitioners");
  const users = (await api("dev-admin", "/api/admin/users?status=active")).data.users;
  const doctor = users.find((u) => u.username === "dev-doctor");
  if (data.practitioners.some((p) => p.id === doctor.id)) {
    await admin.locator(`[data-practitioner-row="${doctor.id}"]`).click();
  } else {
    await admin.locator("[data-add-practitioner]").click();
    await admin.locator("[data-account]").selectOption(doctor.id);
    await admin.locator("[data-name]").fill("Dr Essai");
    await admin.locator("[data-department]").selectOption("CONS");
    await admin.locator("[data-save-identity]").click();
    await admin.locator("[data-week]").waitFor();
  }
  const doctorName = (
    await api("dev-admin", "/api/schedule/practitioners")
  ).data.practitioners.find((p) => p.id === doctor.id).displayName;
  const sunday = admin.locator('[data-weekday="7"]');
  for (const b of await sunday.getByText("Retirer", { exact: true }).all()) await b.click();
  await sunday.locator("[data-add-range]").click();
  assert.ok(await admin.locator("[data-save-week]").isDisabled());
  await sunday.locator('input[type="time"]').nth(0).fill("08:00");
  await sunday.locator('input[type="time"]').nth(1).fill("11:00");
  await admin.locator("[data-save-week]").click();
  await notice(admin, "Semaine enregistrée.");
  await clean(admin, "agendas");
  await shot(admin, "agendas");

  /* ------------------------------------------------------------ rendez-vous */
  const desk = await login(browser, "dev-reception");
  watch(desk);
  await go(desk, "Rendez-vous");
  const dayTab = desk.locator("[data-tab-day]");
  await dayTab.locator("[data-practitioner]").selectOption(doctor.id);
  await dayTab.locator("[data-day]").fill(day);
  const free = dayTab.locator('[data-slot="free"] button');
  await free.first().waitFor();
  const before = await free.count();
  await free.first().click();
  await pick(desk.locator("[data-booking]"), waiting.identifier);
  // Un autre poste prend le créneau entre-temps : le refus est clair et le patient reste choisi.
  const slots = (
    await api("dev-reception", `/api/schedule/practitioners/${doctor.id}/slots?date=${day}`)
  ).data.slots.filter((s) => s.status === "free");
  const other = await newPatient("Robleh");
  await api("dev-reception", "/api/appointments", {
    method: "POST",
    body: { patientId: other.id, practitionerId: doctor.id, startsAt: slots[0].startsAt },
    expect: 201,
  });
  await desk.locator("[data-book]").click();
  await desk.getByText(/vient d'être pris/).waitFor();
  await desk.locator("[data-picked-patient]", { hasText: "Warsame" }).waitFor();
  await free.first().click();
  await desk.locator("[data-reason]").fill("Contrôle");
  await desk.locator("[data-book]").click();
  await notice(desk, /Rendez-vous enregistré : .*Warsame/);
  await desk.waitForFunction(
    (n) => document.querySelectorAll('[data-slot="free"]').length === n,
    before - 2,
  );
  await clean(desk, "agenda du jour");
  await shot(desk, "rendez-vous-jour");
  await dayTab.locator(".taken", { hasText: "Warsame" }).click();
  const card = desk.locator("[data-appointment]");
  await card.locator("[data-move]").click();
  await card.locator("[data-day]").fill(day);
  await card.locator('[data-slot="free"] button').last().click();
  await card.locator("[data-move-save]").click();
  await notice(desk, /Rendez-vous reporté/);

  // Absence : les rendez-vous touchés sont montrés avant l'enregistrement.
  await admin.locator("[data-absence-from]").fill(day);
  await admin.locator("[data-absence-to]").fill(day);
  await admin
    .locator("[data-absences]")
    .getByText(/Robleh/)
    .waitFor();
  await confirmed(admin, () => admin.locator("[data-save-absence]").click(), /à reporter/);
  await notice(admin, "Absence enregistrée.");
  assert.equal(
    (
      await api("dev-reception", `/api/schedule/practitioners/${doctor.id}/slots?date=${day}`)
    ).data.slots.some((s) => s.status === "free"),
    false,
  );
  await confirmed(
    admin,
    () => admin.locator("[data-absences]").getByText("Retirer", { exact: true }).last().click(),
    /Retirer cette absence/,
  );
  await notice(admin, "Absence retirée.");

  // Liste d'attente : une annulation propose le créneau, puis il est accepté.
  await tab(desk, "Liste d'attente");
  await desk.locator("[data-wait-form] summary").click();
  await pick(desk.locator("[data-wait-form]"), (await newPatient("Kadir")).identifier);
  await desk.locator("[data-wait-form] [data-service]").selectOption("CONS");
  await desk.locator("[data-earliest]").fill(day);
  await desk.locator("[data-latest]").fill(day);
  await desk.locator("[data-wait-save]").click();
  await notice(desk, "Patient inscrit en liste d'attente.");
  await tab(desk, "Rendez-vous pris");
  await pick(desk.locator("[data-tab-list]"), other.identifier);
  await desk.locator("[data-tab-list] [data-picked-patient]").waitFor();
  await desk.locator("[data-appt-row]", { hasText: other.identifier }).getByText("Ouvrir").click();
  await desk.locator("[data-cancel]").click();
  await desk.locator("[data-cancel-reason]").fill("Le patient a prévenu");
  await desk.locator("[data-cancel-save]").click();
  await notice(desk, /Rendez-vous annulé/);
  await tab(desk, "Liste d'attente");
  const offer = desk.locator('[data-wait="offered"]', { hasText: "Kadir" });
  await offer.waitFor({ timeout: 20_000 });
  await clean(desk, "liste d'attente");
  await shot(desk, "rendez-vous-attente");
  await confirmed(desk, () => offer.locator("[data-accept]").click(), /accord/);
  await notice(desk, /Rendez-vous enregistré pour le/);

  /* ------------------------------------------------------------ urgences : arrivée, tri, surveillance */
  const nurse = await login(browser, "dev-nurse");
  watch(nurse);
  await go(nurse, "Urgences");
  await nurse.locator("[data-new-arrival]").click();
  await nurse.locator('input[name="arrival-kind"][value="unknown"]').check();
  await nurse.locator('[name="unknownAge"]').fill("quarante");
  assert.ok(await nurse.locator("[data-save-arrival]").isDisabled());
  await nurse.locator('[name="unknownAge"]').fill("40");
  await nurse.locator('[name="unknownNote"]').fill(`Essai ${suffix}, chemise bleue`);
  await nurse.locator('[data-field="arrivalMode"]').selectOption("ambulance");
  await clean(nurse, "arrivée");
  await nurse.locator("[data-save-arrival]").click();
  await notice(nurse, /Arrivée enregistrée/);
  const panel = nurse.locator('[data-visit-panel="open"]');
  await panel.waitFor();
  const visitId = await nurse
    .locator('[data-visit][aria-current="true"]')
    .getAttribute("data-visit");
  const unknown = (await api("dev-nurse", `/api/emergency/visits/${visitId}`)).data.patient;
  await panel.locator("[data-pick-level]").nth(1).click();
  await panel.locator('[data-triage-form] [data-field="complaint"]').fill("Essai : chute");
  await panel.locator("[data-save-triage]").click();
  await panel.locator("[data-triages]").waitFor();
  const freeBox = await panel
    .locator("[data-box-choice] option:not([disabled])")
    .nth(1)
    .getAttribute("value");
  await panel.locator("[data-box-choice]").selectOption(freeBox);
  await nurse.locator(`[data-box="${freeBox}"].taken`).waitFor();
  const observe = panel
    .locator("[data-surveillance] form, [data-surveillance] .care-fields")
    .first();
  await observe.locator('[data-field="pulse"]').fill("85");
  await observe.locator('[data-field="temperature"]').fill("37,2");
  await panel.locator("[data-surveillance] button.primary").last().click();
  await panel.locator("[data-surveillance] td", { hasText: "37,2" }).waitFor();
  await clean(nurse, "dossier des urgences");
  await shot(nurse, "urgences-dossier");
  // L'infirmier ne peut noter qu'un départ sans attendre.
  assert.equal(await panel.locator("[data-outcome]").count(), 1);

  /* ------------------------------------------------------------ décisions du médecin */
  const arrive = async (givenName) => {
    const p = await newPatient(givenName);
    const r = await api("dev-nurse", "/api/emergency/arrivals", {
      method: "POST",
      body: { patientId: p.id, payerCode: "DIRECT", actCode: "URG-ACC" },
      expect: 201,
    });
    return { ...p, visit: r.data.encounterId };
  };
  const people = {};
  for (const who of ["Rendezvous", "Bloc", "Transfert", "Deces"]) people[who] = await arrive(who);
  const page = await login(browser, "dev-doctor");
  watch(page);
  await go(page, "Urgences");
  const open = async (id) => {
    await page.locator(`[data-visit="${id}"]`).click();
    await page.locator("[data-decision-form]").waitFor();
  };
  const choose = (outcome) => page.locator(`[data-outcome="${outcome}"] input`).check();
  const decide = (text) =>
    confirmed(page, () => page.locator("[data-save-decision]").click(), text);

  await open(people.Rendezvous.visit);
  assert.equal(await page.locator("[data-outcome]").count(), 7);
  await choose("appointment");
  const picker = page.locator("[data-slot-picker]");
  await picker.locator("[data-practitioner]").selectOption(doctor.id);
  await picker.locator("[data-day]").fill(day);
  await picker.locator('[data-slot="free"] button').first().click();
  await clean(page, "sortie avec rendez-vous");
  await shot(page, "urgences-decision");
  await decide(/Sortie avec rendez-vous/);
  await page.locator('[data-decision="appointment"]').waitFor();
  const rdv = (await api("dev-reception", `/api/appointments?patientId=${people.Rendezvous.id}`))
    .data.appointments;
  assert.deepEqual([rdv.length, rdv[0].status], [1, "booked"]);

  await open(people.Bloc.visit);
  await choose("theatre");
  assert.ok(await page.locator("[data-save-decision]").isDisabled());
  await page.locator('[data-field="act"]').selectOption("BLOC-ESSAI");
  await page.locator("[data-decision-form] [data-emergency]").check();
  await page.locator("[data-decision-form] [data-emergency-why]").fill("Essai : urgence vitale");
  await decide(/Bloc opératoire/);
  await page.locator('[data-decision="theatre"]').waitFor();
  await page
    .locator(`[data-visit="${people.Bloc.visit}"]`, { hasText: "Attend le bloc" })
    .waitFor();
  // Décision annulée : la demande de lit tombe et le patient reste aux urgences, puis il est hospitalisé.
  await page.locator("[data-void-decision]").click();
  await page.locator("dialog input, dialog textarea").first().fill("Erreur de saisie");
  await page.locator("dialog button.primary").click();
  await page.locator("[data-decision-form]").waitFor();
  await choose("hospitalized");
  await decide(/Hospitalisation/);
  await page.locator(`[data-visit="${people.Bloc.visit}"]`, { hasText: "Attend un lit" }).waitFor();
  const stays = (await api("dev-nurse", "/api/hosp/stays")).data?.stays ?? [];
  if (stays.length)
    assert.equal(
      stays.filter((s) => s.patientId === people.Bloc.id && s.status !== "cancelled").length,
      1,
    );

  await open(people.Transfert.visit);
  await choose("transfer");
  await page.locator('[data-field="destination"]').fill("Établissement d'essai");
  await decide(/Transfert/);
  await page.locator('[data-decision="transfer"]').waitFor();
  await open(people.Deces.visit);
  await choose("death");
  await page
    .locator('[data-field="at"]')
    .fill(new Date(Date.now() + 3 * 3_600_000 - 60_000).toISOString().slice(0, 16));
  assert.equal(await page.locator('[data-field="legal"]').inputValue(), "", "rien n'est supposé");
  await page.locator('[data-field="legal"]').selectOption("true");
  await clean(page, "décision de décès");
  await shot(page, "urgences-deces");
  await decide(/Décès/);
  await page.locator('[data-decision="death"]').waitFor();
  await page.locator(".patient-band [data-deceased]").waitFor();
  assert.equal(await page.locator("[data-void-decision]").count(), 0);
  await notice(page, /seule l'administration peut annuler/);
  const { deaths } = (await api("dev-doctor", "/api/deaths?open=true", { expect: 200 })).data;
  const declared = deaths.find((d) => d.person.identifier === people.Deces.identifier);
  assert.deepEqual([declared?.place, declared?.medicoLegal], ["emergency", true]);
  await tab(page, "Registre du jour");
  await page.locator("[data-register] tr", { hasText: "Transfert" }).first().waitFor();
  await clean(page, "registre");
  await shot(page, "urgences-registre");

  /* ------------------------------------------------------------ réception : identité et file d'attente */
  await go(desk, "Réception");
  await desk.locator("main input:not([type=checkbox])").first().fill(unknown.identifier);
  await desk.locator("main .row", { hasText: unknown.identifier }).first().click();
  await desk.locator("[data-link-identity] summary").click();
  const known = await newPatient("Retrouve");
  await pick(desk.locator("[data-link-identity]"), known.identifier);
  await clean(desk, "rattachement");
  await shot(desk, "reception-identite");
  await confirmed(desk, () => desk.locator("[data-link]").click(), /ne se défait pas/);
  await notice(desk, /Identité confirmée/);
  await nurse.locator(`[data-visit="${visitId}"]`, { hasText: "Retrouve" }).waitFor();
  await tab(desk, "File d'attente");
  await desk.locator("[data-queue] select").selectOption("URG");
  await desk.locator("[data-queue-ticket]").first().waitFor();
  await clean(desk, "file d'attente");
  const [screen] = await Promise.all([
    desk.context().waitForEvent("page"),
    desk.locator("[data-open-display]").click(),
  ]);
  watch(screen);
  await screen.locator('[data-display="live"]').waitFor();
  const shown = await screen.locator("main").innerText();
  assert.match(shown, /URG-\d{3}/);
  assert.doesNotMatch(shown, new RegExp(suffix), "aucun nom sur l'écran d'appel");
  await clean(screen, "écran d'appel");
  await shot(screen, "ecran-appel");
  assert.equal(new URL(screen.url()).searchParams.get("affichage"), "URG");
  // Réseau coupé : les numéros figés disparaissent.
  await screen.clock.install();
  await screen.route("**/api/queue/display**", (r) => r.abort());
  await screen.clock.runFor(45_000);
  await screen.locator('[data-display="stopped"]').waitFor();

  /* ------------------------------------------------------------ réglages, arabe, téléphone */
  await go(admin, "Catalogues");
  await tab(admin, "Urgences");
  await admin.locator("[data-emergency-settings]").waitFor();
  await admin.locator("[data-setting] summary").first().click();
  await clean(admin, "réglages des urgences");
  await shot(admin, "urgences-reglages");
  for (const [lang, size] of [
    ["ar", { width: 1280, height: 900 }],
    ["fr", { width: 360, height: 740 }],
  ]) {
    const p = await login(browser, "dev-doctor", lang, size);
    watch(p);
    for (const name of lang === "ar" ? ["الطوارئ", "المواعيد"] : ["Urgences", "Rendez-vous"]) {
      await go(p, name);
      if (name === "Urgences" || name === "الطوارئ") {
        await p.locator(`[data-visit="${visitId}"]`).click();
        await p.locator("[data-decision-form]").waitFor();
        await p.locator('[data-outcome="appointment"] input').check();
      }
      await clean(p, `${name} ${lang}`);
      await shot(
        p,
        `${name === "Urgences" || name === "الطوارئ" ? "urgences" : "rendez-vous"}-${lang}`,
      );
    }
    await p.context().close();
  }
  assert.ok(doctorName);
  assert.deepEqual(errors, []);
  console.log("Urgences et rendez-vous : tout est passé.");
} catch (e) {
  // Capture de chaque fenêtre au moment de l'échec (SHOTS_DIR).
  for (const [i, c] of browser.contexts().entries())
    for (const [j, p] of c.pages().entries()) await shot(p, `echec-${i}-${j}`).catch(() => {});
  throw e;
} finally {
  await browser.close();
}
