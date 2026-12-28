/* global window, innerWidth, URL */
// Pertes de réseau courtes (P6-07) : serveur arrêté puis relancé, serveur muet, poste débranché, panne d'une seule adresse.
// L'écran reprend sans rechargement, aucune saisie n'est perdue et aucune action ne part toute seule. Personnes fictives.
// CHU_API_CONTROL=<script> : arrête et relance vraiment l'API (« script api-stop », « script api-start ») ; sinon la panne
// est imitée dans le navigateur, comme la montre un relais dont le serveur est arrêté.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { api, chromium, login, PORTAL, settled, shot } from "./lib.mjs";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const suffix = String(Date.now()).slice(-6);
const NAME = `Coupure${suffix}`;
const control = process.env.CHU_API_CONTROL;
const SERVER = /\/(api\/|health$)/;
const only = (url) => SERVER.test(url.pathname);
const gone = (r) => r.fulfill({ status: 502, contentType: "text/html", body: "<html>502</html>" });

const stop = async (...pages) => {
  if (control) execFileSync("bash", [control, "api-stop"], { stdio: "ignore" });
  else for (const p of pages) await p.context().route(only, gone);
};
const start = async (...pages) => {
  if (control) execFileSync("bash", [control, "api-start"], { stdio: "ignore" });
  else for (const p of pages) await p.context().unroute(only);
};
const nav = (page, name) =>
  page.locator("nav[aria-label='principal'] button", { hasText: name }).first().click();
const banner = (page, kind) => page.locator(`[data-net='${kind}'][role=alert]`);
const field = (page, label) => page.locator(`label:text-is("${label}") input`).first();
const clean = async (page, what) => {
  await settled(page);
  if (!(await page.evaluate(() => Boolean(window.axe)))) await page.addScriptTag({ path: axePath });
  const bad = await page.evaluate(async () => {
    const r = await window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa"] });
    return r.violations.map((v) => `${v.id} : ${v.nodes[0]?.html.slice(0, 160)}`);
  });
  assert.deepEqual(bad, [], `accessibilité ${what}`);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(wide <= 0, `${what} déborde de ${wide} px`);
};

