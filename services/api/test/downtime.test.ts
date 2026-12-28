import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import type { Role } from "../src/auth/permissions.ts";
import { BLANK_FILES, BLANK_FORMS, renderFile } from "../src/modules/downtime/forms.ts";
import { admitPatient, newPatient } from "./support/scenario.ts";
import { CASHIER, createWard, type Ward } from "./support/ward.ts";

/** Fiches papier de secours et ressaisie après une panne (P6-08). Toutes les valeurs de soin sont FICTIVES. */
let w: Ward;
const D = "/api/downtime";
const NURSE = "inf-d";
const DR = "dr-d";
type Stay = Awaited<ReturnType<Ward["stay"]>>;
let stay: Stay;
let other: Stay;
let outage: string;

const err = (r: { body: { error?: { code: string } } }) => r.body.error?.code;
/** Instant à `n` minutes de maintenant, à la seconde près. */
const min = (n: number): string => new Date(Date.now() + n * 60_000).toISOString();
const enter = (role: Role, body: Record<string, unknown>, sub?: string) =>
  w.call(role, "POST", `${D}/entries`, { outageId: outage, ...body }, sub);
const nurse = (body: Record<string, unknown>) =>
  enter("nurse", { occurredAt: min(-60), stayId: stay.id, ...body }, NURSE);
const blanks = async (role: Role, form: string, count = 1): Promise<string[]> => {
  const res = await w.call(role, "POST", `${D}/blank-prints`, { form, count });
  assert.equal(res.status, 201, res.raw);
  return res.body.numbers;
};
let rank = 0;
/** Fiche gardée d'avance, numérotée à la main. */
const handSheet = () => `M-HOSP-${String(1000 + (rank += 1))}-01`;
const vitals = (value = 37.2) => ({
  kind: "record",
  record: { vitals: [{ kind: "temperature", value }] },
});
const count = async (sql: string, args: unknown[] = []) =>
  Number((await w.db.owner.query(`select count(*) n from ${sql}`, args)).rows[0].n);

before(async () => {
  w = await createWard();
  await w.staff(NURSE, "nurse");
  await w.staff(DR, "physician");
  stay = await w.stay("MED-01");
  other = await w.stay("MED-02");
  await w.db.owner.query("update hosp.stays set admitted_at = now() - interval '1 day'");
  const res = await w.call("nurse", "POST", `${D}/outages`, {
    startedAt: min(-180),
    endedAt: min(-10),
    note: "essai fictif",
  });
  assert.equal(res.status, 201, res.raw);
  outage = res.body.id;
});
after(() => w.close());

test("fiches de l'unité : une par patient, avec l'heure d'édition, la limite et une trace par patient", async () => {
  await w.db.owner.query("update identity.patients set given_name = '<b>Nom</b>' where id = $1", [
    stay.patientId,
  ]);
  const order = await w.call(
    "doctor",
    "POST",
    `/api/stays/${stay.id}/treatments`,
    {
      kind: "care",
      label: "Pansement <i>fictif</i>",
      times: ["00:00", "06:00", "12:00", "18:00"],
      asNeeded: false,
    },
    DR,
  );
  assert.equal(order.status, 201, order.raw);
  const res = await w.call("nurse", "POST", `${D}/ward-prints`, { ward: "Médecine" }, NURSE);
  assert.equal(res.status, 201, res.raw);
  assert.equal(res.body.numbers.length, 2);
  assert.equal(Date.parse(res.body.until) - Date.parse(res.body.printedAt), 24 * 3_600_000);
  const html = res.body.html as string;
  assert.ok(html.includes("&lt;b&gt;Nom&lt;/b&gt;") && !html.includes("<b>Nom"), "nom échappé");
  assert.ok(html.includes("Pansement &lt;i&gt;fictif"), "soin échappé");
  assert.ok(
    !html.includes("<style") && !html.includes("<script"),
    "compatible avec la politique du site",
  );
  assert.ok(html.includes("Prises prévues jusqu&#39;au") && html.includes('lang="ar"'));
  assert.ok(html.includes("Rien d&#39;enregistré : demandez au patient"));
  for (const n of res.body.numbers) assert.ok(html.includes(`data-sheet="${n}"`));
  const audit = await w.db.owner.query(
    "select patient_id from audit.log where action = 'downtime.ward-print'",
  );
  assert.deepEqual(
    audit.rows.map((r) => r.patient_id).sort(),
    [stay.patientId, other.patientId].sort(),
  );
  const last = await w.call("doctor", "GET", `${D}/ward-prints`);
  assert.equal(last.body.prints[0].ward, "Médecine");
  assert.equal(last.body.prints[0].printedAt, res.body.printedAt);

  const sheet = await w.call("nurse", "GET", `${D}/sheets/${res.body.numbers[0]}`);
  assert.equal(sheet.status, 200, sheet.raw);
  assert.ok([stay.id, other.id].includes(sheet.body.stay.id));
  const wrong = sheet.body.stay.id === stay.id ? other.id : stay.id;
  assert.equal(
    err(await nurse({ ...vitals(), sheet: res.body.numbers[0], line: 1, stayId: wrong })),
    "sheet_other_patient",
  );
});

