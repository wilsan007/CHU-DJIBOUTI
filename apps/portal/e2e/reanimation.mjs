/* global getComputedStyle, innerWidth, URL */
// Réanimation (P4-06) : lit classé par l'administrateur, entrée par changement de lit, entrées et sorties à deux agents dans la
// même heure, correction barrée, ventilation, score saisi et confirmé, dispositif posé puis retiré, relève, sortie de réanimation ;
// feuille lue en un seul appel, sur ordinateur, tablette et téléphone. Valeurs et bornes FICTIVES. À la fin, tout est rendu.
import assert from "node:assert/strict";
import { api, chromium, importCatalogs, login, payPending, settled, shot, sleep } from "./lib.mjs";

const suffix = String(Date.now()).slice(-6);
const ward = `Réa ${suffix}`;
const icuBed = `REA-${suffix}`;
const wardBed = `SRV-${suffix}`;
const score = `ESSAI-${suffix}`;
const today = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
await importCatalogs();
await api("dev-admin", "/api/catalog/acts/import", {
  method: "POST",
  csv: "code,libelle_fr,libelle_ar,tarif_fdj,service,categorie,responsable,date_maj\nHOSP-1J,Hospitalisation par jour,إيواء ليوم واحد,10000,HOSP,hospitalisation,Responsable test,2026-11-01\n",
  expect: 200,
});
await api("dev-cashier", "/api/billing/cash-sessions/open", { method: "POST" });
const before = (await api("dev-admin", "/api/catalog/icu", { expect: 200 })).data.settings;

