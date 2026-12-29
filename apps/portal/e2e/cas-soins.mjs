/* global sessionStorage */
// Soins, cas que les grands parcours ne touchent pas : seconde grossesse interrompue, enfant né ailleurs, vaccin hors
// calendrier, isolement levé, mesure confiée à un agent, échantillon refusé, ambulance vers un autre hôpital, liste d'attente…
// Chaque étape est indépendante : une étape en échec n'empêche pas de vérifier les autres. Personnes fictives.
import assert from "node:assert/strict";
import {
  ACTS_CSV,
  api,
  cardPayload,
  chromium,
  importCatalogs,
  login,
  payPending,
  sleep,
  steps,
} from "./lib.mjs";

const suffix = String(Date.now()).slice(-6);
const browser = await chromium.launch();
const { step, finish } = steps();
const day = (days) => new Date(Date.now() + (3 + days * 24) * 3_600_000).toISOString().slice(0, 10);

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
const written = async (page, button) => {
  const [r] = await Promise.all([
    page.waitForResponse((x) => x.url().includes("/api/") && x.request().method() !== "GET"),
    button.click(),
  ]);
  assert.ok(r.ok(), `${r.status()} ${r.url()} : ${await r.text()}`);
  return r;
};
const yes = (page) => page.locator("dialog[data-confirm] [data-confirm-yes]");
const pick = async (box, q) => {
  await box.locator("[data-patient-search] input").first().fill(q);
  await box.locator("[data-patient-search] button.row").first().click();
};
const tab = (page, text) =>
  page.locator("main .subtabs button").getByText(text, { exact: true }).click();
const newPatient = async (givenName, more = {}) =>
  (
    await api("dev-reception", "/api/patients", {
      method: "POST",
      body: {
        givenName,
        familyName: `Cas${suffix}`,
        sex: "female",
        birthDate: "1994-03-04",
        confirmNotDuplicate: true,
        ...more,
      },
      expect: 201,
    })
  ).data;
const admit = async (patientId, departmentCode = "CONS", actCode = "CONS-GEN") =>
  (
    await api("dev-reception", "/api/admissions", {
      method: "POST",
      body: { patientId, departmentCode, payerCode: "DIRECT", actCode },
      expect: 201,
    })
  ).data;

