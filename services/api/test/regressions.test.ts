// La consultation payée d'avance a ses propres tests : ici elle n'est pas le sujet.
process.env.CONSULTATION_PAYMENT_REQUIRED = "false";
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import type { RequestContext } from "../src/audit/audit.ts";
import { every } from "../src/common/periodic.ts";
import { localDate, localToUtc } from "../src/common/time.ts";
import { createPool, withTransaction } from "../src/db.ts";
import { databaseFailure } from "../src/failures.ts";
import { enqueueArrival, listQueue } from "../src/modules/appointments/queue.ts";
import { sendDueReminders } from "../src/modules/appointments/reminders.ts";
import { slotsFor } from "../src/modules/appointments/schedule.ts";
import { revenueReport } from "../src/modules/billing/service.ts";
import { CreatePatientSchema } from "../src/modules/identity/schemas.ts";
import { createPatient } from "../src/modules/identity/service.ts";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import {
  admitPatient,
  importCatalogs,
  importClinicalCatalogs,
  makeCaller,
  newPatient,
  openCash,
  startConsultation,
  type Caller,
} from "./support/scenario.ts";

/** Un test par défaut trouvé pendant l'audit du noyau : chacun échouait avant sa correction. */

let db: TestDatabase;
let t: TestApp;
let call: Caller;
const CASHIER = "caissier-regr";
const DR = "dr-regr";
const ctx: RequestContext = {
  user: { id: "u-regr", name: "Accueil", roles: ["reception"] },
  requestId: "req-regr",
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
  await importCatalogs(call);
  await importClinicalCatalogs(call);
  await openCash(call, CASHIER);
});
after(async () => {
  await t.close();
  await db.drop();
});

const admission = (patientId: string) => ({
  patientId,
  departmentCode: "CONS",
  payerCode: "DIRECT",
  actCode: "CONS-GEN",
});

async function placeOrder(patientId: string, encounterId: string, actCode: string) {
  const order = await call(
    "doctor",
    "POST",
    "/api/service-orders",
    { patientId, encounterId, items: [{ actCode, quantity: 1 }] },
    DR,
  );
  assert.equal(order.status, 201, order.raw);
  await t.dispatcher.drain();
  return order.body as { id: string; number: string };
}
async function pendingInvoice(orderNumber: string) {
  const res = await call(
    "cashier",
    "GET",
    `/api/billing/invoices?status=pending&orderNumber=${orderNumber}`,
    undefined,
    CASHIER,
  );
  return res.body.invoices[0] as { id: string };
}
async function pay(invoiceId: string) {
  const res = await call(
    "cashier",
    "POST",
    `/api/billing/invoices/${invoiceId}/pay`,
    { method: "cash", receivedAmount: 1_000_000 },
    CASHIER,
  );
  await t.dispatcher.drain();
  return res;
}

/* ------------------------------------------------------------------ admission */

test("un patient revient dans le même service : réadmis une fois sa consultation clôturée, pas avant", async () => {
  const { patient, consultation } = await startConsultation(call, DR, "Retour");
  const refused = await call("reception", "POST", "/api/admissions", admission(patient.id));
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.code, "encounter_already_open");
  assert.match(
    refused.body.error.message,
    /n'est pas clôturée/,
    "la consultation oubliée est nommée",
  );

  await call(
    "doctor",
    "POST",
    `/api/consultations/${consultation.id}/diagnoses`,
    { code: "J06" },
    DR,
  );
  const closed = await call(
    "doctor",
    "POST",
    `/api/consultations/${consultation.id}/close`,
    undefined,
    DR,
  );
  assert.equal(closed.status, 200, closed.raw);
  const again = await call("reception", "POST", "/api/admissions", admission(patient.id));
  assert.equal(again.status, 201, again.raw);
  const encounters = await db.owner.query(
    "select status, closed_at is not null as dated from billing.encounters where patient_id = $1 order by opened_at",
    [patient.id],
  );
  assert.deepEqual(encounters.rows, [
    { status: "closed", dated: true },
    { status: "open", dated: false },
  ]);
});

