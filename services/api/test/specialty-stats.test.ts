import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { localDate } from "../src/common/time.ts";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import {
  ACTS_CSV,
  importCatalogs,
  importClinicalCatalogs,
  makeCaller,
  openCash,
  startConsultation,
  type Caller,
} from "./support/scenario.ts";

// Ces tests portent sur les statistiques : la règle « consultation payée d'abord » a son propre test.
process.env.CONSULTATION_PAYMENT_REQUIRED = "false";

let db: TestDatabase;
let t: TestApp;
let call: Caller;
const CASHIER = "caissier-stats";

before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
  await importCatalogs(call);
  await importClinicalCatalogs(call);
  const extra = await call(
    "admin",
    "POST",
    "/api/catalog/acts/import",
    `${ACTS_CSV}STAT-ACT,Acte de test des statistiques,إجراء اختبار الإحصائيات,1000,CONS,autre,Responsable test,2026-11-01\n`,
  );
  assert.deepEqual(extra.body.rejected, [], extra.raw);
  await openCash(call, CASHIER);
});
after(async () => {
  await t.close();
  await db.drop();
});

test("P9-08 : consultations, actes terminés et délai de paiement par service, sans nom de patient", async () => {
  const c = await startConsultation(call, "dr-stats", "Stats");
  const order = await call("doctor", "POST", "/api/service-orders", {
    patientId: c.patient.id,
    encounterId: c.encounterId,
    items: [{ actCode: "STAT-ACT", quantity: 1 }],
  });
  assert.equal(order.status, 201, order.raw);
  await t.dispatcher.drain();
  const invoiceRes = await call(
    "cashier",
    "GET",
    `/api/billing/invoices?status=pending&orderNumber=${order.body.number}`,
  );
  const invoice = invoiceRes.body.invoices[0];
  assert.ok(invoice, invoiceRes.raw);
  const paid = await call(
    "cashier",
    "POST",
    `/api/billing/invoices/${invoice.id}/pay`,
    { method: "cash" },
    CASHIER,
  );
  assert.ok(paid.status < 300, paid.raw);
  await t.dispatcher.drain();
  const tickets = await call("nurse", "GET", "/api/department-tickets?department=CONS");
  const ticket = tickets.body.tickets.find(
    (x: { orderNumber: string }) => x.orderNumber === order.body.number,
  );
  assert.equal(ticket.status, "sent", tickets.raw);
  assert.equal(
    (await call("nurse", "POST", `/api/department-tickets/${ticket.id}/start`)).status,
    200,
  );
  assert.equal(
    (await call("nurse", "POST", `/api/department-tickets/${ticket.id}/complete`)).status,
    200,
  );

  const today = localDate(new Date());
  const res = await call(
    "direction",
    "GET",
    `/api/dashboard/departments?from=${today}&to=${today}`,
  );
  assert.equal(res.status, 200, res.raw);
  assert.deepEqual([res.body.from, res.body.to], [today, today]);
  const cons = res.body.departments.find((d: { code: string }) => d.code === "CONS");
  assert.ok(cons, res.raw);
  assert.ok(cons.consultations >= 1, res.raw);
  assert.equal(cons.actsCompleted, 1, res.raw);
  assert.ok(
    typeof cons.avgPaymentToDoneMinutes === "number" && cons.avgPaymentToDoneMinutes >= 0,
    res.raw,
  );
  assert.equal(
    res.body.departments.find((d: { code: string }) => d.code === "URG").actsCompleted,
    0,
    "un service sans activité reste à zéro",
  );

  // Le délai est celui des tables sources (fin de l'acte moins le paiement).
  const delayMin = Number(
    (
      await db.owner.query(
        `select round(avg(extract(epoch from (t.completed_at - p.paid_at)) / 60.0)::numeric, 1) as m
           from orders.department_tickets t
           join billing.invoices i on i.order_id = t.order_id and i.kind = 'invoice'
           join billing.payments p on p.invoice_id = i.id
          where t.id = $1`,
        [ticket.id],
      )
    ).rows[0].m,
  );
  assert.equal(cons.avgPaymentToDoneMinutes, delayMin);

  const raw = JSON.stringify(res.body);
  assert.ok(!raw.includes("Stats"), "aucun nom de patient");
  assert.ok(!raw.includes(c.patient.identifier), "aucun identifiant de patient");

  // Période ancienne : tout est à zéro, sans délai.
  const old = await call(
    "direction",
    "GET",
    "/api/dashboard/departments?from=2020-01-01&to=2020-01-02",
  );
  assert.equal(old.status, 200, old.raw);
  for (const d of old.body.departments) {
    assert.deepEqual(
      [d.consultations, d.actsCompleted, d.avgPaymentToDoneMinutes],
      [0, 0, null],
      d.code,
    );
  }

  // Droits : la direction seule (et l'administrateur) lit ces agrégats.
  for (const role of ["doctor", "reception", "cashier", "nurse"] as const)
    assert.equal((await call(role, "GET", "/api/dashboard/departments")).status, 403, role);

  // Période inversée ou trop longue : refusée avec un message clair.
  const inverted = await call(
    "direction",
    "GET",
    "/api/dashboard/departments?from=2030-01-02&to=2030-01-01",
  );
  assert.equal(inverted.status, 400, inverted.raw);
  assert.equal(inverted.body.error.code, "invalid_period");
  const tooLong = await call(
    "direction",
    "GET",
    "/api/dashboard/departments?from=2024-01-01&to=2026-01-01",
  );
  assert.equal(tooLong.status, 400, tooLong.raw);
});