test("fiches de l'unité : unité inconnue, unité vide, rôles refusés", async () => {
  const print = (role: Role, ward: string) => w.call(role, "POST", `${D}/ward-prints`, { ward });
  assert.equal(err(await print("nurse", "Nulle part")), "unknown_ward");
  const empty = await w.db.owner.query(
    "select distinct ward from hosp.beds where ward <> 'Médecine' and active limit 1",
  );
  assert.equal(err(await print("nurse", empty.rows[0].ward)), "ward_empty");
  assert.equal((await print("nurse", "")).status, 400);
  assert.equal((await print("cashier", "Médecine")).status, 403);
  assert.equal((await w.call("cashier", "GET", `${D}/ward-prints`)).status, 403);
});

test("fiches vierges : numéros qui se suivent sans doublon, même demandées ensemble ; chacun ses fiches", async () => {
  const lots = await Promise.all([
    blanks("cashier", "receipt", 3),
    blanks("cashier", "receipt", 3),
    blanks("cashier", "receipt", 3),
  ]);
  const all = lots.flat().sort();
  assert.equal(new Set(all).size, 9);
  assert.equal(
    Number(all[8]?.slice(3)) - Number(all[0]?.slice(3)),
    8,
    "aucun trou dans la suite des reçus",
  );
  const res = await w.call("reception", "POST", `${D}/blank-prints`, {
    form: "admission",
    count: 2,
  });
  assert.equal(res.body.html.match(/data-form="admission"/g).length, 2);
  for (const [role, form] of [
    ["cashier", "record"],
    ["reception", "receipt"],
    ["nurse", "receipt"],
  ] as const)
    assert.equal(
      err(await w.call(role, "POST", `${D}/blank-prints`, { form, count: 1 })),
      "forbidden",
    );
  assert.equal(
    (await w.call("nurse", "POST", `${D}/blank-prints`, { form: "record", count: 51 })).status,
    400,
  );
  assert.equal(
    (await w.call("lab", "POST", `${D}/blank-prints`, { form: "record", count: 1 })).status,
    403,
  );
});

test("les fichiers gardés d'avance sont à jour, sans numéro imprimé ni adresse du serveur", () => {
  for (const form of BLANK_FORMS) {
    const file = readFileSync(
      new URL(`../../../apps/portal/public/secours/${BLANK_FILES[form]}`, import.meta.url),
      "utf8",
    );
    assert.equal(file, renderFile(form), "relancez node services/api/src/blank-forms-cli.ts");
    assert.ok(file.includes('href="secours.css"') && !/https?:|data-number/.test(file));
  }
});