test("un passage de plus de 24 h sans consultation ne bloque plus le patient", async () => {
  const p = await newPatient(call, "Jamais vu");
  const { encounter } = await admitPatient(call, p.id);
  assert.equal((await call("reception", "POST", "/api/admissions", admission(p.id))).status, 409);
  await db.owner.query(
    "update billing.encounters set opened_at = now() - interval '25 hours' where id = $1",
    [encounter.id],
  );
  assert.equal((await call("reception", "POST", "/api/admissions", admission(p.id))).status, 201);
});

test("deux guichets admettent le même patient en même temps : une seule admission, une seule facture", async () => {
  const p = await newPatient(call, "Double");
  const res = await Promise.all(
    [1, 2, 3].map(() => call("reception", "POST", "/api/admissions", admission(p.id))),
  );
  assert.deepEqual(res.map((r) => r.status).sort(), [201, 409, 409]);
  const n = await db.owner.query(
    "select count(*)::int as n from billing.invoices where patient_id = $1",
    [p.id],
  );
  assert.equal(n.rows[0].n, 1);
});

/* ------------------------------------------------------------------ caisse */

test("ouverture de caisse en double clic : un refus clair, jamais une erreur technique", async () => {
  const res = await Promise.all(
    [1, 2, 3].map(() =>
      call("cashier", "POST", "/api/billing/cash-sessions/open", undefined, "caissier-double"),
    ),
  );
  assert.deepEqual(res.map((r) => r.status).sort(), [201, 409, 409]);
  assert.ok(
    res.filter((r) => r.status === 409).every((r) => r.body.error.code === "cash_session_open"),
  );
});

test("un paiement ne tombe jamais dans une caisse en cours de clôture", async () => {
  const sub = "caissier-cloture";
  const session = await openCash(call, sub);
  const { invoice } = await admitPatient(call, (await newPatient(call, "Clôture")).id);
  const closing = await db.owner.connect();
  try {
    // La clôture a verrouillé la caisse et compté les espèces, mais n'est pas encore validée.
    await closing.query("begin");
    await closing.query("select 1 from billing.cash_sessions where id = $1 for update", [
      session.id,
    ]);
    const paying = call(
      "cashier",
      "POST",
      `/api/billing/invoices/${invoice.id}/pay`,
      { method: "cash", receivedAmount: 5000 },
      sub,
    );
    await sleep(150);
    await closing.query(
      "update billing.cash_sessions set closed_at = now(), expected_cash = 0, counted_cash = 0, difference = 0 where id = $1",
      [session.id],
    );
    await closing.query("commit");
    const res = await paying;
    assert.equal(res.status, 409, res.raw);
    assert.equal(res.body.error.code, "no_cash_session");
  } finally {
    closing.release();
  }
});

test("la file de la caisse montre les patients du jour même quand de vieilles factures restent impayées", async () => {
  const p = await newPatient(call, "Vieilles factures");
  await db.owner.query(
    `insert into billing.invoices (kind, number, patient_id, payer_code, total, patient_amount, payer_amount, issued_by, issued_at)
     select 'invoice', 'F-OLD' || g, $1, 'DIRECT', 100, 100, 0, 'x', now() - interval '30 days' - g * interval '1 hour'
       from generate_series(1, 60) g`,
    [p.id],
  );
  const today = await admitPatient(call, (await newPatient(call, "Du jour")).id);
  const list = await call(
    "cashier",
    "GET",
    "/api/billing/invoices?status=pending",
    undefined,
    CASHIER,
  );
  const numbers = (list.body.invoices as { number: string }[]).map((i) => i.number);
  assert.equal(numbers.length, 50);
  assert.ok(numbers.includes(today.invoice.number));
  await db.owner.query(
    "update billing.invoices set status = 'credited' where number like 'F-OLD%'",
  );
});

