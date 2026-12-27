/* global window, innerWidth */
// Registre des patients (P1-05) : doublons, fusion, import avec essai, rappels, correction d'identité ; arabe, téléphone.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { api, chromium, confirmed, login, shot, settled } from "./lib.mjs";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const suffix = String(Date.now()).slice(-6);
const clean = async (page, what) => {
  await settled(page);
  if (!(await page.evaluate(() => Boolean(window.axe)))) await page.addScriptTag({ path: axePath });
  const bad = await page.evaluate(async () => {
    const r = await window.axe.run("main", { runOnly: ["wcag2a", "wcag2aa", "wcag21aa"] });
    return r.violations.map((v) => `${v.id} : ${v.nodes[0]?.html.slice(0, 160)}`);
  });
  assert.deepEqual(bad, [], `accessibilité ${what}`);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(wide <= 0, `${what} déborde de ${wide} px`);
};
const create = async (givenName, familyName, birthDate, phone) =>
  (
    await api("dev-reception", "/api/patients", {
      method: "POST",
      body: { givenName, familyName, sex: "female", birthDate, phone, confirmNotDuplicate: true },
      expect: 201,
    })
  ).data;
const search = async (q) =>
  (await api("dev-reception", `/api/patients?q=${encodeURIComponent(q)}`, { expect: 200 })).data
    .results;
// Un nom sans chiffre, propre à cet essai : la recherche compare des lettres.
const word = [...suffix].map((d) => "bcdfghjklm"[Number(d)] + "a").join("");
const FAMILY = word[0].toUpperCase() + word.slice(1);

const one = await create("Hodan", FAMILY, "1990-04-02", `77${suffix}`);
const two = await create("Hodane", FAMILY, "1990-04-02", `77${suffix}`);
const twinA = await create("Hasna", `${FAMILY} Guedi`, "2015-06-06", `78${suffix}`);
const twinB = await create("Hasno", `${FAMILY} Guedi`, "2015-06-06", `78${suffix}`);
await api("dev-reception", `/api/patients/${two.id}/preferences`, {
  method: "PUT",
  body: { reminderOptOut: true },
  expect: 200,
});

