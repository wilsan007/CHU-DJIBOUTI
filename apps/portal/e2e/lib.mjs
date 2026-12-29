// Outils communs des tests de bout en bout : jetons Keycloak, appels d'API, connexion dans le navigateur.
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { withCoverage } from "../../../tools/coverage/src/browser.mjs";

const require = createRequire(import.meta.url);
const { chromium: plain } = require("playwright");
/** Avec COVERAGE_DIR, chaque page note le code du portail qu'elle exécute (docs/tests/couverture.md). */
export const chromium = process.env.COVERAGE_DIR
  ? withCoverage(plain, process.env.COVERAGE_DIR)
  : plain;

export const PORTAL = process.env.PORTAL_URL ?? "http://localhost:8080";
export const KEYCLOAK = process.env.KEYCLOAK_URL ?? "http://localhost:8081";
export const PASSWORD = process.env.CHU_DEV_USER_PASSWORD;
export const SHOTS = process.env.SHOTS_DIR;
if (!PASSWORD) throw new Error("CHU_DEV_USER_PASSWORD est obligatoire");

export async function token(user) {
  const res = await fetch(`${KEYCLOAK}/realms/chu/protocol/openid-connect/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "password",
      client_id: "chu-dev-cli",
      username: user,
      password: PASSWORD,
    }),
  });
  return (await res.json()).access_token;
}

/** Appel direct de l'API (préparation des données, vérifications) en tant que `user` (compte dev-*). */
export async function api(user, path, { method = "GET", body, csv, expect } = {}) {
  const headers = { authorization: `Bearer ${await token(user)}` };
  if (csv !== undefined) headers["content-type"] = "text/csv";
  else if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${PORTAL}${path}`, {
    method,
    headers,
    body: csv ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (expect !== undefined) assert.equal(res.status, expect, `${method} ${path} : ${text}`);
  return { status: res.status, data };
}

export async function login(
  browser,
  user,
  lang = "fr",
  viewport = { width: 1200, height: 900 },
  colorScheme = "light",
) {
  const context = await browser.newContext({ viewport, colorScheme });
  await context.addInitScript((l) => {
    try {
      localStorage.setItem("lang", l);
    } catch {
      // sans importance
    }
  }, lang);
  const page = await context.newPage();
  page.on("dialog", (d) => void d.accept()); // « quitter la page ? » du navigateur quand une saisie est en cours
  await page.goto(PORTAL);
  await page.waitForSelector("#username");
  await page.fill("#username", user);
  await page.fill("#password", PASSWORD);
  await page.click("#kc-login");
  await page.waitForSelector(".shell");
  // Le cadre s'affiche avant la réponse de /api/me : attendre que le menu du rôle soit là.
  await page.waitForSelector("nav[aria-label='principal'] button");
  return page;
}

/**
 * Confirmation avant une action grave : la boîte s'ouvre avec le bon texte, « Annuler » a le focus (la touche Entrée d'une
 * douchette ne confirme rien), Échap la ferme SANS rien envoyer à l'API ; puis l'action est redemandée et confirmée.
 */
export async function confirmed(page, click, text) {
  const box = page.locator("dialog[data-confirm]");
  const writes = [];
  const onRequest = (r) => {
    if (r.method() !== "GET" && r.url().includes("/api/")) writes.push(`${r.method()} ${r.url()}`);
  };
  page.on("request", onRequest);
  await click();
  await box.waitFor();
  assert.match(await box.textContent(), text);
  assert.equal(
    await box.locator("[data-confirm-no]").evaluate((b) => b === document.activeElement),
    true,
    "« Annuler » doit avoir le focus",
  );
  await page.keyboard.press("Escape");
  await box.waitFor({ state: "detached" });
  await page.waitForTimeout(150);
  page.off("request", onRequest);
  assert.deepEqual(writes, [], "rien ne part sans confirmation");
  await click();
  await box.locator("[data-confirm-yes]").click();
  await box.waitFor({ state: "detached" });
}

export const shot = async (page, name) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

/** Attend la fin des animations (300 ms) : un contraste mesuré pendant un fondu ne dit rien de l'écran que l'on lit. */
export const settled = (page) =>
  page.waitForFunction(
    () =>
      document
        .getAnimations()
        .every(
          (a) =>
            a.playState !== "running" || !Number.isFinite(a.effect?.getComputedTiming().endTime),
        ),
    undefined,
    { timeout: 8000 },
  );

/**
 * Étapes indépendantes : une étape en échec est affichée, les suivantes sont jouées quand même, et `finish()` échoue s'il y en a.
 * STEP="texte" n'en joue qu'une (mise au point).
 */
export function steps() {
  const failed = [];
  return {
    step: async (name, run) => {
      if (process.env.STEP && !name.includes(process.env.STEP)) return;
      try {
        await run();
        console.log(`  ✔ ${name}`);
      } catch (e) {
        failed.push(name);
        console.error(`  ✘ ${name}\n${e?.stack ?? e}`);
      }
    },
    finish: () => assert.deepEqual(failed, [], "étapes en échec"),
  };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const ACTS_CSV = `code,libelle_fr,libelle_ar,tarif_fdj,service,categorie,responsable,date_maj
CONS-GEN,Consultation générale,استشارة عامة,2000,CONS,consultation,Responsable test,2026-11-01
LAB-GLY,Glycémie,سكر الدم,1500,LAB,laboratoire,Responsable test,2026-11-01
IMG-RX,Radiographie,تصوير بالأشعة,6000,IMG,imagerie,Responsable test,2026-11-01
`;
export const PAYERS_CSV = `code,libelle_fr,libelle_ar,part_patient,responsable,date_maj
DIRECT,Paiement direct,دفع مباشر,1,Responsable test,2026-11-01
`;
export const DIAGNOSES_CSV = `code,libelle_fr,libelle_ar
E11,Diabète de type 2 (exemple de test),داء السكري من النوع 2 (مثال اختبار)
J06,Infection aiguë des voies respiratoires supérieures (exemple de test),التهاب الجهاز التنفسي العلوي (مثال اختبار)
`;
export const DRUGS_CSV = `code,dci,forme,dosage,libelle_ar,classe_allergie,classe_interaction,responsable,date_maj
AMO-500,Amoxicilline,Gélule,500 mg,أموكسيسيلين,penicillin,,Pharmacien test,2026-11-01
PAR-500,Paracétamol,Comprimé,500 mg,باراسيتامول,,,Pharmacien test,2026-11-01
`;
export const LAB_TESTS_CSV = `code,loinc,act_code,libelle_fr,libelle_ar,echantillon,unite,type_valeur,responsable,date_maj
GLY,2345-7,LAB-GLY,Glycémie,سكر الدم,Sérum,mmol/L,numeric,Biologiste test,2026-11-01
`;

/** Catalogues FICTIFS de test, chargés par les comptes qui en ont le droit (idempotent). */
export async function importCatalogs() {
  await api("dev-admin", "/api/catalog/payers/import", {
    method: "POST",
    csv: PAYERS_CSV,
    expect: 200,
  });
  await api("dev-admin", "/api/catalog/acts/import", {
    method: "POST",
    csv: ACTS_CSV,
    expect: 200,
  });
  await api("dev-admin", "/api/catalog/diagnoses/import", {
    method: "POST",
    csv: DIAGNOSES_CSV,
    expect: 200,
  });
  await api("dev-admin", "/api/catalog/drugs/import", {
    method: "POST",
    csv: DRUGS_CSV,
    expect: 200,
  });
  await api("dev-biologist", "/api/lab/tests/import", {
    method: "POST",
    csv: LAB_TESTS_CSV,
    expect: 200,
  });
}

export const cardPayload = async (patientId) =>
  (await api("dev-reception", `/api/patients/${patientId}/card`, { expect: 200 })).data.payload;

/** Administration Keycloak (compte de service `chu-admin-api`) : remise en état des comptes de test entre deux exécutions. */
export async function kcAdmin(method, path, body) {
  const secret = process.env.CHU_ADMIN_CLIENT_SECRET;
  if (!secret) throw new Error("CHU_ADMIN_CLIENT_SECRET est obligatoire");
  const t = await (
    await fetch(`${KEYCLOAK}/realms/chu/protocol/openid-connect/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: "chu-admin-api",
        client_secret: secret,
      }),
    })
  ).json();
  const res = await fetch(`${KEYCLOAK}/admin/realms/chu${path}`, {
    method,
    headers: { authorization: `Bearer ${t.access_token}`, "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

/** Remise à zéro des alertes de valeur critique d'un compte (les scénarios précédents en laissent) pour que le test ne lise que les siennes. */
export async function clearCriticalNotifications(user) {
  const { data } = await api(user, "/api/lab/notifications?open=true");
  for (const n of data?.notifications ?? [])
    await api(user, `/api/lab/notifications/${n.id}/acknowledge`, { method: "POST", body: {} });
}

/** Encaisse à la caisse toutes les factures en attente d'un patient (l'admission doit être payée avant la consultation). */
export async function payPending(patientId) {
  const { data } = await api(
    "dev-cashier",
    `/api/billing/invoices?status=pending&patientId=${patientId}`,
  );
  for (const inv of data.invoices)
    await api("dev-cashier", `/api/billing/invoices/${inv.id}/pay`, {
      method: "POST",
      body: { method: "cash", receivedAmount: 1_000_000 },
      expect: 200,
    });
}