test("les jours du rapport de recettes ne dépendent pas du fuseau de la session de la base", async () => {
  const { invoice } = await admitPatient(call, (await newPatient(call, "Fuseau")).id);
  assert.equal((await pay(invoice.id)).status, 200);
  // 21 h 30 UTC le 9 = 0 h 30 le 10 à Djibouti.
  await db.owner.query("alter table billing.payments disable trigger user");
  await db.owner.query(
    "update billing.payments set paid_at = '2026-03-09T21:30:00Z' where invoice_id = $1",
    [invoice.id],
  );
  await db.owner.query("alter table billing.payments enable trigger user");
  for (const zone of ["UTC", "Asia/Tokyo", "America/Los_Angeles"]) {
    const url = new URL(db.appUrl);
    url.searchParams.set("options", `-c timezone=${zone}`);
    const pool = createPool(url.toString(), 2);
    try {
      const on = (day: string) => revenueReport(pool, { from: day, to: day, groupBy: "day" });
      const tenth = await on("2026-03-10");
      assert.equal(tenth.total, 2000, zone);
      assert.equal(tenth.rows[0]?.key, "2026-03-10", zone);
      assert.equal((await on("2026-03-09")).total, 0, zone);
    } finally {
      await pool.end();
    }
  }
});

/* ------------------------------------------------------------------ demandes et services */

test("un service démarre un ticket pendant qu'un avoir annule la demande : pas d'interblocage", async () => {
  const p = await newPatient(call, "Verrous");
  const { encounter } = await admitPatient(call, p.id);
  const order = await placeOrder(p.id, encounter.id, "LAB-GLY");
  await pay((await pendingInvoice(order.number)).id);
  const ticket = (
    await db.owner.query("select id from orders.department_tickets where order_id = $1", [order.id])
  ).rows[0] as { id: string };
  const cancelling = await db.owner.connect();
  try {
    await cancelling.query("begin");
    await cancelling.query("select 1 from orders.service_orders where id = $1 for update", [
      order.id,
    ]);
    const starting = call(
      "lab",
      "POST",
      `/api/department-tickets/${ticket.id}/start`,
      undefined,
      "tech-regr",
    );
    await sleep(150);
    await cancelling.query(
      "select 1 from orders.department_tickets where order_id = $1 for update",
      [order.id],
    );
    await cancelling.query("commit");
    assert.equal((await starting).status, 200);
  } finally {
    cancelling.release();
  }
});

test("une demande d'analyses annulée par un avoir n'est plus « à prélever »", async () => {
  const p = await newPatient(call, "Avoir labo");
  const { encounter } = await admitPatient(call, p.id);
  const order = await placeOrder(p.id, encounter.id, "LAB-GLY");
  const invoice = await pendingInvoice(order.number);
  await pay(invoice.id);
  const statusOf = async () =>
    (await call("lab", "GET", `/api/lab/requests?patientId=${p.id}`)).body.requests[0].status;
  assert.equal(await statusOf(), "pending");
  const credit = await call("cashier", "POST", `/api/billing/invoices/${invoice.id}/credit-note`, {
    reason: "demande faite par erreur",
  });
  assert.equal(credit.status, 201, credit.raw);
  await t.dispatcher.drain();
  assert.equal(await statusOf(), "cancelled");
  const pending = await call("lab", "GET", `/api/lab/requests?patientId=${p.id}&status=pending`);
  assert.equal(pending.body.requests.length, 0);
});

test("la liste du laboratoire ne se fige pas quand l'historique est long", async () => {
  await db.owner.query(
    `insert into lab.requests (number, ticket_id, ticket_code, order_id, patient_id, prescriber_id, status, created_at)
     select 'R-OLD' || g, gen_random_uuid(), 'T-OLD' || g, gen_random_uuid(), gen_random_uuid(), 'd', 'completed',
            now() - interval '10 days' - g * interval '1 minute' from generate_series(1, 400) g`,
  );
  await db.owner.query(
    `insert into lab.specimens (number, request_id, specimen_type, status, collected_by, collected_at)
     select 'S-OLD' || right(number, -5), id, 'Sérum', 'received', 'x', created_at from lab.requests where number like 'R-OLD%'`,
  );
  const p = await newPatient(call, "Aujourd'hui");
  const { encounter } = await admitPatient(call, p.id);
  await pay((await pendingInvoice((await placeOrder(p.id, encounter.id, "LAB-GLY")).number)).id);
  const list = (await call("lab", "GET", "/api/lab/requests")).body.requests as {
    patient: { id: string } | null;
  }[];
  assert.equal(
    list.at(-1)?.patient?.id,
    p.id,
    "la demande du jour est visible, en ordre d'arrivée",
  );
  await db.owner.query(
    `insert into lab.specimens (number, request_id, specimen_type, status, collected_by)
     select 'S-NEW', id, 'Sérum', 'received', 'x' from lab.requests where patient_id = $1`,
    [p.id],
  );
  const specimens = (await call("lab", "GET", "/api/lab/specimens?status=received")).body
    .specimens as { number: string }[];
  assert.equal(specimens.at(-1)?.number, "S-NEW");
});