const browser = await chromium.launch();
let step = "";
let stopped = false;
try {
  step = "serveur arrêté";
  const desk = await login(browser, "dev-reception");
  const doctor = await login(browser, "dev-doctor");
  const ar = await login(browser, "dev-nurse", "ar", { width: 360, height: 780 }, "dark");
  const home = await (await browser.newContext()).newPage();
  await home.goto(`${PORTAL}/patient`);
  await desk.waitForTimeout(2_500); // tous les écrans du rôle sont chargés d'avance
  let reloads = 0;
  for (const p of [desk, doctor, ar]) p.on("load", () => (reloads += 1));
  const writes = [];
  const calls = [];
  desk.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/api/patients")) writes.push(r.url());
  });
  doctor.on("request", (r) => {
    if (only(new URL(r.url()))) calls.push({ at: Date.now(), path: new URL(r.url()).pathname });
  });
  await desk.click("text=Nouveau patient");
  await field(desk, "Prénom").fill("Hodan");
  await field(desk, "Nom").fill(NAME);
  await field(desk, "Date de naissance").fill("1991-02-03");
  stopped = true;
  await stop(desk, doctor, ar);
  await desk.click("button:has-text('Enregistrer')");
  await desk.locator("main [role=alert]:has-text('Le serveur ne répond pas')").waitFor();
  assert.equal(writes.length, 1);
  await Promise.all([desk, doctor, ar].map((p) => banner(p, "unreachable").waitFor()));
  assert.match(await banner(desk, "unreachable").textContent(), /échange réussi à \d\d:\d\d/);
  await shot(desk, "coupure-reception");
  await clean(desk, "serveur arrêté");
  await shot(ar, "coupure-ar");
  await clean(ar, "serveur arrêté, arabe, téléphone, sombre");
  // Un écran ouvert pendant la panne dit qu'il n'a pas pu lire, jamais qu'il n'y a personne.
  await nav(doctor, "Urgences");
  await doctor.locator("main .error:has-text('pas pu être lue')").first().waitFor();
  assert.equal(await doctor.getByText("Aucun patient aux urgences").count(), 0, "pas lu ≠ vide");
  await shot(doctor, "coupure-medecin");
  console.log("OK serveur arrêté : dit sur chaque poste, saisie conservée");

  step = "essais espacés";
  const from = Date.now();
  await doctor.waitForTimeout(24_000);
  const probes = calls.filter((c) => c.at >= from && c.path === "/health").length;
  assert.ok(probes >= 1 && probes <= 4, `${probes} contrôles du serveur en 24 s`);
  const perPath = new Map();
  for (const c of calls.filter((x) => x.at >= from))
    perPath.set(c.path, (perPath.get(c.path) ?? 0) + 1);
  const most = Math.max(...perPath.values());
  assert.ok(most <= 4, `une adresse redemandée ${most} fois en 24 s`);
  assert.equal(writes.length, 1, "aucune action ne repart toute seule");
  console.log(`OK essais espacés : au plus ${most} par adresse en 24 s`);

  step = "retour du serveur";
  await start(desk, doctor, ar);
  stopped = false;
  await desk.waitForTimeout(control ? 4_000 : 0);
  await banner(desk, "unreachable").locator("button").click();
  await desk.locator(".toast", { hasText: "Connexion rétablie" }).waitFor();
  await Promise.all(
    [desk, doctor, ar].map((p) =>
      banner(p, "unreachable").waitFor({ state: "detached", timeout: 45_000 }),
    ),
  );
  await doctor.locator("main .error").first().waitFor({ state: "detached" });
  await shot(desk, "coupure-retour");
  assert.equal(writes.length, 1, "le retour ne rejoue pas l'enregistrement");
  assert.equal(await field(desk, "Nom").inputValue(), NAME, "la saisie est conservée");
  await desk.click("button:has-text('Enregistrer')");
  await desk.waitForSelector(`h2:has-text('${NAME}')`);
  const { data } = await api("dev-reception", `/api/patients?q=${NAME}`);
  // La recherche tolère les fautes de frappe : on compte le nom exact.
  const mine = data.results.filter((p) => p.familyName === NAME);
  assert.equal(mine.length, 1, "un seul dossier créé");
  assert.equal(reloads, 0, "aucun rechargement");
  console.log("OK retour : écrans repris sans rechargement, un seul dossier créé");

  step = "lecture unique";
  await doctor.context().route("**/api/catalog/departments", gone);
  await doctor.reload();
  await nav(doctor, "Urgences");
  await doctor.waitForTimeout(4_000);
  assert.equal(
    await doctor.locator("[data-net]").count(),
    0,
    "une adresse en panne ≠ serveur arrêté",
  );
  await doctor.context().unroute("**/api/catalog/departments");
  console.log("OK une seule adresse en panne : pas de fausse alerte");

  step = "serveur muet";
  await ar.context().route(only, () => {});
  await banner(ar, "unreachable").waitFor({ timeout: 40_000 });
  await ar.context().unroute(only);
  await banner(ar, "unreachable").locator("button").click();
  await banner(ar, "unreachable").waitFor({ state: "detached" });
  await ar.locator("main .error").first().waitFor({ state: "detached" });
  console.log("OK serveur muet : repéré sans attendre la fin de l'appel, écran repris");

  step = "poste débranché";
  await desk.context().setOffline(true);
  await banner(desk, "offline").waitFor();
  assert.match(await banner(desk, "offline").textContent(), /Pas de réseau/);
  await desk.context().setOffline(false);
  await banner(desk, "offline").waitFor({ state: "detached" });
  console.log("OK poste débranché : message distinct, reprise dès le retour");

  step = "espace patient";
  await home.context().route(only, gone);
  await home.locator("input").first().fill("CHU-0000000");
  await home.locator("form button, .login button").first().click();
  await banner(home, "unreachable").waitFor();
  await clean(home, "espace patient");
  await shot(home, "coupure-patient");
  await home.context().unroute(only);
  await banner(home, "unreachable").locator("button").click();
  await banner(home, "unreachable").waitFor({ state: "detached" });
  console.log("OK espace patient : prévenu lui aussi");
} catch (e) {
  console.error(`ÉCHEC à l'étape « ${step} »`);
  let n = 0;
  for (const c of browser.contexts())
    for (const p of c.pages()) await shot(p, `coupure-echec-${(n += 1)}`);
  throw e;
} finally {
  if (stopped && control) execFileSync("bash", [control, "api-start"], { stdio: "ignore" });
  await browser.close();
}
console.log("Pertes de réseau courtes : tout est passé.");
