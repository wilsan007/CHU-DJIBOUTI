import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { localDate } from "../src/common/time.ts";
import { revenueReport } from "../src/modules/billing/service.ts";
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

// Ces tests portent sur autre chose que le paiement : la règle « consultation payée d'abord » a son propre test (consultation-payment.test.ts).
process.env.CONSULTATION_PAYMENT_REQUIRED = "false";

let db: TestDatabase;
let t: TestApp;
let call: Caller;
const CASHIER = "caissier-tb";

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

const count = async (sql: string): Promise<number> => Number((await db.owner.query(sql)).rows[0].n);
const DAY = (c: string) =>
  `((${c} at time zone 'UTC') + interval '3 hours')::date = ((now() at time zone 'UTC') + interval '3 hours')::date`;

test("F13-1 : les chiffres du tableau de bord sont identiques aux sources, et la direction ne voit que des agrégats", async () => {
  // Activité réelle : admissions, consultation clôturée, demande payée, délivrance, attente.
  const c1 = await startConsultation(call, "dr-tb", "Dash1");
  await call(
    "doctor",
    "POST",
    `/api/consultations/${c1.consultation.id}/diagnoses`,
    { code: "E11", primary: true },
    "dr-tb",
  );
  assert.equal(
    (
      await call(
        "doctor",
        "POST",
        `/api/consultations/${c1.consultation.id}/close`,
        undefined,
        "dr-tb",
      )
    ).status,
    200,
  );
  const c2 = await startConsultation(call, "dr-tb", "Dash2");
  const order = await call(
    "doctor",
    "POST",
    "/api/service-orders",
    {
      patientId: c2.patient.id,
      encounterId: c2.encounterId,
      items: [{ actCode: "LAB-GLY", quantity: 1 }],
    },
    "dr-tb",
  );
  assert.equal(order.status, 201, order.raw);
  await t.dispatcher.drain();
  const inv = await call(
    "cashier",
    "GET",
    `/api/billing/invoices?status=pending&orderNumber=${order.body.number}`,
    undefined,
    CASHIER,
  );
  assert.equal(
    (
      await call(
        "cashier",
        "POST",
        `/api/billing/invoices/${inv.body.invoices[0].id}/pay`,
        { method: "cash", receivedAmount: 5000 },
        CASHIER,
      )
    ).status,
    200,
  );
  await t.dispatcher.drain();
  const p3 = await newPatient(call, "Dash3");
  await admitPatient(call, p3.id);

  // File d'attente : deux patients appelés après 7 et 11 minutes d'attente.
  await db.owner.query(
    `insert into appointments.queue_entries (patient_id, department_code, queue_date, number, ticket, priority, status, arrived_at, called_at)
     select $1, 'CONS', ((now() at time zone 'UTC') + interval '3 hours')::date, 900 + g, 'X' || g, 2, 'called',
            now() - interval '30 minutes', now() - interval '30 minutes' + (g * 4 + 3) * interval '1 minute' from generate_series(1, 2) g`,
    [p3.id],
  );

  const res = await call("direction", "GET", "/api/dashboard");
  assert.equal(res.status, 200, res.raw);
  const d = res.body;

  assert.equal(
    d.activity.admissions,
    await count(`select count(*) n from billing.encounters where ${DAY("opened_at")}`),
  );
  assert.equal(
    d.activity.consultationsClosed,
    await count(
      `select count(*) n from clinical.consultations where status = 'closed' and ${DAY("closed_at")}`,
    ),
  );
  assert.equal(d.activity.consultationsClosed, 1);
  assert.equal(
    d.activity.ordersPlaced,
    await count(`select count(*) n from orders.service_orders where ${DAY("placed_at")}`),
  );
  assert.equal(d.activity.ordersReleased, 1);
  assert.equal(
    d.activity.labRequestsCreated,
    await count(`select count(*) n from lab.requests where ${DAY("created_at")}`),
  );

  const paid = await count(
    `select coalesce(sum(amount), 0) n from billing.payments where ${DAY("paid_at")}`,
  );
  assert.equal(d.revenue.collected, paid);
  assert.equal(
    d.revenue.byMethod.cash.count,
    await count(
      `select count(*) n from billing.payments where method = 'cash' and ${DAY("paid_at")}`,
    ),
  );
  assert.equal(
    d.revenue.net,
    paid +
      (await count(
        `select coalesce(sum(patient_amount), 0) n from billing.invoices where kind = 'credit_note' and ${DAY("issued_at")}`,
      )),
  );
  assert.ok(d.revenue.collected >= 1500);

  assert.equal(
    d.waiting.byDepartment.find((x: { department: string }) => x.department === "CONS").called,
    2,
  );
  assert.equal(d.waiting.averageWaitMinutes, 9, "(7 + 11) / 2 minutes");
  assert.equal(
    d.waiting.waitingNow,
    await count(
      `select count(*) n from appointments.queue_entries where status = 'waiting' and queue_date = ((now() at time zone 'UTC') + interval '3 hours')::date`,
    ),
  );
  assert.equal(
    d.results.pendingRequests,
    await count("select count(*) n from lab.requests where status in ('pending','in_progress')"),
  );
  assert.equal(d.results.pendingRequests, 1);

  // Aucune donnée de patient dans la réponse.
  const text = JSON.stringify(d);
  assert.ok(!text.includes("Dash1") && !text.includes("Dash2"), "aucun nom de patient");
  assert.equal((await call("direction", "GET", "/api/patients?q=Dash")).status, 403);
  assert.equal(
    (await call("direction", "GET", `/api/consultations/${c1.consultation.id}`)).status,
    403,
  );
  assert.equal((await call("doctor", "GET", "/api/dashboard")).status, 403);
  assert.equal((await call("direction", "GET", "/api/dashboard?date=pas-une-date")).status, 400);
  assert.equal(
    (await db.owner.query("select 1 from audit.log where action = 'dashboard.read'")).rowCount,
    1,
  );
});