test("validation technique d'un échantillon inconnu : introuvable, et non « déjà validé »", async () => {
  const res = await call(
    "lab",
    "POST",
    "/api/lab/specimens/00000000-0000-4000-8000-000000000000/validate-technical",
  );
  assert.equal(res.status, 404, res.raw);
});

/* ------------------------------------------------------------------ hospitalisation */

async function newStay(patientId: string, encounterId: string) {
  const stay = await call(
    "doctor",
    "POST",
    "/api/stays",
    { patientId, encounterId, items: [{ actCode: "HOSP-1J", quantity: 1 }] },
    DR,
  );
  await t.dispatcher.drain();
  return stay;
}

test("un forfait d'hospitalisation annulé à la caisse ne bloque pas un nouveau séjour", async () => {
  const p = await newPatient(call, "Séjour annulé");
  const { encounter } = await admitPatient(call, p.id);
  const first = await newStay(p.id, encounter.id);
  assert.equal(first.status, 201, first.raw);
  assert.equal((await newStay(p.id, encounter.id)).status, 409);
  const invoice = await pendingInvoice(first.body.order.number);
  await call("cashier", "POST", `/api/billing/invoices/${invoice.id}/credit-note`, {
    reason: "le patient renonce",
  });
  await t.dispatcher.drain();
  const second = await newStay(p.id, encounter.id);
  assert.equal(second.status, 201, second.raw);
  const old = await db.owner.query("select status from hosp.stays where id = $1", [first.body.id]);
  assert.equal(old.rows[0].status, "cancelled");
});

test("séjour en cours : dossier fusionné et payeur retiré du catalogue n'empêchent ni les soins ni la sortie", async () => {
  const p = await newPatient(call, "Fusion séjour");
  const { encounter } = await admitPatient(call, p.id);
  const stay = await newStay(p.id, encounter.id);
  await pay((await pendingInvoice(stay.body.order.number)).id);
  await db.owner.query("insert into hosp.beds (code, ward, label) values ('REG-1', 'Test', 'Lit')");
  const inBed = await call("nurse", "POST", `/api/stays/${stay.body.id}/admit`, {
    bedCode: "REG-1",
  });
  assert.equal(inBed.status, 200, inBed.raw);
  await db.owner.query(
    "update hosp.stays set admitted_at = now() - interval '3 days' where id = $1",
    [stay.body.id],
  );
  const keep = await newPatient(call, "Dossier conservé");
  const merged = await call("admin", "POST", "/api/patients/merge", {
    survivorId: keep.id,
    mergedId: p.id,
    reason: "même personne",
  });
  assert.equal(merged.status, 200, merged.raw);
  const extra = await call(
    "doctor",
    "POST",
    `/api/stays/${stay.body.id}/orders`,
    { items: [{ actCode: "LAB-GLY", quantity: 1 }] },
    DR,
  );
  assert.equal(extra.status, 201, extra.raw);
  await t.dispatcher.drain();
  await pay((await pendingInvoice(extra.body.number)).id);

  await db.owner.query("update catalog.payers set active = false where code = 'DIRECT'");
  try {
    const out = await call("doctor", "POST", `/api/stays/${stay.body.id}/discharge`, undefined, DR);
    assert.equal(out.status, 200, out.raw);
    assert.equal(out.body.nights, 3);
  } finally {
    await db.owner.query("update catalog.payers set active = true where code = 'DIRECT'");
  }
});

/* ------------------------------------------------------------------ identité */