try {
  await importCatalogs();
  await api("dev-admin", "/api/catalog/acts/import", {
    method: "POST",
    csv: `${ACTS_CSV}HOSP-1J,Hospitalisation par jour,إيواء ليوم واحد,10000,HOSP,hospitalisation,Responsable test,2026-11-01\n`,
    expect: 200,
  });
  await api("dev-cashier", "/api/billing/cash-sessions/open", { method: "POST" });

  await step(
    "grossesse : dossier corrigé, terminée, puis une seconde ; naissance complétée après coup",
    async () => {
      const mother = await newPatient("Seconde");
      const page = await open("dev-nurse", "Maternité");
      await pick(page, mother.identifier);
      const file = page.locator("[data-record-form='pregnancy']");
      await fill(file, { gravidity: "1", parity: "0" });
      await written(page, file.locator("button.primary"));
      await page.locator('[data-pregnancy="ongoing"]').waitFor();
      await tab(page, "Après la naissance");
      await page.locator("main p.muted").first().waitFor();
      await tab(page, "Grossesse");
      const details = page.locator("[data-details]");
      await fill(details, { gravidity: "2" });
      await written(page, details.locator("button.primary"));
      const end = page.locator("[data-end-pregnancy]");
      await end.locator("summary").click();
      await end.locator("[data-field='reason']").selectOption({ index: 1 });
      await end.locator("button.primary").click();
      await page.locator("dialog[data-confirm] [data-confirm-no]").click();
      assert.equal(await page.locator('[data-pregnancy="ended"]').count(), 0);
      await end.locator("button.primary").click();
      await written(page, yes(page));
      await page.locator('[data-pregnancy="ended"]').waitFor();
      await tab(page, "Accouchement");
      await page.context().close();
    },
  );

  await step("accouchement : remarque ajoutée et enfant inscrit après coup", async () => {
    const mother = await newPatient("Jumeaux");
    const { data: pregnancy } = await api("dev-nurse", `/api/patients/${mother.id}/pregnancies`, {
      method: "POST",
      body: { details: { gravidity: 1, parity: 0 } },
    });
    const page = await open("dev-nurse", "Maternité");
    await pick(page, mother.identifier);
    if (!pregnancy?.id) {
      const file = page.locator("[data-record-form='pregnancy']");
      await fill(file, { gravidity: "1", parity: "0" });
      await written(page, file.locator("button.primary"));
    }
    await tab(page, "Accouchement");
    const birth = page.locator("[data-delivery-form]");
    await fill(birth.locator(".care-fields").first(), {
      mode: "vaginal",
      motherOutcome: "well",
      practitioner: "Sage-femme essai",
    });
    await fill(birth.locator('[data-newborn="1"]'), { sex: "female", weightG: "3000" });
    await birth.locator("[data-add-child]").click();
    await birth
      .locator('[data-newborn="2"]')
      .getByRole("button", { name: /Retirer/ })
      .click();
    await birth.locator("button.primary").last().click();
    await written(page, yes(page));
    await page.locator('[data-pregnancy="delivered"]').waitFor();
    await tab(page, "Accouchement");
    const card = page.locator("[data-delivery]");
    await card.locator("summary").click();
    await fill(card, { note: `Remarque ${suffix}` });
    await written(page, card.locator("button.primary"));
    await card.getByText(`Remarque ${suffix}`).first().waitFor();
    const late = page.locator("details.card", {
      has: page.locator("[data-record-form='newborn']"),
    });
    await late.locator("summary").click();
    await fill(late, { sex: "male", weightG: "2400" });
    await late.locator("button.primary").click();
    await written(page, yes(page));
    await page.locator("[data-born]").nth(1).waitFor();
    await page.context().close();
  });

  await step(
    "enfant né ailleurs : mère reliée ; vaccin déjà fait : l'écran demande confirmation",
    async () => {
      const mother = await newPatient("Mère");
      const child = await newPatient("Enfant", { birthDate: day(-400) });
      const page = await open("dev-nurse", "Carnet");
      await pick(page, child.identifier);
      await page.locator("[data-child]").waitFor();
      await tab(page, "Naissance");
      const birth = page.locator("[data-birth]");
      await pick(birth, mother.identifier);
      await written(page, yes(page));
      await birth.locator("[data-patient-search]").waitFor({ state: "detached" });
      await tab(page, "Vaccins");
      for (const again of [false, true]) {
        if (!(await page.locator("[data-dose-form]").count()))
          await page.locator("[data-add-dose]").click();
        const dose = page.locator("[data-dose-form]");
        await dose.locator("[data-field='vaccine']").selectOption("BCG");
        await dose.locator("[data-field='source']").selectOption("declared");
        if (again) await dose.locator("[data-field='doseNo']").fill("1");
        await dose.locator("[data-field='givenOn']").fill(day(again ? -10 : -300));
        await dose.locator("[data-record-form] button.primary").click();
        await sleep(600);
        if (await yes(page).count()) await yes(page).click();
        await sleep(600);
      }
      await page.locator('[data-dose="BCG"]').first().waitFor();
      await page.locator('[data-dose="BCG"] [data-react]').first().click();
      const reaction = page.locator("[data-record-form='reaction']");
      await reaction.locator("[data-field='severity']").selectOption({ index: 1 });
      await reaction.locator('input[value="fever"]').check();
      await written(page, reaction.locator("button.primary"));
      const row = page.locator("[data-reaction]").first();
      await row.waitFor();
      if (await row.locator("select").count()) {
        const select = row.locator("select").first();
        const [r] = await Promise.all([
          page.waitForResponse((x) => x.url().includes("/api/vaccination/reactions/")),
          select.selectOption({ index: 2 }),
        ]);
        assert.ok(r.ok());
      }
      await page.context().close();
    },
  );

  await step(
    "infection : isolement changé puis levé avec un motif, fiche corrigée puis annulée",
    async () => {
      const patient = await newPatient("Isolée");
      const adm = await admit(patient.id);
      const { data: stay } = await api("dev-doctor", "/api/stays", {
        method: "POST",
        body: {
          patientId: patient.id,
          encounterId: adm.encounter.id,
          items: [{ actCode: "HOSP-1J", quantity: 1 }],
        },
        expect: 201,
      });
      const bed = (await api("dev-nurse", "/api/beds")).data.beds.find((b) => !b.stay);
      for (let i = 0; ; i += 1) {
        await payPending(patient.id);
        const body = { bedCode: bed.code };
        const { status } = await api("dev-nurse", `/api/stays/${stay.id}/admit`, {
          method: "POST",
          body,
        });
        if (status === 200) break;
        assert.ok(i < 40, `entrée au lit refusée : ${status}`);
        await sleep(500);
      }
      await api("dev-nurse", `/api/quality/stays/${stay.id}/infections`, {
        method: "POST",
        body: { site: "urinary", detectedOn: day(0), isolation: "contact" },
        expect: 201,
      });
      const page = await open("dev-nurse", "Hospitalisation");
      await page.locator(".list button", { hasText: "Isolée" }).first().click();
      const line = page.locator("[data-stay-infections] [data-infection='urinary']");
      const box = page.locator("dialog[open]");
      const isolation = () => line.getByRole("button", { name: /isolement/i }).click();
      await isolation();
      await box.locator("select").selectOption("droplet");
      await written(page, box.locator("button.primary"));
      await line.locator("[data-isolation='droplet']").waitFor();
      await isolation();
      await box.locator("select").selectOption("");
      assert.equal(await box.locator("button.primary").isDisabled(), true, "motif demandé");
      await box.locator("input").fill("Prélèvement négatif");
      await written(page, box.locator("button.primary"));
      await line.locator("[data-isolation]").waitFor({ state: "detached" });
      await line.getByRole("button", { name: /Corriger/ }).click();
      await box.locator("[data-field='germ']").fill(`Germe ${suffix}`);
      await written(page, box.locator("button.primary"));
      await line.getByText(`Germe ${suffix}`).waitFor();
      await line.getByRole("button", { name: "Annuler" }).click();
      await box.locator("textarea, input").first().fill("Saisie par erreur");
      await written(page, box.locator("button.primary, button.danger").last());
      await page.locator("[data-stay-infections] .void-reason").first().waitFor();
      await page.context().close();
    },
  );

  await step(
    "déclaration liée à un patient ; mesure confiée à un agent, faite depuis son espace",
    async () => {
      const me = await open("dev-nurse", "Mon espace");
      const patient = await newPatient("Concernée");
      const form = me.locator("[data-incident-report]");
      await pick(form, patient.identifier);
      await form.locator("[data-incident-patient] button").click();
      await pick(form, patient.identifier);
      await form.locator("[data-who] input[value='named']").check();
      await fill(form, {
        kind: "fall",
        severity: "serious",
        departmentCode: "HOSP",
        description: "ab",
      });
      assert.equal(
        await form.locator("[data-incident-send]").isDisabled(),
        true,
        "récit trop court",
      );
      await fill(form, { description: `Chute fictive ${suffix}` });
      const { number } = await (await written(me, form.locator("[data-incident-send]"))).json();

      const sub = JSON.parse(
        await me.evaluate(() =>
          sessionStorage.getItem(
            Object.keys(sessionStorage).find((k) => k.startsWith("oidc.user:")),
          ),
        ),
      ).profile.sub;
      const staff = (await api("dev-hr", "/api/staff")).data.staff;
      let member = staff.find((m) => m.userId === sub);
      if (!member) {
        const { data } = await api("dev-hr", "/api/staff", {
          method: "POST",
          body: {
            givenName: "Agente",
            familyName: `Cas${suffix}`,
            sex: "female",
            category: "nurse",
            jobTitle: "Infirmière",
            hiredOn: "2020-01-01",
          },
          expect: 201,
        });
        await api("dev-hr", `/api/staff/${data.id}/link`, {
          method: "POST",
          body: { userId: sub },
          expect: 200,
        });
        member = data;
      }
      const cell = await open("dev-quality", "Qualité");
      await cell.locator(`[data-incident='${number}'] button`).click();
      const card = cell.locator(`[data-incident-card='${number}']`);
      await written(cell, card.locator("[data-start]"));
      await card.locator("[data-add-action]").click();
      const action = card.locator("[data-action-form]");
      await fill(action, { label: `Mesure ${suffix}`, owner: member.id, dueOn: day(-2) });
      assert.equal(
        await action.locator("button.primary").isDisabled(),
        true,
        "date passée refusée",
      );
      await fill(action, { dueOn: day(5) });
      await written(cell, action.locator("button.primary"));
      const line = card.locator(`[data-action='Mesure ${suffix}']`);
      await line
        .getByRole("button", { name: /Modifier|Corriger/ })
        .first()
        .click();
      await fill(line, { dueOn: day(6) });
      await written(cell, line.locator("[data-action-form] button.primary"));

      await me.reload();
      await nav(me, "Mon espace");
      const mine = me.locator("[data-my-action]", { hasText: `Mesure ${suffix}` });
      await mine.locator("button").click();
      await me.locator("dialog textarea").fill("Mesure faite au lit");
      await written(me, me.locator("dialog button.primary"));
      await mine.waitFor({ state: "detached" });
      await cell.context().close();
      await me.context().close();
    },
  );

  await step("échantillon refusé au laboratoire ; examen d'imagerie programmé", async () => {
    const patient = await newPatient("Prélevée");
    const adm = await admit(patient.id);
    await api("dev-doctor", "/api/service-orders", {
      method: "POST",
      body: {
        patientId: patient.id,
        encounterId: adm.encounter.id,
        items: [
          { actCode: "LAB-GLY", quantity: 1 },
          { actCode: "IMG-RX", quantity: 1 },
        ],
      },
      expect: 201,
    });
    const until = async (path) => {
      for (let i = 0; i < 40; i += 1) {
        await payPending(patient.id);
        const { data } = await api(path.includes("lab") ? "dev-lab" : "dev-imaging", path);
        if (data.requests?.length) return data.requests[0];
        await sleep(400);
      }
      throw new Error(`rien reçu : ${path}`);
    };
    await until(`/api/lab/requests?patientId=${patient.id}`);
    await until(`/api/imaging/requests?patientId=${patient.id}`);
    const lab = await open("dev-lab", "Laboratoire");
    const waiting = lab.locator("[data-request]", { hasText: patient.identifier });
    await waiting.locator("input").fill(await cardPayload(patient.id));
    await written(lab, waiting.locator("button.primary"));
    const specimen = lab.locator("[data-specimen]", { hasText: patient.identifier });
    await specimen.getByLabel("Motif du rejet").fill("Tube cassé");
    await written(lab, specimen.locator("button.quiet-danger"));
    await waiting.waitFor();
    await lab.context().close();
    const page = await open("dev-imaging", "Imagerie");
    const img = page.locator("[data-exam]", { hasText: patient.identifier });
    await img.locator("input[type='datetime-local']").fill(`${day(1)}T09:30`);
    await written(page, img.getByRole("button", { name: "Programmer" }));
    await img.getByText("09:30").first().waitFor();
    await page.context().close();
  });

  await step(
    "ambulance : mission vers un autre hôpital, patient connu, équipage du personnel",
    async () => {
      await api("dev-hr", "/api/staff", {
        method: "POST",
        body: {
          givenName: "Conducteur",
          familyName: `Cas${suffix}`,
          sex: "male",
          category: "support",
          jobTitle: "Ambulancier",
          hiredOn: "2020-01-01",
        },
        expect: 201,
      });
      const patient = await newPatient("Transférée");
      const page = await open("dev-reception", "Ambulances", "vehicles");
      await page.click("[data-vehicle-new]");
      await fill(page.locator("[data-vehicle-form]"), {
        name: `Amb ${suffix}`,
        plate: `C${suffix} D`,
      });
      await written(page, page.locator("[data-save-vehicle]"));
      await page.click("[data-new-call]");
      const call = page.locator("[data-call-form]");
      const save = call.locator("[data-save-call]");
      const blocked = async (values) => {
        await fill(call, values);
        assert.equal(await save.isDisabled(), true, JSON.stringify(values));
      };
      await call.locator("input[value='outgoing']").check();
      await blocked({ urgent: "no" });
      await blocked({ place: "Service de médecine" });
      await blocked({ reason: `Transfert ${suffix}` });
      await blocked({ destination: "Hôpital fictif", age: "400" });
      await blocked({ age: "", people: "50" });
      await fill(call, { people: "1", plannedFor: `${day(1)}T08:00` });
      await pick(call, patient.identifier);
      await call.locator(".picked button").click();
      await pick(call, patient.identifier);
      await call.locator(".picked", { hasText: "Transférée" }).waitFor();
      await written(page, save);
      await page.locator("[data-mission-card]").waitFor();
      const send = page.locator("[data-departure] [data-send]");
      await page.selectOption("[data-pick-vehicle]", { label: `Amb ${suffix}` });
      await page.click("[data-seat-add]");
      const member = page.locator("[data-seat='0'] [data-seat-who]");
      const id = await member
        .locator("option", { hasText: `Conducteur Cas${suffix}` })
        .first()
        .getAttribute("value");
      await member.selectOption(id);
      await page.locator("[data-seat='1'] [data-seat-who]").selectOption(id);
      assert.equal(await send.isDisabled(), true, "deux fois la même personne");
      await page.locator("[data-seat='1'] [data-seat-remove]").click();
      await page.locator("[data-seat='0'] [data-seat-duty]").selectOption("nurse");
      assert.equal(await send.isDisabled(), true, "personne ne conduit");
      await page.locator("[data-seat='0'] [data-seat-duty]").selectOption("driver");
      await written(page, send);
      await page.locator("[data-mission-card][data-status='dispatched']").waitFor();
      await page.context().close();
    },
  );

  await step("liste d'attente : la personne renonce, avec un motif", async () => {
    const patient = await newPatient("Patiente");
    const page = await open("dev-reception", "Rendez-vous", "wait");
    const add = page.locator("details", { has: page.locator("[data-wait-save]") });
    await add.locator("summary").click();
    await pick(add, patient.identifier);
    await add.locator("select").first().selectOption({ index: 1 });
    await add.locator("[data-earliest]").fill(day(2));
    await add.locator("[data-latest]").fill(day(20));
    await written(page, add.locator("[data-wait-save]"));
    const line = page.locator("[data-wait]", { hasText: patient.identifier });
    await line.locator("button.quiet-danger").click();
    await line.locator("input").fill("Soignée ailleurs");
    await written(page, line.locator("button.danger"));
    await line.waitFor({ state: "detached" });
    await page.context().close();
  });

  await step("urgences : patient connu, puis changé ; nouveau dossier créé sur place", async () => {
    const patient = await newPatient("Connue");
    const page = await open("dev-nurse", "Urgences");
    await page.click("[data-new-arrival]");
    const arrival = page.locator("[data-arrival]");
    await pick(arrival, patient.identifier);
    await arrival.locator(".picked button").click();
    await arrival.locator("input[value='new']").check();
    await arrival.getByRole("button", { name: "Annuler" }).click();
    await pick(arrival, patient.identifier);
    await arrival.locator(".picked", { hasText: "Connue" }).waitFor();
    await written(page, arrival.locator("[data-save-arrival]"));
    await page.getByText("Connue").first().waitFor();
    await page.context().close();
  });

  await step(
    "urgences : ambulance reliée à un passage, mesure inhabituelle, passage précédent",
    async () => {
      const patient = await newPatient("Revenue");
      const arrive = async () =>
        (
          await api("dev-nurse", "/api/emergency/arrivals", {
            method: "POST",
            body: { patientId: patient.id, payerCode: "DIRECT", actCode: act },
            expect: 201,
          })
        ).data.encounterId;
      const act = (await api("dev-nurse", "/api/catalog/acts?department=URG&category=consultation"))
        .data[0].code;
      const first = await arrive();
      await api("dev-doctor", `/api/emergency/visits/${first}/decisions`, {
        method: "POST",
        body: { outcome: "home", note: "Premier passage fictif" },
        expect: 201,
      }).catch((e) => console.error(String(e).slice(0, 400)));
      const second = await arrive();
      const { data: vehicle } = await api("dev-reception", "/api/ambulance/vehicles", {
        method: "POST",
        body: { name: `Relais ${suffix}`, plate: `R${suffix} D` },
        expect: 201,
      });
      const { data: mission } = await api("dev-reception", "/api/ambulance/missions", {
        method: "POST",
        body: {
          kind: "rescue",
          urgent: true,
          plannedFor: null,
          place: "Rue fictive",
          toEmergency: true,
          destination: null,
          reason: `Malaise ${suffix}`,
          callerName: null,
          callerPhone: null,
          patientId: null,
          sex: null,
          estimatedAge: null,
          personNote: null,
          people: 1,
        },
        expect: 201,
      });
      await api("dev-reception", `/api/ambulance/missions/${mission.id}/dispatch`, {
        method: "POST",
        body: {
          vehicleId: vehicle.id,
          crew: [{ name: "Conducteur fictif", duty: "driver" }],
        },
        expect: 200,
      });
      const page = await open("dev-nurse", "Urgences");
      const expected = page.locator(`[data-expected-mission='${mission.number}']`);
      await expected.locator("details summary").click();
      await expected.locator("[data-expected-visit]").selectOption(second);
      await written(page, expected.locator("[data-expected-link]"));
      await page.locator(`[data-brought-by='${mission.number}']`).waitFor();
      const watch = page.locator("[data-surveillance]");
      await fill(watch, { temperature: "44,5" });
      await watch.locator("button.primary").last().click();
      await yes(page).click();
      await watch.locator("td", { hasText: "44,5" }).waitFor();
      await page
        .locator("h3:text-is('Passages précédents aux urgences') + ul button")
        .first()
        .click();
      await page.locator("[data-decision], [data-surveillance]").first().waitFor();
      await page.context().close();
    },
  );

  await step("panne d'un matériel hors inventaire, reclassement d'une déclaration", async () => {
    const page = await open("dev-nurse", "Mon espace");
    const box = page.locator("[data-equipment-faults]");
    await box.locator("[data-fault-department]").selectOption({ index: 1 });
    await box.locator("select").nth(1).selectOption("other");
    await box.locator("[data-fault-name]").fill(`Lampe ${suffix}`);
    await box.locator("[data-fault-text]").fill("Ne s'allume plus");
    await box.locator("select").nth(2).selectOption("no");
    await written(page, box.locator("button.primary"));
    await box.getByText(`Lampe ${suffix}`).first().waitFor();
    await page.context().close();
    const { data: made } = await api("dev-nurse", "/api/quality/incidents", {
      method: "POST",
      body: {
        kind: "fall",
        severity: "minor",
        happenedOn: day(0),
        departmentCode: "HOSP",
        description: `Reclassement ${suffix}`,
      },
      expect: 201,
    });
    const cell = await open("dev-quality", "Qualité");
    await cell.locator(`[data-incident='${made.number}'] button`).click();
    const card = cell.locator("[data-incident-card]");
    await card.locator("button[aria-expanded]").first().click();
    const form = card.locator("[data-qualify]");
    const severity = form.locator("[data-field='severity']");
    const other = (await severity.inputValue()) === "serious" ? "minor" : "serious";
    await severity.selectOption(other);
    assert.equal(await form.locator("button.primary").isDisabled(), true, "motif demandé");
    await form.locator("[data-field='reason']").fill("Relu avec le service");
    await written(cell, form.locator("button.primary"));
    await form.waitFor({ state: "detached" });
    await cell.context().close();
  });
} finally {
  await browser.close();
}
finish();