const browser = await chromium.launch();
try {
  const admin = await login(browser, "dev-admin");
  const nav = admin.locator("nav button:has-text('Registre des patients')");
  await nav.click();

  // 1. Fusion : la paire est proposée, comparée, puis fusionnée avec un motif.
  const pairOf = (a, b) =>
    admin.locator(
      `[data-pair='${a.identifier} ${b.identifier}'], [data-pair='${b.identifier} ${a.identifier}']`,
    );
  await pairOf(one, two).waitFor();
  await shot(admin, "pat-1-liste");
  await clean(admin, "doublons");
  await pairOf(one, two).locator("button").click();
  const compare = admin.locator("[data-comparing]");
  const go = compare.locator("[data-merge]");
  await go.waitFor();
  assert.equal(await go.isDisabled(), true, "dossier à garder demandé");
  await compare.locator(`[data-keep='${one.identifier}']`).check();
  assert.equal(await go.isDisabled(), true, "motif demandé");
  await compare.locator("[data-merge-reason]").fill("Même personne, carte présentée");
  await clean(admin, "comparaison");
  await shot(admin, "pat-2-comparer");
  await confirmed(admin, () => go.click(), new RegExp(`${two.identifier}.*${one.identifier}`));
  await admin.locator(`text=Dossier ${two.identifier} fusionné`).first().waitFor();
  const old = (await api("dev-reception", `/api/patients/${two.identifier}`, { expect: 200 })).data;
  assert.equal(old.id, one.id, "l'ancien numéro ouvre le dossier gardé");
  assert.equal(old.reminderOptOut, true, "le refus des rappels est gardé");
  console.log("  ✔ doublon proposé, comparé, fusionné ; ancien numéro valable");

  await pairOf(twinA, twinB).locator("button").click();
  await compare.locator("[data-distinct]").click();
  await admin.locator("text=Décision enregistrée").first().waitFor();
  await pairOf(twinA, twinB).waitFor({ state: "detached" });
  console.log("  ✔ jumelles : la paire n'est plus proposée");

  const manual = admin.locator("[data-manual]");
  for (const [i, p] of [one, one].entries()) {
    await manual.locator(`[data-side='${i}'] input`).fill(p.identifier);
    await manual.locator(`[data-side='${i}'] .row:has-text('${p.identifier}')`).click();
  }
  await manual.locator("text=deux fois le même dossier").waitFor();
  await manual.locator("[data-side='1'] button").click();
  await manual.locator("[data-side='1'] input").fill(twinA.identifier);
  await manual.locator(`[data-side='1'] .row:has-text('${twinA.identifier}')`).click();
  await manual.locator("[data-compare]").click();
  await compare.locator(`[data-keep='${twinA.identifier}']`).waitFor();
  await compare.locator("button:has-text('Retour à la liste')").click();
  console.log("  ✔ comparaison par recherche ; deux fois le même dossier refusé");

  // 2. Import : fichier d'un vieux tableur français (points-virgules, Windows-1252). L'essai n'écrit rien.
  await admin.locator("[data-tab='import']").click();
  const attempt = admin.locator("[data-import-try]");
  assert.equal(await attempt.isDisabled(), true);
  const csv = [
    "id_externe;prenom;nom;sexe;date_naissance;age_estime;telephone",
    `N-${suffix};Zéïnab;Reprise ${FAMILY};F;02/03/1981;;`,
    `D-${suffix};Hodan;${FAMILY};F;02/04/1990;;77${suffix}`,
    `X-${suffix};Sans;Sexe;?;01/01/1980;;`,
  ].join("\r\n");
  const file = { name: "registre.csv", mimeType: "text/csv", buffer: Buffer.from(csv, "latin1") };
  await admin.locator("[data-import-file]").setInputFiles(file);
  await attempt.click();
  const report = admin.locator("[data-import-report]");
  await report.locator("[data-invalid-line='4']:has-text('Sexe')").waitFor();
  await report.locator(`[data-duplicate-line='3']:has-text('${one.identifier}')`).waitFor();
  assert.equal(
    (await search(`Reprise ${FAMILY}`)).filter((p) => p.givenName === "Zéïnab").length,
    0,
  );
  await clean(admin, "essai d'import");
  await shot(admin, "pat-3-essai");
  // Un autre fichier efface l'essai : on n'importe jamais un contenu qui n'a pas été essayé.
  await admin.locator("[data-import-file]").setInputFiles({ ...file, name: "autre.csv" });
  await report.waitFor({ state: "detached" });
  await attempt.click();
  await confirmed(
    admin,
    () => report.locator("[data-import-apply]").click(),
    /Créer 1 dossiers? de patients?/,
  );
  await report.locator("text=Import terminé").waitFor();
  const found = (await search(`Reprise ${FAMILY}`)).find((p) => p.givenName === "Zéïnab");
  assert.equal(found?.birthDate, "1981-03-02", "accents et date du tableur bien lus");
  const [saved] = await Promise.all([
    admin.waitForEvent("download"),
    report.locator("[data-import-left]").click(),
  ]);
  assert.equal(saved.suggestedFilename(), "lignes-a-revoir.csv");
  console.log("  ✔ import : essai sans écriture, puis application ; lignes à revoir téléchargées");

  // 3. Accueil : rappels et correction d'identité.
  const desk = await login(browser, "dev-reception");
  assert.equal(await desk.locator("nav button:has-text('Registre des patients')").count(), 0);
  await desk
    .locator('main input[aria-label="Nom, identifiant ou téléphone"]')
    .first()
    .fill(one.identifier);
  await desk.locator(`.row:has-text('${one.identifier}')`).click();
  const box = desk.locator("[data-no-reminder]");
  assert.equal(await box.isChecked(), true);
  await box.click();
  await desk.locator("text=recevra de nouveau les rappels").first().waitFor();
  const fix = desk.locator("[data-correct-identity]");
  await fix.locator("summary").click();
  await fix.locator("[name='fix-phone']").fill(`79${suffix}`);
  assert.equal(await fix.locator("[data-save-identity]").isDisabled(), true, "motif demandé");
  await fix.locator("[name='fix-reason']").fill("Nouveau numéro");
  await fix.locator("[data-save-identity]").click();
  await fix.locator(`[data-correction]:has-text('77${suffix}')`).waitFor();
  const now = (await api("dev-reception", `/api/patients/${one.id}`, { expect: 200 })).data;
  assert.equal(now.phone, `79${suffix}`);
  assert.equal(now.reminderOptOut, false);
  await clean(desk, "fiche patient");
  await shot(desk, "pat-4-accueil");
  console.log("  ✔ rappels et téléphone corrigés à l'accueil, ancienne valeur gardée");

  // 4. Arabe sur téléphone.
  const phone = await login(browser, "dev-admin", "ar", { width: 390, height: 844 });
  await phone.locator("nav[aria-label] button:has-text('سجل المرضى')").first().click();
  await phone.locator("[data-manual]").waitFor();
  await clean(phone, "doublons en arabe");
  await shot(phone, "pat-5-ar-doublons");
  await phone.locator("[data-tab='import']").click();
  await phone.locator("[data-import-file]").setInputFiles(file);
  await phone.locator("[data-import-try]").click();
  await phone.locator("[data-import-report]").waitFor();
  await clean(phone, "import en arabe");
  await shot(phone, "pat-6-ar-import");
  console.log("  ✔ arabe, téléphone");
} finally {
  await browser.close();
}
console.log("OK : doublons, import, rappels et identité vérifiés.");
