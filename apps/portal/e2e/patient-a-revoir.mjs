/* global window, innerWidth */
// « Patient à revoir » : le médecin demande, la réception est prévenue et planifie, le médecin voit la date ; rendez-vous
// annulé, la demande revient ; clôture motivée ; arabe et téléphone.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { api, chromium, importCatalogs, login, payPending, settled, shot } from "./lib.mjs";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const suffix = String(Date.now()).slice(-6);
const day = (n) => new Date(Date.now() + 3 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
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
  assert.doesNotMatch(await page.locator("main").innerText(), /\b(revoir|appt|agenda|why)\.[a-z]/);
};
const go = (page, name) =>
  page.locator("nav[aria-label='principal']").getByText(name, { exact: true }).click();

await importCatalogs();
await api("dev-cashier", "/api/billing/cash-sessions/open", { method: "POST" });
const doctor = `dr-revoir-${suffix}`;
await api("dev-admin", `/api/schedule/practitioners/${doctor}`, {
  method: "PUT",
  body: { displayName: `Dr Revoir ${suffix}`, departmentCode: "CONS" },
  expect: 200,
});
await api("dev-admin", `/api/schedule/practitioners/${doctor}/availability`, {
  method: "PUT",
  body: {
    rules: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
      weekday,
      start: "08:00",
      end: "12:00",
      slotMinutes: 30,
    })),
  },
  expect: 200,
});
const patient = (
  await api("dev-reception", "/api/patients", {
    method: "POST",
    body: {
      givenName: "Fatouma",
      familyName: `Revoir${suffix}`,
      sex: "female",
      birthDate: "1990-05-12",
      phone: `0077${suffix}`,
      confirmNotDuplicate: true,
    },
    expect: 201,
  })
).data;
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

const browser = await chromium.launch();
try {
  // Le médecin demande, depuis le dossier du patient.
  const doc = await login(browser, "dev-doctor");
  doc.setDefaultTimeout(15_000);
  await doc.locator("button.row", { hasText: `Revoir${suffix}` }).click();
  const box = doc.locator("[data-revoir]");
  await box.locator("summary").click();
  assert.equal(await box.locator("[data-revoir-service]").inputValue(), "CONS");
  await box.locator("select").nth(1).selectOption(doctor);
  await box.locator("input[type=date]").first().fill(day(3));
  await box.locator("[data-revoir-latest]").fill(day(10));
  await box.locator("[data-revoir-note]").fill("Apporter le carnet");
  await clean(doc, "demande du médecin");
  await shot(doc, "revoir-1-medecin");
  await box.locator("[data-revoir-send]").click();
  await box.locator("[data-follow-up='open']").waitFor();

  // La réception est prévenue dès son écran d'accueil, puis planifie.
  const desk = await login(browser, "dev-reception");
  desk.setDefaultTimeout(15_000);
  await desk.locator("[data-revoir-reminder]").waitFor();
  await go(desk, "Rendez-vous");
  await desk.locator("[data-tab='revoir']").click();
  const item = desk.locator(`li[data-patient='${patient.identifier}']`);
  await item.locator(":text('Apporter le carnet')").waitFor();
  await item.locator("[data-plan]").click();
  assert.equal(await item.locator("[data-practitioner]").inputValue(), doctor, "médecin souhaité");
  await item.locator('[data-slot="free"] button').first().click();
  await clean(desk, "planification");
  await shot(desk, "revoir-2-reception");
  await item.locator("[data-plan-save]").click();
  await item.waitFor({ state: "detached" });

  // Le médecin voit la date dans le dossier, puis dans ses demandes.
  await box
    .locator("[data-follow-up='booked']:has-text('Rendez-vous le')")
    .waitFor({ timeout: 25_000 });
  await go(doc, "Rendez-vous");
  await doc.locator("[data-tab='revoir']").click();
  const own = doc.locator(`li[data-patient='${patient.identifier}']`);
  await own.locator(":text('Rendez-vous le')").waitFor();
  await clean(doc, "suivi du médecin");
  await shot(doc, "revoir-3-suivi");

  // Rendez-vous annulé : la demande revient à la réception, qui la clôt avec un motif.
  const [appt] = (await api("dev-reception", `/api/appointments?patientId=${patient.id}`)).data
    .appointments;
  assert.equal(
    new Date(Date.parse(appt.startsAt) + 3 * 3_600_000).toISOString().slice(0, 10),
    day(3),
  );
  await api("dev-reception", `/api/appointments/${appt.id}/cancel`, {
    method: "POST",
    body: { reason: "Patiente empêchée" },
    expect: 200,
  });
  await item.waitFor();
  const ar = await login(browser, "dev-reception", "ar", { width: 375, height: 812 });
  ar.setDefaultTimeout(15_000);
  await go(ar, "المواعيد");
  await ar.locator("[data-tab='revoir']").click();
  await ar.locator(`li[data-patient='${patient.identifier}'] [data-plan]`).click();
  await ar.locator('[data-slot="free"]').first().waitFor();
  await clean(ar, "arabe, téléphone");
  await shot(ar, "revoir-4-arabe");

  await item.locator("[data-close]").click();
  assert.equal(await item.locator("[data-close-save]").isDisabled(), true, "motif obligatoire");
  await item.locator("input").fill("Patiente injoignable");
  await item.locator("[data-close-save]").click();
  await item.waitFor({ state: "detached" });
  await own.locator(":text('Sans rendez-vous : Patiente injoignable')").waitFor();
  console.log("Patient à revoir : tout est conforme.");
} finally {
  await browser.close();
}