test("un nouveau-né enregistré après minuit à Djibouti n'est pas « né dans le futur »", async () => {
  // 1 h 30 du matin le 10 à Djibouti : il est encore 22 h 30 le 9 en temps universel.
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-01-09T22:30:00Z") });
  try {
    const baby = { givenName: "Bébé", familyName: "Test", sex: "female" };
    assert.equal(CreatePatientSchema.safeParse({ ...baby, birthDate: "2026-01-10" }).success, true);
    assert.equal(
      CreatePatientSchema.safeParse({ ...baby, birthDate: "2026-01-11" }).success,
      false,
    );
    // Âge estimé « 0 » en janvier : la date estimée (milieu d'année) serait dans le futur.
    const { patient } = await createPatient(db.app, ctx, {
      givenName: "Nourrisson",
      familyName: "Estimé",
      sex: "male",
      estimatedAge: 0,
      confirmNotDuplicate: true,
    });
    assert.equal(patient.birthDate, "2026-01-10");
  } finally {
    mock.timers.reset();
  }
});

/* ------------------------------------------------------------------ rendez-vous et file */

const DOCTOR = "dr-creneaux";
const nextMonday = (() => {
  const d = new Date(`${localDate(new Date())}T00:00:00Z`);
  do d.setUTCDate(d.getUTCDate() + 1);
  while (d.getUTCDay() !== 1);
  return d.toISOString().slice(0, 10);
})();
const at = (time: string) => localToUtc(nextMonday, time).toISOString();
const setSlots = async (slotMinutes: number) => {
  await call("admin", "PUT", `/api/schedule/practitioners/${DOCTOR}`, {
    displayName: "Dr Créneaux",
    departmentCode: "CONS",
  });
  const res = await call("admin", "PUT", `/api/schedule/practitioners/${DOCTOR}/availability`, {
    rules: [{ weekday: 1, start: "08:00", end: "10:00", slotMinutes }],
  });
  assert.equal(res.status, 200, res.raw);
};

test("après un changement de durée des créneaux, un rendez-vous déjà pris occupe tout son temps", async () => {
  await setSlots(30);
  const book = async (time: string) =>
    call("reception", "POST", "/api/appointments", {
      patientId: (await newPatient(call, "Créneau")).id,
      practitionerId: DOCTOR,
      startsAt: at(time),
    });
  assert.equal((await book("09:00")).status, 201);
  await setSlots(15);
  const slots = await slotsFor(db.app, DOCTOR, nextMonday);
  const taken = slots.filter((s) => s.status === "booked").map((s) => s.startsAt);
  assert.deepEqual(taken, [at("09:00"), at("09:15")]);
  const overlap = await book("09:15");
  assert.equal(overlap.status, 409);
  assert.equal(overlap.body.error.code, "slot_taken");
});

test("liste d'attente : une proposition devenue impossible est rendue, le patient n'y reste pas bloqué", async () => {
  await setSlots(30);
  const p = await newPatient(call, "Attente");
  const body = {
    patientId: p.id,
    departmentCode: "CONS",
    earliest: nextMonday,
    latest: nextMonday,
  };
  assert.equal(
    (await call("reception", "POST", "/api/waitlist", { ...body, latest: "2026-01-01" })).body.error
      .code,
    "bad_dates",
  );
  assert.equal(
    (await call("reception", "POST", "/api/waitlist", { ...body, departmentCode: "RIEN" })).status,
    404,
  );
  const entry = await call("reception", "POST", "/api/waitlist", body);
  assert.equal(entry.status, 201, entry.raw);
  await db.owner.query(
    `update appointments.waitlist set status = 'offered', offered_practitioner_id = $2, offered_slot = now() - interval '1 hour',
       offered_at = now() - interval '1 day' where id = $1`,
    [entry.body.id, DOCTOR],
  );
  const accept = await call("reception", "POST", `/api/waitlist/${entry.body.id}/accept`);
  assert.equal(accept.body.error.code, "slot_in_past");
  const row = await db.owner.query("select status from appointments.waitlist where id = $1", [
    entry.body.id,
  ]);
  assert.equal(row.rows[0].status, "waiting");
});

