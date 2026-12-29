/* global navigator, sessionStorage, URL, window */
// Gestion, cas que les grands parcours ne touchent pas : agenda d'un nouveau médecin, diplômes, inventaires importés ou
// corrigés, réglages de l'enfant et des urgences, exports, devis d'un patient, courbes au clavier, écran qui ne se charge pas.
// Chaque étape est indépendante : une étape en échec n'empêche pas de vérifier les autres.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ACTS_CSV,
  api,
  chromium,
  importCatalogs,
  login,
  payPending,
  PORTAL,
  steps,
} from "./lib.mjs";

const suffix = String(Date.now()).slice(-6);
await importCatalogs();
const patient = (
  await api("dev-reception", "/api/patients", {
    method: "POST",
    body: {
      givenName: "Devis",
      familyName: `Cas${suffix}`,
      sex: "male",
      birthDate: "1980-01-02",
      confirmNotDuplicate: true,
    },
    expect: 201,
  })
).data;

const browser = await chromium.launch();
const { step, finish } = steps();
const nav = (page, name) =>
  page.locator("nav[aria-label='principal'] button", { hasText: name }).first().click();
const open = async (user, screen, tab) => {
  const page = await login(browser, user);
  page.setDefaultTimeout(10_000);
  if (screen) await nav(page, screen);
  if (tab) await page.locator(`[data-tab='${tab}']`).click();
  return page;
};
const fill = async (box, values) => {
  for (const [key, value] of Object.entries(values)) {
    const field = box.locator(`[data-field='${key}']`).first();
    if ((await field.evaluate((e) => e.tagName)) === "SELECT") await field.selectOption(value);
    else await field.fill(value);
  }
};
/** Clique et attend que l'API ait accepté l'écriture. */
const written = async (page, button) => {
  const [r] = await Promise.all([
    page.waitForResponse((r) => r.url().includes("/api/") && r.request().method() !== "GET"),
    button.click(),
  ]);
  assert.ok(r.ok(), `${r.status()} ${r.url()} : ${await r.text()}`);
  return r;
};