test("ressaisie : l'heure réelle va au soin, l'heure de saisie reste à part, et la fiche le dit", async () => {
  const sheet = handSheet();
  const real = min(-95);
  const rec = await nurse({ ...vitals(38.1), sheet, line: 1, occurredAt: real });
  assert.equal(rec.status, 201, rec.raw);
  assert.equal(rec.body.occurredAt, real);
  assert.ok(Date.parse(rec.body.recordedAt) - Date.parse(real) > 90 * 60_000);
  const row = await w.db.owner.query(
    `select r.observed_at, r.recorded_at from nursing.records r join downtime.entries e on e.entity_id = r.id::text where e.id = $1`,
    [rec.body.id],
  );
  assert.equal(row.rows[0].observed_at.toISOString(), real);
  assert.ok(Date.now() - row.rows[0].recorded_at.getTime() < 60_000);

  // Prescription faite sur papier, puis donnée sur papier : la prise suit la prescription.
  const presc = await enter(
    "doctor",
    {
      kind: "prescription",
      sheet,
      line: 2,
      stayId: stay.id,
      occurredAt: min(-90),
      treatment: { kind: "care", label: "Soin fictif", asNeeded: true },
    },
    DR,
  );
  assert.equal(presc.status, 201, presc.raw);
  const orderId = (
    await w.db.owner.query("select entity_id from downtime.entries where id = $1", [presc.body.id])
  ).rows[0].entity_id;
  const given = await nurse({
    kind: "administration",
    orderId,
    outcome: "given",
    sheet,
    line: 3,
    occurredAt: min(-80),
  });
  assert.equal(given.status, 201, given.raw);
  const note = await enter(
    "doctor",
    { kind: "note", text: "Note fictive", sheet, line: 4, stayId: stay.id, occurredAt: min(-70) },
    DR,
  );
  assert.equal(note.status, 201, note.raw);

  const marks = await w.call("nurse", "GET", `${D}/marks?stayId=${stay.id}`);
  assert.deepEqual(marks.body.marks.map((m: { kind: string }) => m.kind).sort(), [
    "administration",
    "note",
    "prescription",
    "record",
  ]);
  assert.equal((await w.call("cashier", "GET", `${D}/marks?stayId=${stay.id}`)).status, 403);
  assert.equal(await count("audit.log where action = 'downtime.enter'"), 4);

  // La personne à l'accueil ne voit pas les soins dans la liste de la panne.
  const seen = await w.call("reception", "GET", `${D}/outages/${outage}`);
  assert.equal(seen.status, 200, seen.raw);
  assert.equal(seen.body.entries.length, 0);
  assert.equal((await w.call("admin", "GET", `${D}/outages/${outage}`)).body.entries.length, 4);
});

test("ressaisie : les contrôles des soins s'appliquent, et un refus ne prend pas la ligne", async () => {
  const sheet = handSheet();
  const line = { sheet, line: 1 };
  assert.equal(err(await nurse({ ...vitals(400), ...line })), "vital_impossible");
  assert.equal(
    err(
      await nurse({
        kind: "administration",
        orderId: crypto.randomUUID(),
        outcome: "given",
        ...line,
      }),
    ),
    "not_found",
  );
  const mine = await w.call(
    "doctor",
    "POST",
    `/api/stays/${other.id}/treatments`,
    { kind: "care", label: "Soin fictif", asNeeded: true },
    DR,
  );
  assert.equal(
    err(await nurse({ kind: "administration", orderId: mine.body.id, outcome: "given", ...line })),
    "order_other_patient",
  );
  assert.equal(err(await nurse({ ...vitals(), ...line, occurredAt: min(-200) })), "outside_outage");
  assert.equal((await nurse({ ...vitals(), ...line, occurredAt: min(30) })).status, 400);
  assert.equal(err(await nurse({ ...vitals(), ...line, sheet: "FS-999999" })), "not_found");
  assert.equal((await nurse({ ...vitals(), ...line, sheet: "12" })).status, 400);
  const [receipt] = await blanks("cashier", "receipt");
  assert.equal(err(await nurse({ ...vitals(), ...line, sheet: receipt })), "sheet_wrong_form");
  assert.equal(
    err(await nurse({ kind: "note", text: "Note fictive", ...line })),
    "forbidden",
    "l'infirmier n'écrit pas la note du médecin",
  );
  assert.equal((await enter("lab", { ...vitals(), ...line, occurredAt: min(-60) })).status, 403);
  assert.equal(
    err(await nurse({ ...vitals(), ...line, outageId: crypto.randomUUID() })),
    "not_found",
  );
  const now = await nurse({ ...vitals(), ...line });
  assert.equal(now.status, 201, now.raw);
});