test("absence dont la fin précède le début : message clair", async () => {
  await setSlots(30);
  const res = await call("admin", "POST", `/api/schedule/practitioners/${DOCTOR}/absences`, {
    from: "2026-05-10",
    to: "2026-05-01",
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "bad_dates");
});

test("un rappel dû après l'heure du rendez-vous n'est pas envoyé", async () => {
  await setSlots(30);
  await call("reception", "POST", "/api/appointments", {
    patientId: (await newPatient(call, "Rappel tardif")).id,
    practitionerId: DOCTOR,
    startsAt: at("08:00"),
  });
  await t.dispatcher.drain();
  const sent: string[] = [];
  const provider = { send: async (m: { text: string }) => void sent.push(m.text) };
  const report = await sendDueReminders(db.app, provider, new Date(at("20:00")));
  assert.deepEqual(sent, []);
  assert.ok(report.skipped >= 1);
});

test("urgences : un patient arrivé avant minuit reste dans la file après minuit", async () => {
  const p = await newPatient(call, "Nuit");
  const arrival = localToUtc("2026-02-10", "23:50");
  const encounter = await db.owner.query<{ id: string }>(
    "insert into billing.encounters (patient_id, department_code, payer_code, opened_by) values ($1, 'URG', 'DIRECT', 'x') returning id",
    [p.id],
  );
  await withTransaction(db.app, (tx) =>
    enqueueArrival(
      tx,
      { patientId: p.id, departmentCode: "URG", encounterId: encounter.rows[0]?.id as string },
      arrival,
    ),
  );
  const seen = async (date: string, time: string) =>
    (await listQueue(db.app, "URG", localToUtc(date, time))).some((e) => e.patientId === p.id);
  assert.equal(await seen("2026-02-11", "00:20"), true);
  assert.equal(await seen("2026-02-11", "13:00"), false, "une entrée oubliée finit par sortir");
});

test("urgences : après minuit, un numéro encore porté par un patient de la veille n'est pas redonné", async () => {
  const arrive = async (name: string, at: Date): Promise<string> => {
    const p = await newPatient(call, name);
    const encounter = await db.owner.query<{ id: string }>(
      "insert into billing.encounters (patient_id, department_code, payer_code, opened_by) values ($1, 'URG', 'DIRECT', 'x') returning id",
      [p.id],
    );
    await withTransaction(db.app, (tx) =>
      enqueueArrival(
        tx,
        { patientId: p.id, departmentCode: "URG", encounterId: encounter.rows[0]?.id as string },
        at,
      ),
    );
    const mine = (await listQueue(db.app, "URG", at)).find((e) => e.patientId === p.id);
    return mine?.ticket as string;
  };
  assert.equal(await arrive("Veille un", localToUtc("2026-03-10", "23:40")), "URG-001");
  assert.equal(await arrive("Veille deux", localToUtc("2026-03-10", "23:50")), "URG-002");
  assert.equal(await arrive("Matin un", localToUtc("2026-03-11", "00:10")), "URG-003");
  // Quinze heures plus tard, les patients de la veille sont sortis de l'écran : la suite normale continue.
  assert.equal(await arrive("Matin deux", localToUtc("2026-03-11", "15:00")), "URG-004");
});

/* ------------------------------------------------------------------ catalogue */

test("import d'une liste CIM-10 complète (14 000 codes) en une fois", async () => {
  const rows = Array.from(
    { length: 14_000 },
    (_, i) =>
      `Z${String(i).padStart(5, "0")},Libellé français assez long pour le code ${i},وصف طويل بالعربية للرمز ${i}`,
  );
  const csv = `code,libelle_fr,libelle_ar\n${rows.join("\n")}\n`;
  assert.ok(Buffer.byteLength(csv) > 1024 * 1024, "au-delà de la limite ordinaire de 1 Mo");
  const first = await call("admin", "POST", "/api/catalog/diagnoses/import", csv);
  assert.equal(first.status, 200, first.raw.slice(0, 300));
  assert.deepEqual([first.body.created, first.body.unchanged], [14_000, 0]);
  const changed = csv.replace("Libellé français assez long pour le code 7,", "Nouveau libellé,");
  const second = await call("admin", "POST", "/api/catalog/diagnoses/import", changed);
  assert.deepEqual(
    [second.body.created, second.body.updated, second.body.unchanged],
    [0, 1, 13_999],
  );
});

test("tarif impossible à enregistrer : la ligne est rejetée, le reste du fichier est importé", async () => {
  const csv = `code,libelle_fr,libelle_ar,tarif_fdj,service,categorie,responsable,date_maj
BIG-1,Trop grand,كبير,99999999999,LAB,laboratoire,Test,2026-11-01
BIG-2,Normal,عادي,1000,LAB,laboratoire,Test,2026-11-01
`;
  const res = await call("admin", "POST", "/api/catalog/acts/import", csv);
  assert.equal(res.status, 200, res.raw);
  assert.deepEqual([res.body.created, res.body.rejected.length], [1, 1]);
});

/* ------------------------------------------------------------------ erreurs */

test("les erreurs prévisibles ont un statut et un message utiles, jamais « erreur 500 »", async () => {
  const expect = async (method: "GET" | "POST", url: string, status: number, code: string) => {
    const res = await call("admin", method, url);
    assert.equal(res.status, status, `${method} ${url} : ${res.raw}`);
    assert.equal(res.body.error.code, code);
    assert.ok(res.body.error.message.length > 10);
  };
  const impossible = await call("reception", "GET", "/api/patients?q=31%2F02%2F2026");
  assert.equal(impossible.status, 200, impossible.raw);
  await expect("GET", "/api/n-existe-pas", 404, "not_found");
  const stay = await call("doctor", "GET", "/api/stays/pas-un-identifiant");
  assert.deepEqual([stay.status, stay.body.error.code], [400, "invalid_value"]);
  const auth = await t.as("reception");
  const broken = await t.app.inject({
    method: "POST",
    url: "/api/patients",
    headers: { ...auth, "content-type": "application/json" },
    payload: "{ceci n'est pas du JSON",
  });
  assert.equal(broken.statusCode, 400);
  const huge = await t.app.inject({
    method: "POST",
    url: "/api/patients",
    headers: { ...auth, "content-type": "application/json" },
    payload: JSON.stringify({ note: "x".repeat(2 * 1024 * 1024) }),
  });
  assert.equal(huge.statusCode, 413);
  assert.match(huge.json().error.message, /trop volumineux/);
});

test("base surchargée, interblocage, doublon : 503 ou 409 ; une erreur inconnue reste une erreur 500", () => {
  const of = (code: string) => databaseFailure(Object.assign(new Error("x"), { code }))?.status;
  assert.deepEqual(
    ["23505", "40P01", "57014", "22008", "ECONNREFUSED"].map(of),
    [409, 503, 503, 400, 503],
  );
  assert.equal(databaseFailure(new Error("Query read timeout"))?.status, 503);
  assert.equal(databaseFailure(new TypeError("x is not a function")), null);
  assert.equal(of("42P01"), undefined, "table absente : défaut à corriger, pas à masquer");
});

test("requête trop longue : interrompue, et sa connexion n'est pas rendue au pool avec sa transaction", async () => {
  const pool = createPool(db.appUrl, 1, { queryMs: 200 });
  try {
    await assert.rejects(
      withTransaction(pool, (tx) => tx.query("select pg_sleep(2)")),
      (e) => databaseFailure(e)?.status === 503,
    );
    const next = await pool.query<{ ok: number }>("select 1 as ok");
    assert.equal(next.rows[0]?.ok, 1, "le pool sert de nouveau tout de suite");
  } finally {
    await pool.end();
  }
});

test("tâche périodique : jamais deux passages en même temps, l'arrêt attend la fin du passage", async () => {
  let running = 0;
  let most = 0;
  let finished = 0;
  const errors: unknown[] = [];
  const task = every(
    5,
    async () => {
      running += 1;
      most = Math.max(most, running);
      await sleep(40);
      running -= 1;
      finished += 1;
      if (finished === 1) throw new Error("un échec n'arrête pas la tâche");
    },
    (e) => errors.push(e),
  );
  await sleep(150);
  await task.stop();
  assert.equal(most, 1);
  assert.equal(running, 0);
  assert.equal(errors.length, 1);
  assert.ok(finished >= 2);
});

/* ------------------------------------------------------------------ défauts relevés à la relecture de la PR 1 */

test("validation sans réponse du serveur : résultat inconnu (503), jamais « réessayez », connexion jetée", async () => {
  const failing = (error: Error) => {
    const released: unknown[] = [];
    const client = {
      query: async (sql: string) => {
        if (sql === "commit") throw error;
        return { rows: [], rowCount: 0 };
      },
      release: (broken?: unknown) => void released.push(broken),
    };
    return { released, pool: { connect: async () => client } as unknown as typeof db.app };
  };
  for (const error of [
    new Error("Query read timeout"),
    new Error("Connection terminated unexpectedly"),
    Object.assign(new Error("terminating connection"), { code: "57P01" }),
  ]) {
    const { released, pool } = failing(error);
    await assert.rejects(
      withTransaction(pool, async () => "fait"),
      (e: { code?: string; status?: number; message: string }) =>
        e.code === "outcome_unknown" && e.status === 503 && !/réessayez/i.test(e.message),
    );
    assert.equal(released.length, 1);
    assert.ok(released[0], "la connexion n'est pas rendue au pool");
  }
  // Un refus clair (contrainte différée) reste un refus : rien n'a été enregistré.
  const refused = failing(Object.assign(new Error("doublon"), { code: "23505" }));
  await assert.rejects(
    withTransaction(refused.pool, async () => "fait"),
    (e: { code?: string }) => e.code === "23505",
  );
});

test("laboratoire et imagerie : une demande ancienne non traitée reste visible, un dépassement est signalé", async () => {
  await db.owner.query(
    `insert into lab.requests (number, ticket_id, ticket_code, order_id, patient_id, prescriber_id, status, created_at)
     select 'R-ATT' || g, gen_random_uuid(), 'T-ATT' || g, gen_random_uuid(), gen_random_uuid(), 'd', 'pending',
            now() - interval '30 days' + g * interval '1 minute' from generate_series(1, 400) g`,
  );
  await db.owner.query(
    `insert into lab.specimens (number, request_id, specimen_type, status, collected_by, collected_at)
     select 'S-ATT' || right(number, -5), id, 'Sérum', 'received', 'x', created_at from lab.requests where number like 'R-ATT%'`,
  );
  await db.owner.query(
    `insert into imaging.requests (number, ticket_id, ticket_code, order_id, patient_id, prescriber_id, act_code, label_fr, label_ar, status, created_at)
     select 'I-ATT' || g, gen_random_uuid(), 'T-IATT' || g, gen_random_uuid(), gen_random_uuid(), 'd', 'X', 'X', 'X', 'pending',
            now() - interval '30 days' + g * interval '1 minute' from generate_series(1, 400) g`,
  );
  const lab = (await call("lab", "GET", "/api/lab/requests")).body;
  assert.ok(lab.requests.some((r: { number: string }) => r.number === "R-ATT1"));
  assert.equal(lab.truncated, false);
  const specimens = (await call("lab", "GET", "/api/lab/specimens")).body;
  assert.ok(specimens.specimens.some((s: { number: string }) => s.number === "S-ATT1"));
  assert.equal(specimens.truncated, false);
  const imaging = (await call("imaging", "GET", "/api/imaging/requests")).body;
  assert.ok(imaging.requests.some((r: { number: string }) => r.number === "I-ATT1"));
  assert.equal(imaging.truncated, false);
  await db.owner.query(
    `insert into imaging.requests (number, ticket_id, ticket_code, order_id, patient_id, prescriber_id, act_code, label_fr, label_ar, status)
     select 'I-SUR' || g, gen_random_uuid(), 'T-ISUR' || g, gen_random_uuid(), gen_random_uuid(), 'd', 'X', 'X', 'X', 'pending'
       from generate_series(1, 1700) g`,
  );
  const over = (await call("imaging", "GET", "/api/imaging/requests")).body;
  assert.equal(over.truncated, true);
  assert.ok(over.requests.some((r: { number: string }) => r.number === "I-ATT1"));
});
