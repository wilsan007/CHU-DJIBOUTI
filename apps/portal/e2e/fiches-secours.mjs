/* global window, innerWidth */
// Fiches papier de secours (P6-08) : fiches de l'unité et fiches vierges imprimées, fichiers ouverts sans réseau, puis ressaisie
// d'une panne à l'heure réelle (entrée au lit, constantes, prescription, soin, reçu), clôture ; arabe et téléphone.
// Personnes et valeurs fictives. À la fin, le patient est sorti, son lit est libre et la panne est close.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ACTS_CSV,
  api,
  chromium,
  importCatalogs,
  login,
  payPending,
  PORTAL,
  settled,
  shot,
  SHOTS,
  sleep,
} from "./lib.mjs";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const suffix = String(Date.now()).slice(-6);
const clean = async (page, what) => {
  await settled(page);
  if (!(await page.evaluate(() => Boolean(window.axe)))) await page.addScriptTag({ path: axePath });
  const bad = await page.evaluate(async () => {
    const out = [];
    const r = await window.axe.run("main", { runOnly: ["wcag2a", "wcag2aa", "wcag21aa"] });
    for (const v of r.violations) out.push(`${v.id} : ${v.nodes[0]?.html.slice(0, 160)}`);
    const wide = document.documentElement.scrollWidth - innerWidth;
    if (wide > 0) out.push(`déborde de ${wide} px`);
    const raw = document.body.innerText.match(/\b(undefined|NaN|down\.[a-zA-Z.]+)\b/g);
    if (raw) out.push(`texte brut : ${raw.join(", ")}`);
    return out;
  });
  assert.deepEqual(bad, [], what);
};
const go = (page, name) =>
  page.locator("nav[aria-label='principal'] button", { hasText: name }).first().click();
