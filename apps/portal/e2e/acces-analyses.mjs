/* global window, innerWidth */
// Qui lit les résultats d'analyses (D-18) : prescripteur, autre médecin prévenu sans voir de valeur, accès d'urgence motivé ;
// alerte critique chez l'infirmier qui a demandé l'analyse ; arabe et téléphone.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  api,
  cardPayload,
  chromium,
  clearCriticalNotifications,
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

await importCatalogs();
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

let phone = Number(suffix) * 10;
/** Patient fictif admis, dont la glycémie demandée par `prescriber` est validée. */
async function validated(name, prescriber, value) {
  phone += 1;
  const patient = await post(
    "dev-reception",
    "/api/patients",
    {
      givenName: name,
      familyName: `Acces${suffix}`,
      sex: "female",
      birthDate: "1990-05-12",
      phone: `0077${phone}`,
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
  await post(
    prescriber,
    "/api/service-orders",
    {
      patientId: patient.id,
      encounterId: admission.encounter.id,
      items: [{ actCode: "LAB-GLY", quantity: 1 }],
    },
    201,
  );
  const request = await until(async () => {
    await payPending(patient.id);
    return (await api("dev-lab", `/api/lab/requests?patientId=${patient.id}`)).data.requests[0];
  }, "demande du laboratoire");
  const sp = await post(
    "dev-lab",
    `/api/lab/requests/${request.id}/collect`,
    { patientScan: await cardPayload(patient.id), specimenType: "Sérum" },
    201,
  );
  await post("dev-lab", "/api/lab/specimens/receive", { scan: sp.payload }, 200);
  await post("dev-lab", `/api/lab/specimens/${sp.id}/results`, { testCode: "GLY", value }, 201);
  await post("dev-lab", `/api/lab/specimens/${sp.id}/validate-technical`, undefined, 200);
  await post("dev-biologist", `/api/lab/specimens/${sp.id}/validate-biological`, undefined, 200);
  return patient;
}

const browser = await chromium.launch();
try {
  const patient = await validated("Patiente", "dev-doctor", 7.3);
  const row = (page) => page.locator("button.row", { hasText: `Patiente Acces${suffix}` });

  // Le prescripteur appelle le patient et lit le résultat.
  const doc = await login(browser, "dev-doctor");
  await row(doc).click();
  await doc.locator("[data-results] .reading:has-text('7.3')").waitFor();
  assert.equal(await doc.locator("[data-hidden-results]").count(), 0);

  // Un autre médecin ouvre le même patient : il sait qu'un résultat existe, sans le voir.
  const other = await login(browser, "dev-doctor2");
  await row(other).click();
  const hidden = other.locator("[data-hidden-results]");
  await hidden.waitFor();
  assert.doesNotMatch(await other.locator("main").innerText(), /7\.3/);
  await clean(other, "résultat masqué");
  await shot(other, "acces-1-masque");
  await hidden.locator('button:has-text("Demander un accès d\'urgence")').click();
  const open = hidden.locator("button:has-text(\"Ouvrir l'accès d'urgence\")");
  assert.equal(await open.isDisabled(), true, "motif obligatoire");
  await hidden.locator("textarea").fill("Malaise, médecin prescripteur absent");
  await sleep(6000); // l'actualisation automatique ne doit pas effacer le motif en cours de saisie
  assert.equal(
    await hidden.locator("textarea").inputValue(),
    "Malaise, médecin prescripteur absent",
  );
  await clean(other, "motif de l'accès d'urgence");
  await shot(other, "acces-2-motif");
  await open.click();
  await other.locator("[data-results] .reading:has-text('7.3')").waitFor();
  await other.locator("[data-results]:has-text(\"Accès d'urgence ouvert jusqu'au\")").waitFor();
  assert.equal(await hidden.count(), 0);
  await clean(other, "accès d'urgence ouvert");
  await shot(other, "acces-3-ouvert");
  assert.equal(
    (await api("dev-cashier", `/api/lab/patients/${patient.id}/results`)).status,
    403,
    "la caisse ne lit aucun résultat",
  );

  // Arabe, sur téléphone.
  await validated("Seconde", "dev-doctor", 5.1);
  const second = (page) => page.locator("button.row", { hasText: `Seconde Acces${suffix}` });
  await second(doc).click();
  await doc.locator("[data-results] .reading:has-text('5.1')").waitFor();
  const ar = await login(browser, "dev-doctor2", "ar", { width: 375, height: 812 });
  await second(ar).click();
  await ar.locator("[data-hidden-results] button").click();
  await ar.locator("[data-hidden-results] textarea").waitFor();
  assert.match(await ar.locator("[data-hidden-results]").innerText(), /الاطلاع الطارئ/);
  await clean(ar, "arabe, téléphone");
  await shot(ar, "acces-4-arabe");

  // L'infirmier qui a demandé l'analyse voit l'alerte critique sur ses deux écrans et l'accuse.
  await clearCriticalNotifications("dev-nurse");
  await validated("Critique", "dev-nurse", 30);
  const nurse = await login(browser, "dev-nurse");
  const go = (name) =>
    nurse.locator("nav[aria-label='principal']").getByText(name, { exact: true }).click();
  const note = nurse.locator("[data-notification='critical']");
  await go("Hospitalisation");
  await note.waitFor();
  await go("Urgences");
  await note.waitFor();
  assert.match(await note.textContent(), /Glycémie = 30/);
  await clean(nurse, "alerte de l'infirmier");
  await shot(nurse, "acces-5-infirmier");
  await note.locator("button:has-text('Accusé de réception')").click();
  await note.waitFor({ state: "detached" });
  console.log("Accès aux analyses : tout est conforme.");
} finally {
  await browser.close();
}