const browser = await chromium.launch();
let stay = null;
let patientId = null;
try {
  /* 1. L'administrateur crée un lit de réanimation et un score d'essai. */
  const admin = await login(browser, "dev-admin");
  await admin.click("nav[aria-label='principal'] button:has-text('Catalogues')");
  await admin.click("[data-tab='beds']");
  const newBed = admin.locator("[data-new-bed]");
  await newBed.locator("summary").click();
  await newBed.locator("[data-field='code']").fill(icuBed);
  await newBed.locator("[data-field='ward']").fill(ward);
  await newBed.locator("[data-field='label']").fill("Lit A");
  await newBed.locator("[data-field='level']").selectOption("icu");
  await newBed.locator("button:has-text('Créer le lit')").click();
  await admin.locator(`text=Lit ${icuBed} créé.`).waitFor();
  await api("dev-admin", "/api/beds", {
    method: "POST",
    body: { code: wardBed, ward, label: "Lit B" },
    expect: 201,
  });
  await admin.click("[data-tab='icu']");
  await admin.locator("[data-icu-settings]").waitFor();
  assert.equal(
    await admin.locator("[data-icu-validation]").getAttribute("data-icu-validation"),
    String(before.validated),
  );
  const newItem = admin.locator("[data-new-icu-item]");
  await newItem.locator("summary").click();
  for (const [field, value] of [
    ["code", score],
    ["labelFr", `Score d'essai ${suffix}`],
    ["labelAr", `درجة تجريبية ${suffix}`],
    ["warnMin", "5"],
    ["validatedBy", "Médecin fictif"],
    ["validatedOn", today],
  ])
    await newItem.locator(`[data-field='${field}']`).fill(value);
  await newItem.locator("[data-field='section']").selectOption("score");
  await newItem.locator("button:has-text('Créer la ligne')").click();
  await admin.locator(`[data-icu-item='${score}']`).waitFor();
  await admin.locator("[data-icu-validation='false']").waitFor();
  await shot(admin, "rea-1-reglages");
  console.log("  ✔ administrateur : lit de réanimation, ligne ajoutée, liste à valider");

  /* 2. Un patient fictif entre dans un lit de service. */
  patientId = (
    await api("dev-reception", "/api/patients", {
      method: "POST",
      body: {
        givenName: "Rea",
        familyName: `Essai${suffix}`,
        sex: "male",
        birthDate: "1975-05-06",
        phone: `0077${suffix}3`,
        confirmNotDuplicate: true,
      },
      expect: 201,
    })
  ).data.id;
  const adm = (
    await api("dev-reception", "/api/admissions", {
      method: "POST",
      body: { patientId, departmentCode: "CONS", payerCode: "DIRECT", actCode: "CONS-GEN" },
      expect: 201,
    })
  ).data;
  stay = (
    await api("dev-doctor", "/api/stays", {
      method: "POST",
      body: {
        patientId,
        encounterId: adm.encounter.id,
        items: [{ actCode: "HOSP-1J", quantity: 1 }],
        emergency: { justification: "Essai automatique de la réanimation" },
      },
      expect: 201,
    })
  ).data;
  let entered = 0;
  for (let i = 0; i < 40 && entered !== 200; i += 1) {
    entered = (
      await api("dev-nurse", `/api/stays/${stay.id}/admit`, {
        method: "POST",
        body: { bedCode: wardBed },
      })
    ).status;
    if (entered !== 200) await sleep(300);
  }
  assert.equal(entered, 200, "entrée au lit");

  const openStay = async (page) => {
    await page.locator("nav[aria-label='principal'] button:has(.icon-hosp)").click();
    await page.locator(`[data-stay='${stay.number}']`).click();
    const panel = page.locator(`[data-stay-panel='${stay.number}']`);
    await panel.waitFor();
    return panel;
  };
  const move = async (panel, to, reason) => {
    await panel.locator("[data-tab='file']").click();
    const form = panel.locator("[data-move-bed]");
    await form.locator("select").selectOption(to);
    await form.locator("[data-level-warning]").waitFor();
    await form.locator("button:has-text('Changer de lit')").click();
    await form.locator("input").fill(reason);
    await form.locator("button.primary").click();
  };

  /* 3. L'infirmier installe le patient en réanimation : l'écran prévient, l'entrée se lit sur le changement de lit. */
  const nurse = await login(browser, "dev-nurse", "fr", { width: 1280, height: 900 });
  const panel = await openStay(nurse);
  await move(panel, icuBed, "Aggravation (essai)");
  await panel.locator("[data-level-change='icu']").waitFor();
  await panel.locator(".patient-band [data-level='icu']").waitFor();

  const calls = [];
  nurse.on("request", (r) => {
    if (r.url().includes("/api/") && !/\/(stays|beds|isolations|notifications)(\?|$)/.test(r.url()))
      calls.push(new URL(r.url()).pathname);
  });
  await panel.locator("[data-tab='icu']").click();
  await panel.locator("[data-icu-grid]").waitFor();
  await panel.locator("[data-not-validated]").waitFor();
  // Le portail de développement monte chaque écran deux fois (StrictMode) : on compte les adresses, pas les répétitions.
  assert.deepEqual(
    [...new Set(calls)].filter((c) => c !== `/api/stays/${stay.id}`),
    [`/api/stays/${stay.id}/icu`],
    "la feuille se lit à une seule adresse",
  );
  await panel.locator("[data-passages]").waitFor();
  assert.match(await panel.locator("[data-passages]").textContent(), /Réanimation depuis le/);
  console.log("  ✔ entrée en réanimation par le changement de lit ; feuille lue en un appel");

  /* 4. Entrées et sorties : deux agents, même heure ; les deux restent. */
  const entry = panel.locator("[data-icu-entry]");
  const value = (code) => entry.locator(`[data-icu-value='${code}']`);
  assert.equal(await entry.locator("[data-save-icu]").isDisabled(), true);
  await value("IN-IV").fill("-5");
  await entry.locator("text=Un volume est un nombre entier").waitFor();
  await value("IN-IV").fill("500");
  await value("OUT-URINE").fill("900");
  await entry.locator("[data-save-icu]").click();
  const readout = (k) => panel.locator(`[data-readout='${k}'] .reading`);
  const reads = async (k, wanted) => {
    for (let i = 0; i < 60; i += 1) {
      const text = ((await readout(k).textContent()) ?? "").replace(/[^\d+\u2212]/g, "");
      if (text === wanted) return;
      await sleep(500);
    }
    assert.fail(`${k} : ${await readout(k).textContent()} au lieu de ${wanted}`);
  };
  await reads("balance", "\u2212400");
  const read = async () =>
    (await api("dev-nurse", `/api/stays/${stay.id}/icu`, { expect: 200 })).data;
  const first = (await read()).fluids.find((f) => f.code === "IN-IV");
  await api("dev-doctor", `/api/stays/${stay.id}/fluids`, {
    method: "POST",
    body: { entries: [{ code: "IN-IV", volumeMl: 250 }], observedAt: first.observedAt },
    expect: 201,
  });
  await reads("in", "750"); // actualisation automatique : la saisie du collègue arrive sans rien toucher
  const cell = panel.locator("[data-line='IN-IV'] td .cell-more");
  assert.match(await cell.textContent(), /×2/);

  /* 5. Correction motivée : l'ancienne valeur reste, barrée. */
  await panel.locator("[data-line='OUT-URINE'] td:has(.cell-value)").click();
  const detail = panel.locator("[data-hour-detail]");
  await detail.waitFor();
  assert.equal(await detail.locator("[data-code='IN-IV']").count(), 2, "les deux saisies");
  await detail.locator("[data-code='OUT-URINE'] [data-correct-line]").click();
  const fix = detail.locator("[data-icu-fix]");
  await fix.locator("[data-fix-value]").fill("90");
  assert.equal(await fix.locator("[data-save-fix]").isDisabled(), true, "motif obligatoire");
  await fix.locator("[data-fix-reason]").fill("Un zéro de trop");
  await fix.locator("[data-save-fix]").click();
  await reads("out", "90");
  await reads("balance", "+660");
  const struck = detail.locator("[data-icu-line='corrected'] .struck");
  assert.match(await struck.textContent(), /900/);
  assert.match(
    await struck.evaluate((e) => getComputedStyle(e).textDecorationLine),
    /line-through/,
  );
  assert.equal(await panel.locator("[data-line='OUT-URINE'] .cell-old").textContent(), "900");
  await shot(nurse, "rea-2-feuille");
  console.log("  ✔ deux agents à la même heure, bilan exact, correction barrée");

  /* 6. Ventilation et score saisi : une valeur hors borne se confirme, rien n'est calculé. */
  await entry.locator("input[value='measures']").check();
  await value("VENT-MODE").fill("Mode d'essai");
  await value("VENT-PEEP").fill("4,5");
  await value(score).fill("3");
  await entry.locator("[data-save-icu]").click();
  await entry.locator("[data-confirm-icu]").click();
  await panel.locator(`[data-line='${score}'] td.unusual`).waitFor();
  assert.equal(await panel.locator("[data-line='VENT-PEEP'] .cell-value").textContent(), "4,5");
  console.log("  ✔ ventilation notée, score saisi et confirmé");

  /* 7. Dispositif posé, puis retiré, avec sa durée. */
  await panel.locator("[data-tab='devices']").click();
  const place = panel.locator("[data-place-device]");
  await place.locator("summary").click();
  await place.locator("[data-field='code']").selectOption("DEV-TUBE");
  const twoDays = new Date(Date.now() + (3 - 50) * 3_600_000).toISOString().slice(0, 16);
  await place.locator("[data-field='placedAt']").fill(twoDays);
  await place.locator("button:has-text('Enregistrer la pose')").click();
  const tube = panel.locator("[data-device='DEV-TUBE']");
  await tube.waitFor();
  assert.match(await tube.locator("[data-lasting]").textContent(), /^2 j 2 h$/);
  await shot(nurse, "rea-3-dispositifs");
  await tube.locator("[data-remove-device]").click();
  await tube.locator("button:has-text('Enregistrer le retrait')").click();
  await panel.locator("[data-removed-devices] > summary").click();
  await panel.locator("[data-device='DEV-TUBE'][data-device-state='removed']").waitFor();
  assert.match(await tube.locator("[data-lasting]").textContent(), /^2 j 2 h$/);
  console.log("  ✔ dispositif posé puis retiré, durée affichée");

  /* 8. Relève : écrite par l'infirmier, qui ne peut pas la recevoir ; reçue par le médecin. */
  await panel.locator("[data-tab='handover']").click();
  const hand = panel.locator("[data-new-handover]");
  await hand.locator("summary").click();
  await hand.locator("[data-field='situation']").fill("Relève d'essai");
  await hand.locator("[data-field='todo']").fill("Vérifier l'essai");
  await hand.locator("button:has-text('Transmettre la relève')").click();
  const waiting = panel.locator("[data-handover='waiting']");
  await waiting.waitFor();
  assert.equal(await waiting.locator("[data-receive]").isDisabled(), true);
  const doctor = await login(browser, "dev-doctor");
  const doctorPanel = await openStay(doctor);
  await doctorPanel.locator("[data-tab='icu']").click();
  await doctorPanel.locator("[data-tab='handover']").click();
  await doctorPanel.locator("[data-handover='waiting'] [data-receive]").click();
  await doctorPanel.locator("[data-handover='received']").waitFor();
  await doctor.context().close();
  console.log("  ✔ relève reçue par une autre personne");

  /* 9. Tablette, grand écran, téléphone en arabe : la feuille tient, ou défile proprement dans son cadre. */
  for (const [name, lang, width, height, wanted] of [
    ["tablette", "fr", 820, 1180, "12"],
    ["ordinateur", "fr", 1720, 1000, "24"],
    ["telephone", "ar", 360, 780, "24"],
  ]) {
    const page = await login(browser, "dev-nurse", lang, { width, height });
    const small = await openStay(page);
    await small.locator("[data-tab='icu']").click();
    await small.locator(`[data-icu-grid='${wanted}']`).waitFor();
    await settled(page);
    const seen = await page.evaluate((name) => {
      const box = document.querySelector("[data-icu-grid] .scroll");
      const now = document.querySelector("[data-icu-grid] th.now").getBoundingClientRect();
      const frame = box.getBoundingClientRect();
      const head = box.querySelector("tbody tr:not(.group) > th");
      return {
        page: document.documentElement.scrollWidth - innerWidth,
        table: box.scrollWidth - box.clientWidth,
        // Arabe : la colonne fixe des intitulés est à droite et ne doit pas cacher l'heure en cours.
        now:
          now.left >= frame.left - 1 &&
          now.right <= (name === "telephone" ? head.getBoundingClientRect().left : frame.right) + 1,
        sticky: getComputedStyle(head).position,
        blocks: document.querySelectorAll("[data-icu-grid] table").length,
      };
    }, name);
    assert.ok(seen.page <= 1, `${name} : la page déborde de ${seen.page} px`);
    assert.equal(seen.blocks, 24 / Number(wanted), name);
    if (name === "telephone") {
      assert.ok(seen.table > 0, "le tableau défile dans son cadre");
      assert.equal(seen.sticky, "sticky");
      assert.ok(seen.now, "l'heure en cours est à l'écran dès l'ouverture");
    } else
      assert.ok(seen.table <= 1, `${name} : 24 heures sans défiler (${seen.table} px de trop)`);
    await shot(page, `rea-4-${name}`);
    await page.context().close();
  }
  console.log("  ✔ 24 heures d'un coup d'œil sur ordinateur et tablette, défilement sur téléphone");

  /* 10. Sortie de réanimation : le retour dans un lit de service ferme le passage. */
  await move(panel, wardBed, "Amélioration (essai)");
  await panel.locator("[data-level-change='ward']").waitFor();
  await panel.locator("[data-tab='icu']").click();
  await panel.locator("[data-passages] summary").click();
  assert.match(
    await panel.locator("[data-passage='icu']").textContent(),
    /du .* au .*Aggravation \(essai\)/,
  );
  console.log("  ✔ sortie de réanimation lue sur le changement de lit");
} finally {
  /* 11. État d'avant : patient sorti, lits et ligne d'essai retirés, liste validée comme avant si elle l'était. */
  await browser.close();
  if (stay) {
    await payPending(patientId);
    await api("dev-doctor", `/api/stays/${stay.id}/discharge`, { method: "POST", expect: 200 });
    await payPending(patientId);
    await api("dev-nurse", `/api/stays/${stay.id}/exit`, { method: "POST", body: {}, expect: 200 });
  }
  const { beds } = (await api("dev-admin", "/api/beds", { expect: 200 })).data;
  for (const b of beds.filter((x) => x.code === icuBed || x.code === wardBed))
    await api("dev-admin", `/api/beds/${b.code}`, {
      method: "PUT",
      body: { active: false },
      expect: 200,
    });
  const list = (await api("dev-admin", "/api/catalog/icu", { expect: 200 })).data;
  const mine = list.items.find((i) => i.code === score);
  if (mine) {
    await api("dev-admin", `/api/catalog/icu/items/${score}`, {
      method: "PUT",
      body: { labelFr: mine.labelFr, labelAr: mine.labelAr, active: false },
      expect: 200,
    });
    if (before.validated)
      await api("dev-admin", "/api/catalog/icu/settings", {
        method: "PUT",
        body: {
          version: (await api("dev-admin", "/api/catalog/icu")).data.settings.version,
          dayStartHour: before.dayStartHour,
          validatedBy: before.validatedBy,
          validatedOn: before.validatedOn,
        },
        expect: 200,
      });
  }
}
console.log("OK : réanimation.");