test("F13-1 : ruptures de stock et délais de résultats", async () => {
  const stock = await call("pharmacy", "POST", "/api/stock/receipts", {
    depot: "PC",
    lines: [
      {
        itemCode: "MET-500",
        lotNumber: "TB-1",
        expiresOn: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
        quantity: 10,
      },
    ],
  });
  assert.equal(stock.status, 201, stock.raw);
  await call("pharmacy", "PUT", "/api/stock/thresholds/MET-500", { minimum: 50 });
  const d = (await call("direction", "GET", "/api/dashboard")).body;
  assert.equal(d.stock.belowThreshold, 1);
  assert.equal(d.stock.expiringLots, 1);

  // Un jour sans activité : zéros et valeurs nulles, pas d'erreur.
  const old = (await call("direction", "GET", "/api/dashboard?date=2020-01-01")).body;
  assert.equal(old.activity.admissions, 0);
  assert.equal(old.revenue.collected, 0);
  assert.equal(old.waiting.averageWaitMinutes, null);
});

test("F13-1 : l'évolution sur plusieurs jours redonne, jour par jour, les chiffres du tableau de bord", async () => {
  // Admissions de part et d'autre de minuit à Djibouti (21 h UTC) : le jour local décide, pas le jour UTC.
  const p = await newPatient(call, "Tendance");
  await db.owner.query(
    `insert into billing.encounters (patient_id, department_code, payer_code, opened_at, opened_by) values
       ($1, 'CONS', 'DIRECT', '2026-03-09T20:59:59Z', 'x'), ($1, 'CONS', 'DIRECT', '2026-03-09T21:00:00Z', 'x'),
       ($1, 'CONS', 'DIRECT', '2026-03-10T20:59:59Z', 'x'), ($1, 'CONS', 'DIRECT', '2026-03-10T21:00:00Z', 'x')`,
    [p.id],
  );
  await db.owner.query(
    `insert into appointments.queue_entries (patient_id, department_code, queue_date, number, ticket, priority, status, arrived_at, called_at)
     values ($1, 'CONS', '2026-03-10', 1, 'T1', 2, 'called', '2026-03-10T06:00:00Z', '2026-03-10T06:10:20Z')`,
    [p.id],
  );
  const march = await call("direction", "GET", "/api/dashboard/trends?date=2026-03-11&days=7");
  assert.equal(march.status, 200, march.raw);
  assert.deepEqual([march.body.from, march.body.to], ["2026-03-05", "2026-03-11"]);
  assert.deepEqual(
    march.body.days.map((d: { date: string; admissions: number }) => [d.date, d.admissions]),
    [
      ["2026-03-05", 0],
      ["2026-03-06", 0],
      ["2026-03-07", 0],
      ["2026-03-08", 0],
      ["2026-03-09", 1],
      ["2026-03-10", 2],
      ["2026-03-11", 1],
    ],
  );
  assert.equal(march.body.days[5].averageWaitMinutes, 10.3);

  // Un avoir du jour : le signe et le net sont ceux du tableau de bord.
  const paid = await db.owner.query<{ id: string }>(
    "select id from billing.invoices where kind = 'invoice' and status = 'paid' and patient_amount > 0 limit 1",
  );
  const credit = await call(
    "cashier",
    "POST",
    `/api/billing/invoices/${paid.rows[0]?.id}/credit-note`,
    { reason: "Erreur de saisie" },
    CASHIER,
  );
  assert.equal(credit.status, 201, credit.raw);

  const all = await call("direction", "GET", "/api/dashboard/trends");
  assert.equal(all.body.days.length, 14, "quatorze jours par défaut");
  for (const row of [...march.body.days, ...all.body.days]) {
    const d = (await call("direction", "GET", `/api/dashboard?date=${row.date}`)).body;
    assert.deepEqual(row, {
      date: d.date,
      admissions: d.activity.admissions,
      consultationsClosed: d.activity.consultationsClosed,
      collected: d.revenue.collected,
      creditNotes: d.revenue.creditNotes.amount,
      net: d.revenue.net,
      labCompleted: d.results.completedToday,
      averageWaitMinutes: d.waiting.averageWaitMinutes,
    });
  }
  const last = all.body.days.at(-1);
  assert.ok(
    last.collected > 0 && last.creditNotes < 0 && last.net === last.collected + last.creditNotes,
  );

  assert.equal((await call("doctor", "GET", "/api/dashboard/trends")).status, 403);
  for (const bad of ["days=6", "days=91", "days=abc", "date=2026-02-31", "date=hier"])
    assert.equal((await call("direction", "GET", `/api/dashboard/trends?${bad}`)).status, 400, bad);
  assert.equal((await call("direction", "GET", "/api/dashboard?date=2026-02-31")).status, 400);
});

test("recettes nettes : annuler une facture jamais payée ne les change pas, et le rapport de recettes donne le même net", async () => {
  const revenue = async () => (await call("direction", "GET", "/api/dashboard")).body.revenue;
  const before = await revenue();
  const p = await newPatient(call, "Avoir impayé");
  await admitPatient(call, p.id);
  const unpaid = await db.owner.query<{ id: string }>(
    "select id from billing.invoices where patient_id = $1 and kind = 'invoice' and status = 'pending' and patient_amount > 0",
    [p.id],
  );
  const credit = await call(
    "cashier",
    "POST",
    `/api/billing/invoices/${unpaid.rows[0]?.id}/credit-note`,
    { reason: "Patient reparti" },
    CASHIER,
  );
  assert.equal(credit.status, 201, credit.raw);
  assert.deepEqual(await revenue(), before);

  const report = await revenueReport(db.app, {
    from: localDate(new Date()),
    to: localDate(new Date()),
    groupBy: "day",
  });
  assert.ok(report.credited > 0, "l'avoir sur facture payée du test précédent est compté");
  assert.equal(before.net, report.total - report.credited);
});