test("même ligne ressaisie par deux personnes en même temps : un seul soin, l'autre sait par qui", async () => {
  const sheet = handSheet();
  const before = await count("nursing.records");
  const both = await Promise.all([
    nurse({ ...vitals(), sheet, line: 5 }),
    enter("nurse", { ...vitals(), sheet, line: 5, occurredAt: min(-60), stayId: stay.id }, "inf-2"),
  ]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  const refused = both.find((r) => r.status === 409);
  assert.equal(refused && err(refused), "line_already_entered");
  assert.match(refused?.body.error.message, /ressaisie, par \S+/);
  assert.equal(await count("nursing.records"), before + 1);
});

test("entrée au lit pendant la panne : les nuits comptent depuis l'heure réelle", async () => {
  const patient = await newPatient(w.call, "Entree");
  const adm = await admitPatient(w.call, patient.id);
  const made = await w.call("doctor", "POST", "/api/stays", {
    patientId: patient.id,
    encounterId: adm.encounter.id,
    items: [{ actCode: "HOSP-1J", quantity: 1 }],
  });
  const [sheet] = await blanks("reception", "admission");
  const bed = (over = {}) =>
    nurse({ kind: "bed", sheet, line: 2, stayId: made.body.id, bedCode: "MED-03", ...over });
  assert.equal((await bed()).status, 409, "la caisse n'a pas encore encaissé");
  await w.pay(made.body.order.number);
  assert.equal(err(await bed({ bedCode: "MED-01" })), "bed_occupied");
  const real = min(-120);
  const res = await bed({ occurredAt: real });
  assert.equal(res.status, 201, res.raw);
  assert.equal(res.body.reference, made.body.number);
  const row = await w.db.owner.query("select admitted_at from hosp.stays where id = $1", [
    made.body.id,
  ]);
  assert.equal(row.rows[0].admitted_at.toISOString(), real);
  assert.equal(
    err(
      await nurse({
        ...vitals(),
        sheet: handSheet(),
        line: 1,
        stayId: made.body.id,
        occurredAt: min(-150),
      }),
    ),
    "observed_before_stay",
  );
});

test("reçu papier : pris par une personne, relié au vrai reçu, écart expliqué, jamais deux fois", async () => {
  const [a, b, c] = (await blanks("cashier", "receipt", 3)) as [string, string, string];
  const take = (sheet: string, amount: number, sub = CASHIER) =>
    enter("cashier", { kind: "payment", sheet, line: 1, occurredAt: min(-50), amount }, sub);
  const link = (id: string, body: Record<string, unknown>, sub = CASHIER) =>
    w.call("cashier", "POST", `${D}/entries/${id}/link`, body, sub);
  const first = await take(a, 2000);
  assert.equal(first.status, 201, first.raw);
  assert.equal(first.body.status, "started");
  const twin = await take(a, 2000, "caissier-2");
  assert.equal(err(twin), "line_already_entered");
  assert.match(twin.body.error.message, /déjà commencé/);

  const patient = await newPatient(w.call, "Paye");
  const adm = await admitPatient(w.call, patient.id);
  const paid = await w.call(
    "cashier",
    "POST",
    `/api/billing/invoices/${adm.invoice.id}/pay`,
    { method: "cash", receivedAmount: 2000 },
    CASHIER,
  );
  assert.equal(paid.status, 200, paid.raw);
  const receipt = (
    await w.db.owner.query("select receipt_number from billing.payments where invoice_id = $1", [
      adm.invoice.id,
    ])
  ).rows[0].receipt_number as string;

  assert.equal(err(await link(first.body.id, { reference: receipt }, "caissier-2")), "forbidden");
  assert.equal(err(await link(first.body.id, { reference: "R-INCONNU" })), "unknown_reference");
  assert.equal(err(await link(crypto.randomUUID(), { reference: receipt })), "not_found");
  const linked = await link(first.body.id, { reference: receipt });
  assert.equal(linked.status, 200, linked.raw);
  assert.equal(linked.body.status, "done");
  assert.equal(err(await link(first.body.id, { reference: receipt })), "entry_finished");

  const third = await take(c, 2500);
  assert.equal(err(await link(third.body.id, { reference: receipt })), "amount_differs");
  assert.equal(
    err(await link(third.body.id, { reference: receipt, note: "écart fictif" })),
    "reference_used",
  );
  // Reçu fait avant la panne : ce n'est pas la ressaisie de cette fiche.
  await w.db.owner.query(
    "update downtime.outages set started_at = now() - interval '1 minute', ended_at = now() + interval '1 minute' where id = $1",
    [outage],
  );
  await w.db.owner.query("alter table billing.payments disable trigger user");
  await w.db.owner.query(
    "update billing.payments set paid_at = now() - interval '1 hour' where receipt_number = $1",
    [receipt],
  );
  await w.db.owner.query("alter table billing.payments enable trigger user");
  assert.equal(
    err(await link(third.body.id, { reference: receipt, note: "écart fictif" })),
    "reference_too_old",
  );
  await w.db.owner.query(
    "update downtime.outages set started_at = $2, ended_at = $3 where id = $1",
    [outage, min(-180), min(-10)],
  );

  // Clôture : une fiche commencée la bloque, puis le reçu manquant entre deux reçus utilisés.
  const close = (body = {}) => w.call("admin", "POST", `${D}/outages/${outage}/close`, body);
  const open = await close();
  assert.equal(err(open), "entries_open");
  assert.deepEqual(open.body.error.details.sheets, [c]);
  const release = (id: string, role: Role = "cashier", sub = CASHIER) =>
    w.call(role, "POST", `${D}/entries/${id}/release`, { reason: "pris par erreur" }, sub);
  assert.equal(err(await release(third.body.id, "cashier", "caissier-2")), "forbidden");
  assert.equal((await release(third.body.id)).status, 200);
  assert.equal(err(await release(third.body.id)), "entry_finished");
  const again = await take(c, 2500, "caissier-2");
  assert.equal(again.status, 201, "une fiche libérée se reprend");
  assert.equal((await release(again.body.id, "admin", "chef")).status, 200);
  const voided = await enter("cashier", { kind: "void", sheet: c, reason: "reçu déchiré" });
  assert.equal(voided.status, 201, voided.raw);
  assert.equal(err(await take(c, 100)), "sheet_void");
  assert.equal(
    err(await enter("nurse", { kind: "void", sheet: b, reason: "reçu déchiré" })),
    "forbidden",
  );
  const seen = await w.call("cashier", "GET", `${D}/outages/${outage}`, undefined, CASHIER);
  assert.deepEqual(seen.body.missingReceipts, [b]);
  const missing = await close();
  assert.equal(err(missing), "receipts_missing");
  assert.equal(
    err(await enter("cashier", { kind: "void", sheet: a, reason: "déjà fait" })),
    "line_already_entered",
  );
  const closed = await close({ note: "reçu perdu, essai fictif" });
  assert.equal(closed.status, 200, closed.raw);
  assert.equal(err(await take(b, 100)), "outage_closed");
  assert.equal(err(await close()), "outage_closed");

  const reopen = (id = outage) =>
    w.call("admin", "POST", `${D}/outages/${id}/reopen`, { reason: "fiche retrouvée" });
  assert.equal((await reopen()).status, 200);
  assert.equal(err(await reopen()), "outage_open");
  assert.equal(err(await reopen(crypto.randomUUID())), "not_found");
});

test("admission et demande papier : reliées à leur numéro dans le système", async () => {
  const patient = await newPatient(w.call, "Papier");
  const [form] = await blanks("reception", "admission");
  const taken = await enter("reception", {
    kind: "admission",
    sheet: form,
    line: 1,
    occurredAt: min(-40),
  });
  const adm = await admitPatient(w.call, patient.id);
  const done = await w.call("reception", "POST", `${D}/entries/${taken.body.id}/link`, {
    reference: adm.invoice.number.toLowerCase(),
  });
  assert.equal(done.status, 200, done.raw);
  const [asked] = await blanks("doctor", "order");
  const start = await enter("doctor", {
    kind: "order",
    sheet: asked,
    line: 1,
    occurredAt: min(-40),
  });
  const order = await w.order(stay.id, "LAB-GLY");
  const linked = await w.call("doctor", "POST", `${D}/entries/${start.body.id}/link`, {
    reference: order.number,
  });
  assert.equal(linked.status, 200, linked.raw);
  const seen = await w.call("doctor", "GET", `${D}/sheets/${asked}`);
  assert.equal(seen.body.lines[0].status, "done");
  assert.equal(err(await w.call("cashier", "GET", `${D}/sheets/${asked}`)), "forbidden");
  assert.equal((await w.call("doctor", "GET", `${D}/sheets/FS-999999`)).status, 404);
  assert.equal((await w.call("doctor", "GET", `${D}/sheets/xx`)).status, 400);
});

test("pannes : jamais deux aux mêmes heures ; les heures se corrigent sans perdre une saisie", async () => {
  const declare = (from: number, to: number, role: Role = "nurse") =>
    w.call(role, "POST", `${D}/outages`, { startedAt: min(from), endedAt: min(to) });
  assert.equal(err(await declare(-60, -30)), "outage_overlaps");
  assert.equal((await declare(-300, -400)).status, 400);
  assert.equal((await declare(-300, 60)).status, 400);
  assert.equal((await declare(-300, -290, "lab")).status, 403);
  const both = await Promise.all([declare(-500, -400), declare(-450, -350)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  const list = await w.call("reception", "GET", `${D}/outages`);
  assert.equal(list.body.outages.length, 2);

  const times = (id: string, from: number, to: number, role: Role = "admin") =>
    w.call(role, "POST", `${D}/outages/${id}/times`, { startedAt: min(from), endedAt: min(to) });
  assert.equal(err(await times(outage, -30, -10)), "entries_outside");
  assert.equal(err(await times(outage, -460, -10)), "outage_overlaps");
  assert.equal((await times(outage, -190, -5)).status, 200);
  assert.equal(err(await times(crypto.randomUUID(), -30, -10)), "not_found");
  assert.equal((await times(outage, -190, -5, "nurse")).status, 403);
  for (const action of ["close", "reopen"])
    assert.equal(
      (await w.call("nurse", "POST", `${D}/outages/${outage}/${action}`, { reason: "essai" }))
        .status,
      403,
    );
  assert.equal((await w.call("nurse", "GET", `${D}/outages/${crypto.randomUUID()}`)).status, 404);
  assert.equal((await w.call("lab", "GET", `${D}/outages`)).status, 403);
});

test("clôture et ressaisie en même temps : aucune saisie ne tombe dans une panne close", async () => {
  const [saved, closed] = await Promise.all([
    nurse({ ...vitals(), sheet: handSheet(), line: 1 }),
    w.call("admin", "POST", `${D}/outages/${outage}/close`, { note: "essai fictif" }),
  ]);
  assert.equal(closed.status, 200, closed.raw);
  assert.ok(saved.status === 201 || err(saved) === "outage_closed", saved.raw);
  assert.equal(
    await count(
      "downtime.entries e join downtime.outages o on o.id = e.outage_id where o.closed_at < e.recorded_at",
    ),
    0,
  );
});
