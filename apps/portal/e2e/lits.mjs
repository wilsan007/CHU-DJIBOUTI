// Lits par service, étage et chambre : l'administrateur range un lit, l'infirmier déplie jusqu'au patient, la direction
// voit les mêmes nombres sans aucun nom.
import assert from "node:assert/strict";
import { api, chromium, importCatalogs, login, shot, sleep } from "./lib.mjs";

const suffix = String(Date.now()).slice(-6);
const ward = `Essai ${suffix}`;
const bedCode = (n) => `E2E-${suffix}-${n}`;
await importCatalogs();
await api("dev-admin", "/api/catalog/acts/import", {
  method: "POST",
  csv: "code,libelle_fr,libelle_ar,tarif_fdj,service,categorie,responsable,date_maj\nHOSP-1J,Hospitalisation par jour,إيواء ليوم واحد,10000,HOSP,hospitalisation,Responsable test,2026-11-01\n",
  expect: 200,
});

const browser = await chromium.launch();
try {
  // 1. L'administrateur crée deux lits dans une chambre, puis en range un troisième resté sans étage.
  const admin = await login(browser, "dev-admin");
  await admin.click("nav[aria-label='principal'] button:has-text('Catalogues')");
  await admin.click("[data-tab='beds']");
  const form = admin.locator("[data-new-bed]");
  await form.locator("summary").click();
  await form.locator("label:has-text('Code') input").fill(bedCode(1));
  await form.locator("label:has-text('Service') input").fill(ward);
  await form.locator("label:has-text('Étage') select").selectOption("2");
  await form.locator("label:has-text('Chambre') input").fill("204");
  await form.locator("label:has-text('Nom du lit') input").fill("Lit 1");
  await form.locator("button:has-text('Créer le lit')").click();
  await admin.locator(`text=Lit ${bedCode(1)} créé.`).waitFor();
  for (const [n, place] of [
    [2, { floor: 2, room: "204" }],
    [3, {}],
  ])
    await api("dev-admin", "/api/beds", {
      method: "POST",
      body: { code: bedCode(n), ward, label: `Lit ${n}`, ...place },
      expect: 201,
    });
  await admin.reload();
  await admin.click("nav[aria-label='principal'] button:has-text('Catalogues')");
  await admin.click("[data-tab='beds']");
  await admin.click(`[data-fold='${ward}'] > h3 > button`);
  const third = admin.locator(`[data-bed='${bedCode(3)}']`);
  assert.equal(
    await admin.locator(`[data-fold='${ward}/?'] [data-bed]`).count(),
    1,
    "le lit sans étage est rangé à part, pas oublié",
  );
  await third.locator("summary").click();
  await third.locator("label:has-text('Étage') select").selectOption("0");
  await third.locator("button:has-text('Enregistrer')").click();
  await admin.locator(`[data-fold='${ward}/0'] [data-bed='${bedCode(3)}']`).waitFor();
  console.log("  ✔ administrateur : lits créés et rangés par service, étage et chambre");

  // 2. Un patient fictif entre au lit 1.
  const patient = (
    await api("dev-reception", "/api/patients", {
      method: "POST",
      body: {
        givenName: "Lit",
        familyName: `Essai${suffix}`,
        sex: "female",
        birthDate: "1980-02-03",
        phone: `0077${suffix}2`,
        confirmNotDuplicate: true,
      },
      expect: 201,
    })
  ).data;
  const adm = (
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
  const stay = (
    await api("dev-doctor", "/api/stays", {
      method: "POST",
      body: {
        patientId: patient.id,
        encounterId: adm.encounter.id,
        items: [{ actCode: "HOSP-1J", quantity: 1 }],
        emergency: { justification: "Essai automatique du plan des lits" },
      },
      expect: 201,
    })
  ).data;
  let entered = 0;
  for (let i = 0; i < 40 && entered !== 200; i += 1) {
    entered = (
      await api("dev-nurse", `/api/stays/${stay.id}/admit`, {
        method: "POST",
        body: { bedCode: bedCode(1) },
      })
    ).status;
    if (entered !== 200) await sleep(300);
  }
  assert.equal(entered, 200, "entrée au lit");

  // 3. L'infirmier : replié, le service donne déjà ses nombres ; déplié, on va jusqu'au patient et à son séjour.
  const nurse = await login(browser, "dev-nurse");
  await nurse.click("nav[aria-label='principal'] button:has-text('Hospitalisation')");
  await nurse.click("[data-tab='beds']");
  const row = nurse.locator(`[data-fold='${ward}']`);
  await row.waitFor();
  assert.equal(await row.locator("[data-bed]").count(), 0, "replié : aucun lit affiché");
  assert.deepEqual(
    [await row.getAttribute("data-taken"), await row.getAttribute("data-total")],
    ["1", "3"],
  );
  const button = row.locator("> h3 > button");
  assert.equal(await button.getAttribute("aria-expanded"), "false");
  await button.press("Enter");
  assert.equal(await button.getAttribute("aria-expanded"), "true", "s'ouvre au clavier");
  assert.match(await row.locator("[data-room='204'] h5").textContent(), /Chambre 204\s*1 \/ 2/);
  await shot(nurse, "lits-1-hospitalisation");
  await row.locator(`[data-bed='${bedCode(1)}'] button`, { hasText: `Essai${suffix}` }).click();
  const panel = nurse.locator(`[data-stay-panel='${stay.number}']`);
  await panel.waitFor();
  await panel.locator(`text=${ward} · Étage 2 · Chambre 204 · Lit 1`).waitFor();
  await nurse.click("[data-tab='beds']");
  await row.locator(`[data-bed='${bedCode(2)}']`).waitFor();
  console.log("  ✔ infirmier : 1 lit occupé sur 3, chambre 204 à 1 sur 2, un clic ouvre le séjour");

  // 4. La direction : mêmes nombres, totaux cohérents, box des urgences à part, aucun nom.
  const dir = await login(browser, "dev-direction");
  await dir.click("[data-tile='occupiedBeds'] button");
  const tree = dir.locator("[data-beds-by-ward]");
  const seen = tree.locator(`[data-fold='${ward}']`);
  await seen.waitFor();
  const numbers = await tree
    .locator(".fold.ward")
    .evaluateAll((all) =>
      all
        .filter((x) => x.dataset.fold !== "#boxes")
        .map((x) => [Number(x.dataset.taken), Number(x.dataset.total)]),
    );
  const sum = (i) => numbers.reduce((n, x) => n + x[i], 0);
  assert.match(
    (await dir.locator("[data-tile='occupiedBeds']").textContent()) ?? "",
    new RegExp(`${sum(0)} / ${sum(1)}(?!\\d)`),
    "le total du haut est la somme des services",
  );
  await tree.locator("[data-unfold-all]").click();
  await seen.locator("[data-room='204']").waitFor();
  assert.ok((await tree.locator("[data-box]").count()) > 0, "box des urgences");
  assert.ok(!(await tree.textContent()).includes(`Essai${suffix}`), "aucun nom de patient");
  await shot(dir, "lits-2-direction");
  await tree.locator("[data-unfold-all]").click();
  assert.equal(await tree.locator("[data-room]").count(), 0, "tout se replie");
  console.log("  ✔ direction : mêmes nombres par service et par chambre, aucun nom de patient");
} finally {
  await browser.close();
}
console.log("OK : lits par service, étage et chambre.");
