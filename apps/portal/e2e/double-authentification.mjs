// Double authentification (P8-04), sur un vrai Keycloak : l'outil tools/security pose les réglages, un rôle sensible enregistre son
// téléphone puis donne un code à chaque connexion, un médecin n'est pas concerné, un administrateur remplace un téléphone perdu.
// Les comptes d'essai sont gardés et le parcours d'origine est remis à la fin : les autres scénarios se connectent sans code.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  checkKeycloak,
  connect,
  FLOW,
  harden,
  useDefaultFlow,
} from "../../../tools/security/src/keycloak.ts";
import {
  api,
  chromium,
  confirmed,
  KEYCLOAK,
  kcAdmin,
  login,
  PASSWORD,
  PORTAL,
  shot,
} from "./lib.mjs";

/** Code à 6 chiffres d'une application de codes (RFC 6238), à partir de la clé affichée par Keycloak. */
function code(secret, at = Date.now()) {
  const bits = [...secret.replace(/\s/g, "")]
    .map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
/** Keycloak refuse un code déjà servi : attendre le suivant. */
const nextCode = async (secret, used) => {
  while (code(secret) === used) await new Promise((r) => setTimeout(r, 500));
  return code(secret);
};

const kc = connect({ url: KEYCLOAK, username: "admin", password: `adm-${PASSWORD}` });
const browser = await chromium.launch();
/** Nouvelle session, mot de passe donné ; la suite dépend du compte. */
const password = async (user) => {
  const page = await (await browser.newContext()).newPage();
  await page.goto(PORTAL);
  await page.fill("#username", user);
  await page.fill("#password", PASSWORD);
  await page.click("#kc-login");
  return page;
};
const enroll = async (page) => {
  await page.locator("#saveTOTPBtn").waitFor();
  await page.locator("#mode-manual").click();
  const secret = await page.locator("#kc-totp-secret-key").textContent();
  const first = code(secret);
  await page.fill("#totp", first);
  await page.fill("#userLabel", "Téléphone fictif");
  await page.click("#saveTOTPBtn");
  await page.locator(".shell").waitFor();
  return { secret, used: first };
};

let step = "contrôle avant réglage";
try {
  const bad = (await checkKeycloak(kc)).filter((c) => !c.ok).map((c) => c.name);
  assert.ok(bad.includes("Double authentification en service"));
  assert.ok(bad.includes("Aucun compte d'essai dev-*"));
  assert.ok(bad.includes("Aucun client d'essai chu-dev-cli"));

  step = "réglages, rejouables";
  await harden(kc, { keepTestAccounts: true });
  await harden(kc, { keepTestAccounts: true });
  const after = (await checkKeycloak(kc)).filter((c) => !c.ok).map((c) => c.name);
  assert.deepEqual(after, [
    "Aucun compte d'essai dev-*",
    "Aucun client d'essai chu-dev-cli",
    "Adresses de retour du portail en https, sans joker de domaine",
  ]);
  console.log(
    "OK réglages posés deux fois sans erreur ; le contrôle ne signale plus que l'installation d'essai",
  );

  step = "première connexion d'un rôle sensible";
  const first = await password("dev-pharmacy");
  await first.locator("#saveTOTPBtn").waitFor();
  assert.equal(await first.locator(".shell").count(), 0, "pas d'accès sans téléphone enregistré");
  await shot(first, "double-auth-enregistrer");
  const phone = await enroll(first);
  await first.context().close();
  console.log("OK première connexion : le téléphone doit être enregistré avant d'entrer");

  step = "connexions suivantes";
  const second = await password("dev-pharmacy");
  await second.locator("#otp").waitFor();
  await second.fill("#otp", "000000");
  await second.click("#kc-login");
  await second
    .locator("#input-error-otp-code, #input-error, .pf-v5-c-helper-text__item-text")
    .first()
    .waitFor();
  assert.equal(await second.locator(".shell").count(), 0, "un code faux ne passe pas");
  await second.fill("#otp", await nextCode(phone.secret, phone.used));
  await second.click("#kc-login");
  await second.locator(".shell").waitFor();
  await second.context().close();
  console.log("OK code demandé à chaque connexion, code faux refusé");

  step = "rôle non concerné";
  const doctor = await password("dev-doctor");
  await doctor.locator(".shell").waitFor();
  await doctor.context().close();
  console.log("OK le médecin se connecte comme avant");

  step = "médecin volontaire";
  const [doc] = await kcAdmin("GET", "/users?username=dev-doctor2&exact=true");
  await kcAdmin("PUT", `/users/${doc.id}`, { ...doc, requiredActions: ["CONFIGURE_TOTP"] });
  const own = await password("dev-doctor2");
  const mine = await enroll(own);
  await own.context().close();
  const back = await password("dev-doctor2");
  await back.locator("#otp").waitFor();
  await back.fill("#otp", await nextCode(mine.secret, mine.used));
  await back.click("#kc-login");
  await back.locator(".shell").waitFor();
  await back.context().close();
  console.log(
    "OK un médecin qui a choisi d'enregistrer un téléphone donne aussi un code, une seule fois",
  );

  step = "téléphone perdu";
  await useDefaultFlow(kc); // l'administrateur du scénario se connecte sans code
  const adm = await login(browser, "dev-admin");
  await kc.send("PUT", "", { browserFlow: FLOW });
  await adm.click("nav[aria-label='principal'] button:has-text('Comptes')");
  const row = adm.locator("[data-user='dev-pharmacy']");
  await row.waitFor();
  const reset = row.getByRole("button", { name: "Réinitialiser le téléphone" });
  assert.equal(await reset.isDisabled(), true, "motif obligatoire");
  await row.locator("input[aria-label='Motif (obligatoire)']").fill("Téléphone perdu");
  await confirmed(adm, () => reset.click(), /Oublier le téléphone de dev-pharmacy/);
  await adm.locator("[role=status]:has-text('Téléphone oublié')").waitFor();
  const [user] = await kcAdmin("GET", "/users?username=dev-pharmacy&exact=true");
  const left = await kcAdmin("GET", `/users/${user.id}/credentials`);
  assert.deepEqual(
    left.map((c) => c.type),
    ["password"],
  );
  const again = await password("dev-pharmacy");
  await again.locator("#saveTOTPBtn").waitFor();
  console.log("OK téléphone perdu : réinitialisé dans « Comptes », un nouveau est demandé");
  const me = (await api("dev-admin", "/api/me", { expect: 200 })).data;
  assert.ok(me.roles.includes("admin") && !me.roles.includes("double-authentification"));
  console.log("OK double authentification");
} catch (error) {
  error.message = `[${step}] ${error.message}`;
  throw error;
} finally {
  await useDefaultFlow(kc).catch(() => undefined);
  // Les comptes retrouvent leur état : sans téléphone enregistré, dans le parcours d'origine.
  for (const name of ["dev-pharmacy", "dev-doctor2"]) {
    const [user] = await kcAdmin("GET", `/users?username=${name}&exact=true`);
    for (const c of await kcAdmin("GET", `/users/${user.id}/credentials`))
      if (c.type !== "password") await kcAdmin("DELETE", `/users/${user.id}/credentials/${c.id}`);
  }
  await browser.close();
}