try {
  await step("agenda d'un médecin ajouté, désactivé puis réactivé", async () => {
    const page = await open("dev-admin", "Agendas");
    await page.locator("[data-add-practitioner]").click();
    const card = page.locator("[data-identity]");
    const accounts = card.locator("[data-account]");
    const free = await accounts
      .locator("option")
      .count()
      .catch(() => 0);
    if (free > 1) {
      await accounts.selectOption({ index: 1 });
      assert.notEqual(await card.locator("[data-name]").inputValue(), "", "nom proposé");
      await card.locator("[data-department]").selectOption({ index: 1 });
      await written(page, card.locator("[data-save-identity]"));
    }
    await page.locator("[data-practitioner-row]").last().click();
    const active = card.locator("input[type=checkbox]");
    for (const wanted of [false, true]) {
      await active.setChecked(wanted);
      await written(page, card.locator("[data-save-identity]"));
      await page.waitForTimeout(400);
    }
    assert.equal(await active.isChecked(), true);
    await page.context().close();
  });

  await step("diplôme ajouté avec sa date de fin, puis retiré", async () => {
    await api("dev-hr", "/api/staff", {
      method: "POST",
      body: {
        givenName: "Diplômé",
        familyName: `Agent${suffix}`,
        sex: "female",
        category: "nurse",
        jobTitle: "Infirmière",
        hiredOn: "2020-01-01",
      },
      expect: 201,
    });
    const page = await open("dev-hr", "Personnel");
    await page.locator("[data-member]", { hasText: suffix }).click();
    const list = page.locator("[data-qualifications]");
    await page.getByLabel("Intitulé").fill(`Diplôme ${suffix}`);
    await list.locator("xpath=following-sibling::div[1]//input[@type='date']").fill("2031-05-01");
    await written(page, list.locator("xpath=following-sibling::div[1]//button"));
    const mine = list.locator(`[data-qualification='Diplôme ${suffix}']`);
    await mine.getByText("2031-05-01").waitFor();
    await written(page, mine.locator("button"));
    await mine.locator(".flag.critical").waitFor();
    await page.context().close();
  });

  await step("biens : liste importée, la ligne fausse est expliquée", async () => {
    const page = await open("dev-storekeeper", "Biens et pannes", "new");
    const box = page.locator("[data-import-assets]");
    const header =
      "code,nom,famille,service,etage,chambre,nombre,marque,numero_serie,achat,remarque";
    const good = `IMP-${suffix},Bureau importé,mobilier,CONS,1,12,3,,,,`;
    await box.locator("textarea").fill(`${header}\n${good}\nX,,inconnue,ZZZ,,,0,,,,\n`);
    await box.locator("button.primary").click();
    await box.locator("li", { hasText: "Ligne 3" }).waitFor();
    await box.getByText("1 bien(s) importé(s) sur 2.").waitFor();
    await box.locator("textarea").fill(`${header}\n${good.replace("IMP", "IMQ")}\n`);
    await box.locator("button.primary").click();
    await box.getByText("1 bien(s) importé(s) sur 1.").waitFor();
    assert.equal(await box.locator("textarea").inputValue(), "", "liste vidée après réussite");
    await page.context().close();
  });

  await step("biens : corriger puis sortir une partie d'un lot", async () => {
    const code = `LOT-${suffix}`;
    await api("dev-storekeeper", "/api/assets", {
      method: "POST",
      body: { code, label: `Tabouret ${suffix}`, category: "furniture", quantity: 5 },
      expect: 201,
    });
    const page = await open("dev-storekeeper", "Biens et pannes", "list");
    await page.locator(".asset-filters input").fill(code);
    await page.locator(`[data-asset='${code}']`).click();
    const edit = page.locator("[data-edit-asset]");
    await edit.locator("summary").click();
    await fill(edit, { label: `Tabouret haut ${suffix}` });
    await written(page, edit.locator("button.primary"));
    await page.locator("[data-asset-file] h2", { hasText: "Tabouret haut" }).waitFor();
    const remove = page.locator("[data-remove-asset]");
    if (!(await remove.evaluate((e) => e.open))) await remove.locator("summary").click();
    await fill(remove, { quantity: "2", reason: "Don fictif à une école" });
    await remove.locator("button.primary").click();
    await page.locator("dialog[data-confirm] [data-confirm-no]").click();
    assert.equal(
      (await api("dev-storekeeper", `/api/assets/items/${code}`)).data.quantity,
      5,
      "rien sans confirmation",
    );
    await remove.locator("button.primary").click();
    await written(page, page.locator("dialog[data-confirm] [data-confirm-yes]"));
    await page.getByText("Don fictif à une école").first().waitFor();
    assert.equal((await api("dev-storekeeper", `/api/assets/items/${code}`)).data.quantity, 3);
    await page.context().close();
  });

  await step(
    "biomédical : fiche et échéance corrigées, arrêtées, reprises, exportées",
    async () => {
      const page = await open("dev-biomedical", undefined, "assets");
      await page.click("[data-asset-new]");
      await fill(page.locator("[data-record-form='asset']"), {
        name: `Balance ${suffix}`,
        departmentCode: "LAB",
      });
      await written(page, page.locator("[data-record-form='asset'] button.primary"));
      await page.fill("[data-asset-search]", `Balance ${suffix}`);
      await page.locator("[data-asset]", { hasText: suffix }).locator("[data-open-asset]").click();
      const card = page.locator("[data-asset-card]");
      await card.locator("[data-asset-edit]").click();
      await card.getByRole("button", { name: "Fermer" }).click();
      await card.locator("[data-asset-edit]").click();
      await fill(card.locator("[data-record-form='asset']"), { location: "Paillasse 9" });
      await written(page, card.locator("[data-record-form='asset'] button.primary"));
      await card.getByText("Paillasse 9").waitFor();
      await card.locator("[data-plan-new]").click();
      const plan = card.locator("[data-record-form='plan']");
      await fill(plan, { label: "Étalonnage", every: "6", unit: "month", nextDueOn: "2099-01-01" });
      await written(page, plan.locator("button.primary"));
      const line = card.locator("[data-plans] li");
      await line.getByRole("button", { name: /Étalonnage/ }).click();
      await fill(plan, { every: "3" });
      await written(page, plan.locator("button.primary"));
      await line.locator("button.ghost").click();
      await card.locator("[data-plan-active='false']").waitFor();
      await line.locator("button.ghost").click();
      await card.locator("[data-plan-active='true']").waitFor();
      const [file] = await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("button", { name: /Exporter/ }).click(),
      ]);
      assert.match(file.suggestedFilename(), /^inventaire-.*\.csv$/);
      await page.context().close();
    },
  );

  await step(
    "réglages des urgences : box créé, renommé, désactivé ; niveau remis tel quel",
    async () => {
      const page = await open("dev-admin", "Catalogues", "emergency");
      const settings = page.locator("[data-emergency-settings]");
      const box = settings.locator("details.setting").last();
      await box.locator("summary").click();
      const code = `B${suffix.slice(-3)}`;
      await fill(box, { code, labelFr: `Box ${suffix}`, labelAr: "غرفة" });
      await written(page, box.locator("button.primary"));
      const mine = settings.locator(`[data-setting='${code}']`);
      await mine.locator("summary").click();
      await fill(mine, { labelFr: `Box renommé ${suffix}` });
      await written(page, mine.locator("button.primary"));
      await mine.locator("summary", { hasText: "renommé" }).waitFor();
      await written(page, mine.locator("> button"));
      await mine.locator("summary", { hasText: "Inactif" }).waitFor();
      const first = await settings.locator("[data-setting]").first().getAttribute("data-setting");
      const level = settings.locator(`[data-setting='${first}']`);
      await level.locator("summary").click();
      for (let i = 0; i < 2; i += 1) {
        await written(page, level.locator("> button"));
        await page.waitForTimeout(400);
      }
      await page.context().close();
    },
  );

  await step(
    "réglages de l'enfant : vaccin et examen, activés, désactivés, âge effacé",
    async () => {
      const page = await open("dev-admin", "Catalogues", "child");
      const settings = page.locator("[data-child-settings]");
      const fresh = settings.locator("details.setting", {
        has: page.locator("[data-field='code']"),
      });
      await fresh.locator("summary").click();
      const code = `V${suffix.slice(-4)}`;
      await fill(fresh, { code: code.toLowerCase(), labelFr: `Vaccin ${suffix}`, labelAr: "لقاح" });
      await written(page, fresh.locator("button.primary"));
      const vaccine = settings.locator(`[data-vaccine='${code}']`);
      await vaccine.locator("summary").click();
      await written(page, vaccine.locator("> button"));
      await vaccine.locator("summary", { hasText: "Inactif" }).waitFor();
      const item = settings.locator("[data-setting-item]").last();
      await item.locator("summary").click();
      await fill(item, {
        fromDays: "10",
        toDays: "20",
        validatedBy: "Essai",
        validatedOn: "2026-11-01",
      });
      await written(page, item.locator("button.primary"));
      await item.locator("summary", { hasText: "10" }).waitFor();
      for (const pressed of [0, 0, 1]) {
        await written(page, item.locator(".actions button:not(.primary)").nth(pressed));
        await page.waitForTimeout(400);
      }
      await page.context().close();
    },
  );

  await step("recettes d'une période passée", async () => {
    const page = await open("dev-direction");
    const from = page.locator("[data-revenue-from]");
    const to = page.locator("[data-revenue-to]");
    await to.fill("2026-01-10");
    assert.equal(await from.inputValue(), "2026-01-10", "le début suit une fin plus ancienne");
    await from.fill("2026-01-05");
    await from.fill("2026-02-01");
    assert.equal(await to.inputValue(), "2026-02-01", "la fin suit un début plus récent");
    await page.locator("[data-revenue-total]").waitFor();
    await page.context().close();
  });

  await step("créances exportées", async () => {
    // Une consultation dont l'organisme doit 80 % : sans elle il n'y a rien à exporter.
    const payer = `ORG${suffix}`;
    await api("dev-admin", "/api/catalog/payers/import", {
      method: "POST",
      csv: `code,libelle_fr,libelle_ar,part_patient,responsable,date_maj\n${payer},Organisme ${suffix},جهة,20%,Responsable test,2026-11-01\n`,
      expect: 200,
    });
    await api("dev-cashier", "/api/billing/cash-sessions/open", { method: "POST" });
    const { data } = await api("dev-reception", "/api/admissions", {
      method: "POST",
      body: {
        patientId: patient.id,
        departmentCode: "CONS",
        payerCode: payer,
        actCode: "CONS-GEN",
      },
      expect: 201,
    });
    await api("dev-cashier", `/api/billing/invoices/${data.invoice.id}/pay`, {
      method: "POST",
      body: { method: "cash" },
      expect: 200,
    });
    const page = await open("dev-direction", "Créances").catch(() => null);
    assert.ok(page);
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      page.locator("[data-receivables-csv]").click(),
    ]);
    assert.match(file.suggestedFilename(), /^creances-/);
    await page.context().close();
  });

  await step("devis au nom d'un patient, recherche sans résultat, tout effacer", async () => {
    const page = await open("dev-cashier", undefined, "quote");
    const quote = page.locator("[data-quote]");
    await quote.locator("[data-patient-search] input").first().fill(patient.identifier);
    await quote.locator("[data-patient-search] button.row").first().click();
    await quote.locator("[data-quote-patient]", { hasText: patient.identifier }).waitFor();
    const search = quote.locator("input[type=search]").last();
    await search.fill("zzzz-rien");
    await quote.getByText("zzzz-rien").waitFor();
    await search.fill("a");
    await quote.locator("[data-quote-act]").first().click();
    await quote.locator("[data-quote-sum]").waitFor();
    await quote.locator("[data-quote-patient] button").click();
    await quote.getByRole("button", { name: /effacer/i }).click();
    await quote.locator("[data-quote-line]").waitFor({ state: "detached" });
    await page.context().close();
  });

  await step("direction : courbe lue au clavier et à la souris", async () => {
    const page = await open("dev-direction");
    const plot = page.locator(".trend-plot").first();
    await plot.waitFor();
    const value = () => page.locator(".trend .trend-value").first().innerText();
    await plot.focus();
    const last = await value();
    await page.keyboard.press("Home");
    assert.notEqual(await value(), last, "premier jour");
    for (const key of ["ArrowRight", "ArrowLeft", "End"]) await page.keyboard.press(key);
    assert.equal(await value(), last, "retour au dernier jour");
    await plot.hover({ position: { x: 90, y: 30 } });
    assert.notEqual(await value(), last, "jour survolé");
    await page.context().close();
  });

  await step("palette sans résultat, écran qui ne se charge pas, portail injoignable", async () => {
    const page = await open("dev-doctor");
    const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
    await page.keyboard.press(mac ? "Meta+k" : "Control+k");
    const palette = page.locator("dialog[data-palette]");
    await palette.waitFor();
    await page.keyboard.type("zzzzzz", { delay: 120 });
    await palette.locator(".palette-none").waitFor();
    await page.keyboard.press("Escape");
    // Nouvelle version en ligne : le module d'un écran jamais ouvert n'existe plus.
    await page.route("**/src/screens/Maternity.tsx*", (r) => r.abort());
    await nav(page, "Maternité");
    await page.locator("main .card[role=alert] button.primary").waitFor();
    assert.ok((await page.locator("nav[aria-label='principal'] button").count()) > 1);
    const broken = await browser.newPage();
    await broken.route("**/src/auth.ts*", (r) => r.abort());
    await broken.goto(PORTAL);
    await broken.locator("[role=alert] + button.primary").waitFor();
    await broken.context().close();
    await page.context().close();
  });

  await step(
    "caisse clôturée puis rouverte à l'écran, feuille réimprimée depuis les recettes",
    async () => {
      await api("dev-cashier", "/api/billing/cash-sessions/open", { method: "POST" });
      const { data } = await api("dev-cashier", "/api/billing/cash-sessions/current");
      await api("dev-cashier", `/api/billing/cash-sessions/${data.session.id}/close`, {
        method: "POST",
        body: { countedCash: 0 },
        expect: 200,
      });
      const page = await open("dev-cashier");
      await written(page, page.locator("[data-no-session] button.primary"));
      await page.locator("[data-no-session]").waitFor({ state: "detached" });
      await page.context().close();
      const boss = await open("dev-direction");
      await boss.locator("[data-sessions] button, [data-print-sheet]").first().click();
      await boss.locator("dialog[open]").waitFor();
      await boss.context().close();
    },
  );

  await step(
    "session : jeton renouvelé en silence, puis reconnexion dans une petite fenêtre",
    async () => {
      const page = await open("dev-reception");
      const change = (patch) =>
        page.evaluate((values) => {
          const key = Object.keys(sessionStorage).find((k) => k.startsWith("oidc.user:"));
          const user = { ...JSON.parse(sessionStorage.getItem(key)), ...values };
          sessionStorage.setItem(key, JSON.stringify(user));
          return user.access_token;
        }, patch);
      const token = () => change({});
      const before = await change({ expires_at: Math.floor(Date.now() / 1000) + 5 });
      await nav(page, "Mon espace");
      for (let i = 0; i < 50 && (await token()) === before; i += 1) await page.waitForTimeout(200);
      assert.notEqual(await token(), before, "jeton renouvelé sans rien demander");
      await change({ expires_at: 1, refresh_token: undefined });
      await nav(page, "Ambulances");
      const lost = page.locator("dialog[data-session]");
      await lost.waitFor();
      // Petite fenêtre bloquée par le navigateur : l'échec est dit, puis un second essai réussit.
      await page.evaluate(() => {
        window.realOpen = window.open;
        window.open = () => null;
      });
      await lost.locator("[data-autofocus]").click();
      await lost.locator("[role=alert]").waitFor();
      await page.evaluate(() => {
        window.open = window.realOpen;
      });
      await lost.locator("[data-autofocus]").click();
      await lost.waitFor({ state: "detached" });
      await page.context().close();
    },
  );

  await step(
    "images DICOM : aperçus demandés un par un, étude d'un autre patient signalée (réponses simulées, sans Orthanc)",
    async () => {
      const page = await open("dev-imaging");
      const request = {
        id: "11111111-1111-4111-8111-111111111111",
        number: "IM-FICTIF",
        actCode: "IMG-RX",
        labelFr: "Radio fictive",
        labelAr: "أشعة",
        status: "in_progress",
        scheduledFor: null,
        accession: "ACC1",
        patient: { name: "Fictif Dicom", identifier: "CHU-000000" },
      };
      const study = {
        id: "s1",
        modality: "DX",
        description: null,
        seriesCount: 1,
        instanceCount: 2,
        patientMatch: true,
      };
      const json = (body) => (route) => route.fulfill({ json: body });
      const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      );
      await page.route("**/api/imaging/requests", json({ requests: [request], truncated: false }));
      await page.route(
        `**/api/imaging/requests/${request.id}`,
        json({
          ...request,
          images: [],
          studies: [study, { ...study, id: "s2", modality: null, patientMatch: false }],
        }),
      );
      await page.route(
        "**/api/imaging/studies/s1/instances",
        json({ instances: [{ id: "a" }, { id: "b" }] }),
      );
      await page.route("**/api/imaging/studies/s1/instances/*/preview", (route) =>
        route.fulfill({ contentType: "image/png", body: png }),
      );
      await nav(page, "Imagerie");
      await page.locator("[data-study='s1'] button").click();
      await page.locator("[data-study='s1'] img").nth(1).waitFor();
      assert.equal(await page.locator("[data-study='s2'] button").count(), 0, "rien à ouvrir");
      await page.locator("[data-study='s2'] .flag.critical").waitFor();
      await page.context().close();
    },
  );

  await step("examen de chirurgie : réponses oui ou non et choix multiples", async () => {
    await api("dev-admin", "/api/catalog/departments", {
      method: "POST",
      body: { code: "CHIR", nameFr: "Chirurgie", nameAr: "الجراحة" },
    });
    await api("dev-admin", "/api/catalog/acts/import", {
      method: "POST",
      csv: `${ACTS_CSV}CONS-CHIR,Consultation de chirurgie,استشارة جراحة,3000,CHIR,consultation,Responsable test,2026-11-01\n`,
      expect: 200,
    });
    const url = new URL(
      "../../../services/api/data/specialty-forms/CHIR-EXAM.json",
      import.meta.url,
    );
    await api("dev-admin", "/api/clinical/forms", {
      method: "PUT",
      body: JSON.parse(readFileSync(url, "utf8")),
      expect: 200,
    });
    const operated = (
      await api("dev-reception", "/api/patients", {
        method: "POST",
        body: {
          givenName: "Opérée",
          familyName: `Cas${suffix}`,
          sex: "female",
          birthDate: "1990-01-02",
          confirmNotDuplicate: true,
        },
        expect: 201,
      })
    ).data;
    await api("dev-reception", "/api/admissions", {
      method: "POST",
      body: {
        patientId: operated.id,
        departmentCode: "CHIR",
        payerCode: "DIRECT",
        actCode: "CONS-CHIR",
      },
      expect: 201,
    });
    await payPending(operated.id);
    const page = await open("dev-doctor");
    await page.selectOption("[data-department]", "CHIR");
    await page
      .locator("button.row", { hasText: `Cas${suffix}` })
      .first()
      .click();
    await page.getByRole("button", { name: "Commencer la consultation" }).click();
    const form = page.locator("[data-form='CHIR-EXAM']");
    const bool = form.locator("select", { has: page.locator("option[value='true']") }).first();
    await bool.selectOption("true");
    const boxes = form.locator("fieldset.multi input[type=checkbox]");
    await boxes.nth(0).check();
    await boxes.nth(1).check();
    await boxes.nth(1).uncheck();
    await form
      .locator("textarea")
      .first()
      .fill("Examen fictif")
      .catch(() => {});
    await written(page, form.getByRole("button", { name: "Enregistrer l'examen" }));
    const panel = page.locator("[data-consultation]");
    await panel.locator("input[aria-label='Chercher un diagnostic (code ou mot)']").fill("diabete");
    await panel.locator("button.row", { hasText: "E11" }).click();
    const line = panel.locator("[data-diagnoses] li", { hasText: "E11" });
    await written(page, line.locator("button"));
    await line.waitFor({ state: "detached" });
    await page.context().close();
  });

  await step("biomédical : intervention terminée relue", async () => {
    const { data } = await api("dev-nurse", "/api/biomedical/reports", {
      method: "POST",
      body: {
        equipment: `Tensiomètre ${suffix}`,
        departmentCode: "CONS",
        description: "Fuite d'air",
        unusable: false,
      },
    });
    const all = (await api("dev-biomedical", "/api/biomedical/interventions?state=open")).data;
    const mine = all.interventions.find((i) => i.number === data.number);
    await api("dev-biomedical", `/api/biomedical/interventions/${mine.id}/cancel`, {
      method: "POST",
      body: { reason: "Signalé deux fois" },
      expect: 200,
    });
    const page = await open("dev-biomedical", undefined, "closed");
    await page.locator(`[data-intervention='${data.number}'] button`).click();
    await page.locator("[data-closed]", { hasText: "Signalé deux fois" }).waitFor();
    await page.context().close();
  });
} finally {
  await browser.close();
}
finish();