const local = (ms) => new Date(ms + 180 * 60_000).toISOString();
/** Date et heure réelles d'un groupe de champs. */
const when = async (scope, name, ms) => {
  const box = scope.locator(`[data-moment='${name}']`);
  await box.locator("input[type=date]").fill(local(ms).slice(0, 10));
  await box.locator("[data-time]").fill(local(ms).slice(11, 16));
};
const reason = async (scope, button, text) => {
  await scope.locator("button", { hasText: button }).first().click();
  await scope.locator(".reason-box input").fill(text);
  await scope.locator(".reason-box button.primary").click();
};
const pages = (pdf) => (pdf.toString("latin1").match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length;

/* ------------------------------------------------ préparation : un patient qui attend son lit */
await importCatalogs();
await api("dev-admin", "/api/catalog/acts/import", {
  method: "POST",
  csv: `${ACTS_CSV}HOSP-1J,Hospitalisation par jour,إيواء ليوم واحد,10000,HOSP,hospitalisation,Responsable test,2026-11-01\n`,
  expect: 200,
});
await api("dev-cashier", "/api/billing/cash-sessions/open", { method: "POST" });
const newPatient = async (givenName, phone) =>
  (
    await api("dev-reception", "/api/patients", {
      method: "POST",
      body: {
        givenName,
        familyName: `Essai${suffix}`,
        sex: "female",
        birthDate: "1984-05-06",
        phone: `0077${suffix}${phone}`,
        confirmNotDuplicate: true,
      },
      expect: 201,
    })
  ).data;
const patient = await newPatient("Panne", 8);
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
await payPending(patient.id);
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
for (let i = 0; i < 40; i += 1) {
  await payPending(patient.id);
  const d = (await api("dev-doctor", `/api/stays/${stay.id}`, { expect: 200 })).data;
  if (d.orders.every((o) => o.status !== "awaiting_payment")) break;
  await sleep(300);
}
const beds = (await api("dev-nurse", "/api/beds", { expect: 200 })).data.beds;
const bed = beds.find((b) => b.active && !b.occupied);
assert.ok(bed, "il faut un lit libre");
// Une panne fictive d'une heure, à des heures qu'aucune exécution précédente n'a prises.
const taken = (await api("dev-nurse", "/api/downtime/outages", { expect: 200 })).data.outages;
let start = Math.floor(Date.now() / 60_000) * 60_000 - 90 * 60_000;
const HOUR = 60 * 60_000;
while (taken.some((o) => Date.parse(o.startedAt) <= start + HOUR && Date.parse(o.endedAt) >= start))
  start -= 10 * 60_000;
const at = (min) => start + min * 60_000;

const browser = await chromium.launch();
const errors = [];
const open = async (user, ...rest) => {
  const page = await login(browser, user, ...rest);
  page.on("pageerror", (e) => errors.push(`${user} : ${e.message}`));
  page.setDefaultTimeout(8000);
  const toast = page.locator(".toast button").first();
  await page.addLocatorHandler(toast, () => toast.click({ timeout: 1000 }).catch(() => {}));
  await go(page, rest[0] === "ar" ? "العطل والأوراق" : "Panne et fiches papier");
  await page.locator("[data-tab='prepare']").waitFor();
  return page;
};
/** Page prête à imprimer, telle que la boîte d'impression la montre : rendue en PDF A4 par le navigateur. */
const pdfOf = async (page, name) => {
  const html = await page.locator("iframe.report-frame").getAttribute("srcdoc");
  const p = await page.context().newPage();
  await p.goto(`${PORTAL}/secours/recu.html`);
  await p.setContent(html, { waitUntil: "networkidle" });
  assert.equal(
    await p.evaluate(() => {
      const head = document.querySelector("thead");
      return head && window.getComputedStyle(head).display;
    }),
    "table-header-group",
    "la mise en page est chargée et les en-têtes se répètent",
  );
  const pdf = await p.pdf({ preferCSSPageSize: true });
  if (SHOTS) writeFileSync(join(SHOTS, `${name}.pdf`), pdf);
  await p.close();
  return pages(pdf);
};
let step = "";
try {
  step = "fiches vierges numérotées";
  const nurse = await open("dev-nurse");
  await nurse.locator("[data-blank-print] input").fill("2");
  await shot(nurse, "secours-1-preparer");
  await clean(nurse, "préparer");
  await nurse.locator("[data-print-blank]").click();
  const frame = nurse.frameLocator("iframe.report-frame");
  await frame.locator("[data-number]").first().waitFor();
  const [sheet, spare] = await frame.locator("[data-number]").allTextContents();
  assert.match(sheet, /^FS-\d{6}$/);
  assert.equal(await pdfOf(nurse, "secours-releves"), 2, "une page par fiche vierge");
  await nurse.keyboard.press("Escape");
  console.log("OK deux relevés vierges numérotés, une page A4 chacun");

  step = "fichiers sans serveur";
  for (const form of ["admission", "record", "order", "receipt"]) {
    const [file] = await Promise.all([
      nurse.waitForEvent("download"),
      nurse.locator(`[data-file='${form}'] button`).click(),
    ]);
    const path = join(tmpdir(), `secours7-${suffix}-${file.suggestedFilename()}`);
    await file.saveAs(path);
    const alone = await browser.newContext({ offline: true });
    const p = await alone.newPage();
    await p.goto(`file://${path}`);
    assert.equal(
      await p
        .locator("table")
        .first()
        .evaluate((x) => window.getComputedStyle(x).borderCollapse),
      "collapse",
      "la mise en page est dans le fichier",
    );
    assert.equal(pages(await p.pdf({ preferCSSPageSize: true })), 1, `${form} tient sur une page`);
    assert.doesNotMatch(readFileSync(path, "utf8"), /https?:/);
    await alone.close();
  }
  console.log("OK quatre fichiers ouverts depuis le poste, sans réseau, une page A4 chacun");

  step = "déclarer la panne";
  await nurse.click("[data-tab='follow']");
  await nurse.locator("[data-declare]").click();
  const form = nurse.locator("[data-declare-form]");
  assert.equal(await form.locator("[data-send-declare]").isDisabled(), true);
  await when(form, "from", at(0));
  await when(form, "to", at(60));
  await clean(nurse, "déclarer");
  await form.locator("[data-send-declare]").click();
  await nurse.locator("[data-outage='open']").waitFor();
  const outage = (await api("dev-nurse", "/api/downtime/outages")).data.outages.find(
    (o) => Date.parse(o.startedAt) === start,
  );
  assert.ok(outage, "panne enregistrée aux heures écrites");

  step = "entrée au lit, à l'heure réelle";
  const pickOutage = (page) =>
    page.locator("[data-catchup] select").first().selectOption(outage.id);
  const openSheet = async (page, number) => {
    await page.locator("[data-sheet-number]").fill(number);
    await page.locator("[data-open-sheet] button").click();
    await page.locator(`[data-sheet-card='${number}']`).waitFor();
  };
  await nurse.click("[data-tab='catchup']");
  await pickOutage(nurse);
  const hand = `M-HOSP-${suffix.slice(0, 4)}-${Number(suffix.slice(4)) + 1}`;
  const line = nurse.locator("[data-line-form]");
  await openSheet(nurse, hand);
  await line.locator("[data-kind]").selectOption("bed");
  await line.locator("[data-stay-select]").selectOption(stay.id);
  await line.locator("[data-line]").fill("2");
  await when(line, "real", at(-30));
  await line.locator("[data-bed-select]").selectOption(bed.code);
  await line.getByText("Cette heure n'est pas dans la panne déclarée.").waitFor();
  await when(line, "real", at(5));
  await line.locator("[data-save-line]").click();
  await nurse.locator("[data-lines-done] li").waitFor();
  const bedded = (await api("dev-nurse", `/api/stays/${stay.id}`)).data;
  assert.equal(Date.parse(bedded.admittedAt), at(5), "entrée au lit à l'heure du papier");

  step = "constantes et valeur inhabituelle";
  await openSheet(nurse, sheet);
  await line.locator("[data-stay-select]").selectOption(stay.id);
  await line.locator("[data-line]").fill("1");
  await when(line, "real", at(10));
  await line.locator("[data-paper-vital='temperature']").fill("37,4");
  await line.locator("[data-paper-vital='pulse']").fill("82");
  await shot(nurse, "secours-2-ressaisir");
  await clean(nurse, "ressaisir");
  await line.locator("[data-save-line]").click();
  await nurse.locator("[data-lines-done] li").first().waitFor();
  // La même ligne une seconde fois : l'écran dit qui l'a faite, le bouton reste inactif.
  await line.locator("[data-line]").fill("1");
  await line.getByText(/La ligne 1 est déjà ressaisie/).waitFor();
  assert.equal(await line.locator("[data-save-line]").isDisabled(), true);

  step = "prescription puis soin";
  const doctor = await open("dev-doctor");
  await doctor.click("[data-tab='catchup']");
  await pickOutage(doctor);
  await openSheet(doctor, sheet);
  const dline = doctor.locator("[data-line-form]");
  await dline.locator("[data-kind]").selectOption("prescription");
  await dline.locator("[data-stay-select]").selectOption(stay.id);
  await dline.locator("[data-line]").fill("7");
  await when(dline, "real", at(12));
  await dline.locator("[data-prescribe] label", { hasText: "Soin" }).first().click();
  await dline.locator("[data-care]").fill(`Pansement fictif ${suffix}`);
  await dline.locator("[data-as-needed]").check();
  await dline.locator("[data-send-treatment]").click();
  await doctor.locator("[data-lines-done] li").nth(1).waitFor();
  await openSheet(nurse, sheet);
  await line.locator("[data-kind]").selectOption("administration");
  await line.locator("[data-stay-select]").selectOption(stay.id);
  await line.locator("[data-line]").fill("8");
  await when(line, "real", at(20));
  const dose = line.locator("[data-dose-select]");
  const option = dose.locator("option", { hasText: suffix });
  await option.waitFor({ state: "attached" });
  await dose.selectOption(await option.getAttribute("value"));
  await line.locator("[data-save-line]").click();
  await nurse.locator("[data-lines-done] li").nth(2).waitFor();
  await openSheet(nurse, spare);
  await reason(
    nurse.locator(`[data-sheet-card='${spare}']`),
    "Annuler cette fiche",
    "non utilisée",
  );
  await nurse.getByText(/Fiche annulée par/).waitFor();
  console.log("OK entrée au lit, constantes, prescription et soin à leur heure réelle");

  step = "mention dans le séjour";
  await go(nurse, "Hospitalisation");
  await nurse.click("[data-tab='stays']");
  await nurse.locator(`[data-stay='${stay.number}']`).click();
  const panel = nurse.locator(`[data-stay-panel='${stay.number}']`);
  await panel.locator(`[data-paper-mark='${hand}']`).waitFor();
  await panel.locator("[data-tab='nursing']").click();
  await panel.locator(`[data-nursing] [data-paper-mark='${sheet}']`).click();
  await panel.getByText(`Fiche ${sheet}, ligne 1`).waitFor();
  await panel.locator("[data-record]", { hasText: local(at(10)).slice(11, 16) }).waitFor();
  await shot(nurse, "secours-3-mention");
  await clean(nurse, "feuille de soins");

  step = "fiches de l'unité";
  await go(nurse, "Panne et fiches papier");
  await nurse.click("[data-tab='prepare']");
  await nurse.locator("[data-ward-print] select").selectOption(bed.ward);
  await nurse.locator("[data-print-ward]").click();
  const mine = frame.locator("table.sheet", { hasText: `Essai${suffix}` });
  await mine.waitFor();
  const text = await mine.innerText();
  assert.match(text, /Rien d'enregistré : demandez au patient/);
  assert.match(text, /37\.4/);
  assert.match(text, new RegExp(`Pansement fictif ${suffix}`));
  assert.match(text, /Prises prévues jusqu'au \d\d\/\d\d\/\d{4} \d\d:\d\d/);
  const sheets = await frame.locator("table.sheet").count();
  const n = await pdfOf(nurse, "secours-unite");
  assert.ok(n >= sheets + 1, `${n} pages pour ${sheets} patients et la page de garde`);
  await shot(nurse, "secours-4-unite");
  await nurse.keyboard.press("Escape");
  await nurse.locator(`[data-last-print='${bed.ward}']`).waitFor();
  console.log(`OK fiches de l'unité : ${sheets} patient(s), ${n} pages A4`);

  step = "reçu papier";
  const cashier = await open("dev-cashier");
  assert.equal(
    await cashier.locator("[data-ward-print]").count(),
    0,
    "la caisse n'a pas les soins",
  );
  await cashier.locator("[data-blank-print] input").fill("3");
  await cashier.locator("[data-print-blank]").click();
  const cframe = cashier.frameLocator("iframe.report-frame");
  await cframe.locator("[data-number]").first().waitFor();
  const receipts = [...new Set(await cframe.locator("[data-number]").allTextContents())];
  assert.equal(receipts.length, 3);
  await cashier.keyboard.press("Escape");
  await cashier.click("[data-tab='catchup']");
  await pickOutage(cashier);
  const cline = cashier.locator("[data-line-form]");
  const take = async (number, amount) => {
    await openSheet(cashier, number);
    await when(cline, "real", at(30));
    await cline.locator("[data-paper-amount]").fill(amount);
    await cline.locator("[data-save-line]").click();
    await cashier.locator(`[data-pending-entry='${number}']`).waitFor();
  };
  const payer = await newPatient("Recu", 9);
  const invoice = (
    await api("dev-reception", "/api/admissions", {
      method: "POST",
      body: {
        patientId: payer.id,
        departmentCode: "CONS",
        payerCode: "DIRECT",
        actCode: "CONS-GEN",
      },
      expect: 201,
    })
  ).data.invoice;
  const paid = (
    await api("dev-cashier", `/api/billing/invoices/${invoice.id}/pay`, {
      method: "POST",
      body: { method: "cash", receivedAmount: 1_000_000 },
      expect: 200,
    })
  ).data;
  const receipt = JSON.stringify(paid).match(/"(R-[^"]+)"/)[1];
  await take(receipts[0], "2 500");
  const pending = cashier.locator(`[data-pending-entry='${receipts[0]}']`);
  await pending.locator("[data-reference]").fill(receipt);
  await pending.locator("[data-link]").click();
  await pending.locator("[data-differs]").fill("écart fictif, rendu au patient");
  await shot(cashier, "secours-5-recu");
  await clean(cashier, "reçu papier");
  await pending.locator("[data-link]").click();
  await pending.waitFor({ state: "detached" });
  await take(receipts[2], "100");

  step = "clôture";
  const admin = await open("dev-admin");
  await admin.click("[data-tab='follow']");
  await admin.locator("[data-follow-outage]").selectOption(outage.id);
  const card = admin.locator("[data-outage='open']");
  await card.locator(`[data-pending-entry='${receipts[2]}']`).waitFor();
  assert.equal(await card.locator("[data-close-outage]").isDisabled(), true);
  await reason(card.locator(`[data-pending-entry='${receipts[2]}']`), "Libérer", "pris par erreur");
  await card.locator("[data-pending]").waitFor({ state: "detached" });
  await openSheet(cashier, receipts[2]);
  await reason(
    cashier.locator(`[data-sheet-card='${receipts[2]}']`),
    "Annuler cette fiche",
    "abîmée",
  );
  await cashier.getByText(/Fiche annulée par/).waitFor();
  await admin.reload();
  await go(admin, "Panne et fiches papier");
  await admin.click("[data-tab='follow']");
  await admin.locator("[data-follow-outage]").selectOption(outage.id);
  await card.locator("[data-missing-receipts]", { hasText: receipts[1] }).waitFor();
  await shot(admin, "secours-6-suivi");
  await clean(admin, "suivi");
  await reason(card, "Terminer la ressaisie", "reçu perdu, essai fictif");
  await admin.locator("[data-outage='closed']").waitFor();
  console.log("OK reçu relié avec son écart, reçu manquant signalé, panne close");

  step = "arabe et téléphone";
  const ar = await open("dev-nurse", "ar", { width: 360, height: 780 });
  assert.equal(await ar.locator("html").getAttribute("dir"), "rtl");
  for (const tab of ["prepare", "catchup", "follow"]) {
    await ar.click(`[data-tab='${tab}']`);
    await ar.waitForLoadState("networkidle").catch(() => {});
    if (tab === "follow") {
      await ar.locator("[data-follow-outage]").selectOption(outage.id);
      await ar.locator("[data-outage='closed'] [data-entries]").waitFor();
    }
    await clean(ar, `${tab} en arabe`);
    await shot(ar, `secours-ar-${tab}`);
  }
  assert.deepEqual(errors, []);
  console.log("OK arabe, 360 px : aucun débordement, aucun défaut");
} catch (e) {
  console.error(`ÉCHEC à l'étape « ${step} »`);
  let n = 0;
  for (const c of browser.contexts())
    for (const page of c.pages()) await shot(page, `echec-secours-${(n += 1)}`).catch(() => {});
  throw e;
} finally {
  await browser.close();
  // Remise en état : patient sorti, lit libre.
  await api("dev-doctor", `/api/stays/${stay.id}/discharge`, { method: "POST", body: {} });
  for (let i = 0; i < 40; i += 1) {
    await payPending(patient.id);
    const r = await api("dev-nurse", `/api/stays/${stay.id}/exit`, { method: "POST", body: {} });
    if (r.status === 200) break;
    await sleep(300);
  }
}
const after = (await api("dev-nurse", "/api/beds")).data.beds.find((b) => b.code === bed.code);
assert.equal(after.occupied, false, "le lit est rendu");
console.log("Fiches papier de secours : tout est passé.");
