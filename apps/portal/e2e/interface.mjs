/* global navigator, KeyboardEvent, Event, sessionStorage, innerWidth, URL */
// Interface commune : palette, raccourcis, douchette, thème, session expirée sans perte de saisie, coupure réseau,
// messages d'erreur, et portail patient (API simulée : son vrai parcours est dans patient-portal.mjs).
import assert from "node:assert/strict";
import { chromium, login, PORTAL, SHOTS } from "./lib.mjs";

const browser = await chromium.launch();
const shot = async (page, name) => {
  if (!SHOTS) return;
  await page.waitForTimeout(500); // fin des transitions
  await page.screenshot({ path: `${SHOTS}/interface-${name}.png` });
};
/** Pause d'une personne entre deux frappes : plus serré, le portail croit à une douchette et ignore le raccourci. */
const human = (page) => page.waitForTimeout(120);
const field = (page, label) => page.locator(`label:text-is('${label}') input`);
const screenOf = (page) => page.locator("nav[aria-label='principal'] [aria-current='page']");

try {
  // 1. Palette et raccourcis (médecin : plusieurs écrans).
  const doctor = await login(browser, "dev-doctor");
  const mac = await doctor.evaluate(() => /Mac/.test(navigator.platform));
  const mod = mac ? "Meta" : "Control";
  const tabs = (await doctor.locator("nav[aria-label='principal'] button").allTextContents()).map(
    (s) => s.trim(),
  );
  await doctor.keyboard.press(`${mod}+k`);
  const palette = doctor.locator("dialog[data-palette]");
  await palette.waitFor();
  const offered = await palette
    .locator("[role=group]")
    .first()
    .locator(".palette-item > span")
    .allTextContents();
  assert.deepEqual(offered, tabs, "la palette ne propose que les écrans autorisés");
  await shot(doctor, "palette");
  await doctor.keyboard.type("hospit");
  await doctor.keyboard.press("Enter");
  await palette.waitFor({ state: "detached" });
  assert.match(await screenOf(doctor).textContent(), /Hospitalisation/);
  await human(doctor);
  await doctor.keyboard.press("Alt+Digit1");
  assert.match(await screenOf(doctor).textContent(), /Consultations/);
  await human(doctor);
  await doctor.keyboard.press(`${mod}+/`);
  await doctor.locator("dialog[data-shortcuts]").waitFor();
  await shot(doctor, "raccourcis");
  await doctor.keyboard.press("Escape");
  await doctor.locator("dialog[data-shortcuts]").waitFor({ state: "detached" });
  // Une douchette (frappes collées) ne déclenche aucun raccourci, même avec des touches de commande dans le code.
  await doctor.evaluate((meta) => {
    for (const init of [
      { key: "C", code: "KeyC" },
      { key: "k", code: "KeyK", ...(meta ? { metaKey: true } : { ctrlKey: true }) },
      { key: "2", code: "Digit2", altKey: true },
    ])
      document.body.dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true }));
  }, mac);
  await doctor.waitForTimeout(200);
  assert.equal(await palette.count(), 0, "la douchette n'ouvre pas la palette");
  assert.match(await screenOf(doctor).textContent(), /Consultations/);

  // Relecture automatique (P8-03) : « sans changement » garde la liste affichée ; onglet caché, plus d'appel ; reprise au retour.
  const queue = [];
  const watch = (r) => /\/api\/queue\?/.test(r.url()) && queue.push(r.status());
  doctor.on("response", watch);
  const wait = async (ready, why) => {
    for (let i = 0; i < 80 && !ready(); i += 1) await doctor.waitForTimeout(250);
    assert.ok(ready(), `${why} (${queue.join(", ")})`);
  };
  await wait(() => queue.includes(304), "une relecture identique répond 304");
  assert.equal(await doctor.locator(".error[role=alert]").count(), 0, "304 : pas d'erreur");
  const hide = (hidden) =>
    doctor.evaluate((h) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => h });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  await hide(true);
  await doctor.waitForTimeout(1000);
  const still = queue.length;
  await doctor.waitForTimeout(11_000);
  assert.equal(queue.length, still, "onglet caché : aucune relecture");
  await hide(false);
  await wait(() => queue.length > still, "retour sur l'onglet : relecture");
  doctor.off("response", watch);
  // Liste pleine : l'écran le dit au lieu de laisser croire que le reste n'existe pas.
  await doctor.route("**/api/stays", (r) =>
    r.fulfill({
      json: {
        stays: Array.from({ length: 500 }, (_, i) => ({
          id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
          number: `HOS-ESSAI-${i}`,
          status: "awaiting_payment",
          bedCode: null,
          createdAt: "2026-11-01T08:00:00.000Z",
          patient: null,
        })),
      },
    }),
  );
  await human(doctor);
  await doctor.keyboard.press(`${mod}+k`);
  await palette.waitFor();
  await doctor.keyboard.type("hospit");
  await doctor.keyboard.press("Enter");
  await doctor.getByText("Seules les 500 premières lignes").waitFor();
  await shot(doctor, "liste-pleine");
  await doctor.unroute("**/api/stays");
  // 2. Thème : gardé après rechargement.
  await human(doctor);
  await doctor.keyboard.press(`${mod}+k`);
  await doctor.click("[data-command='theme-dark']");
  const theme = () => doctor.evaluate(() => document.documentElement.dataset.theme);
  assert.equal(await theme(), "dark");
  await doctor.reload();
  await doctor.waitForSelector("nav[aria-label='principal'] button");
  assert.equal(await theme(), "dark", "le thème choisi est conservé");
  await doctor.context().close();

  // 3. Session expirée pendant une saisie : rien n'est envoyé, rien n'est perdu, reconnexion sur place.
  const reception = await login(browser, "dev-reception");
  const name = `Session${String(Date.now()).slice(-6)}`;
  await reception.click("text=Nouveau patient");
  await field(reception, "Prénom").fill("Fatouma");
  await field(reception, "Nom").fill(name);
  await field(reception, "Date de naissance").fill("1988-03-04");
  const writes = [];
  reception.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/api/patients")) writes.push(r.url());
  });
  await reception.evaluate(() => {
    const key = Object.keys(sessionStorage).find((k) => k.startsWith("oidc.user:"));
    const user = JSON.parse(sessionStorage.getItem(key));
    delete user.refresh_token;
    user.expires_at = 1;
    sessionStorage.setItem(key, JSON.stringify(user));
  });
  await reception.click("button:has-text('Enregistrer')");
  const expired = reception.locator("dialog[data-session]");
  await expired.waitFor();
  assert.equal(writes.length, 0, "session expirée : aucune écriture envoyée");
  await shot(reception, "session-expiree");
  const popup = reception.waitForEvent("popup");
  await expired.locator("button.primary").click();
  await popup;
  await expired.waitFor({ state: "detached" });
  assert.equal(writes.length, 0, "la reconnexion ne rejoue pas l'action toute seule");
  assert.equal(await field(reception, "Nom").inputValue(), name, "la saisie est conservée");

  // 4. Coupure réseau signalée, puis réponse illisible (page HTML d'un relais) : message clair, saisie conservée.
  await reception.context().setOffline(true);
  await reception.locator(".offline[role=alert]").waitFor();
  await shot(reception, "hors-ligne");
  await reception.context().setOffline(false);
  await reception.locator(".offline").waitFor({ state: "detached" });
  await reception.route("**/api/patients", (r) =>
    r.fulfill({ status: 503, contentType: "text/html", body: "<html>503</html>" }),
  );
  await reception.click("button:has-text('Enregistrer')");
  await reception.locator("main [role=alert]:has-text('Le serveur ne répond pas')").waitFor();
  assert.equal(await field(reception, "Nom").inputValue(), name);
  await reception.unroute("**/api/patients");
  // Le message français de l'API est montré tel quel.
  await reception.route("**/api/patients", (r) =>
    r.fulfill({
      status: 409,
      json: { error: { code: "conflict", message: "Ce dossier vient d'être modifié." } },
    }),
  );
  await reception.click("button:has-text('Enregistrer')");
  await reception.locator("main [role=alert]:has-text('vient d')").waitFor();
  await reception.unroute("**/api/patients");
  await reception.click("button:has-text('Enregistrer')");
  await reception.waitForSelector(`h2:has-text('${name}')`);
  await reception.context().close();

  // 5. Portail patient, API simulée, sur téléphone et en arabe.
  for (const [lang, scheme] of [
    ["fr", "light"],
    ["ar", "dark"],
  ]) {
    const context = await browser.newContext({
      viewport: { width: 360, height: 740 },
      colorScheme: scheme,
    });
    await context.addInitScript((l) => localStorage.setItem("lang", l), lang);
    const page = await context.newPage();
    const at = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const answers = {
      "/api/portal/otp/request": {},
      "/api/portal/otp/verify": { token: "essai" },
      "/api/portal/me": { name: "Fatouma Essai", identifier: "000123" },
      "/api/portal/me/appointments": {
        appointments: [
          { id: "1", startsAt: at, status: "booked", practitionerName: "Dr Essai" },
          { id: "2", startsAt: at, status: "cancelled", practitionerName: "Dr Essai" },
        ],
      },
      "/api/portal/practitioners": { practitioners: [{ id: "p", name: "Dr Essai" }] },
      "/api/portal/me/results": {
        results: [
          {
            requestNumber: "R-1",
            labelFr: "Glycémie",
            labelAr: "سكر الدم",
            value: 7.7,
            unit: "mmol/L",
            flag: "high",
            validatedAt: at,
          },
        ],
        withheld: 1,
        pendingCount: 2,
      },
      "/api/portal/me/invoices": {
        invoices: [
          {
            number: "F-000001",
            issuedAt: at,
            status: "pending",
            total: 2000,
            patientAmount: 2000,
            amountDue: 2000,
          },
        ],
      },
    };
    await page.route("**/api/portal/**", (r) => {
      const json = answers[new URL(r.request().url()).pathname];
      return r.fulfill(json ? { json } : { status: 404, json: {} });
    });
    await page.goto(`${PORTAL}/patient`);
    await page.locator("[data-patient-login] input").fill("000123");
    await shot(page, `patient-connexion-${lang}`);
    await page.locator("[data-patient-login] button[type=submit]").click();
    await page.locator("input.otp").fill("123456");
    await page.locator("[data-patient-login] button[type=submit]").click();
    await page.locator("[data-appointment='1']").waitFor();
    for (const [i, zone] of [
      "[data-appointments]",
      "[data-results]",
      "[data-invoices]",
    ].entries()) {
      await page.locator(".subtabs button").nth(i).click();
      await page.locator(`${zone} li`).first().waitFor();
      await shot(page, `patient-${i}-${lang}`);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
        "pas de défilement horizontal à 360 px",
      );
    }
    await context.close();
  }
  console.log("Interface commune : tout est conforme.");
} finally {
  await browser.close();
}
