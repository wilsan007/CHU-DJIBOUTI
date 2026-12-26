import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { localDate } from "../src/common/time.ts";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import {
  admitPatient,
  importCatalogs,
  makeCaller,
  newPatient,
  openCash,
  type Caller,
} from "./support/scenario.ts";

/** P1-09 : reçu et duplicata, devis, bon de prestations, fiche de caisse, recherche et rapports. */
let db: TestDatabase;
let t: TestApp;
let call: Caller;
before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
  await importCatalogs(call);
});
after(async () => {
  await t.close();
  await db.drop();
});

const NOBODY = "00000000-0000-4000-8000-000000000000";
const today = localDate(new Date());
const pay = async (id: string, sub: string, method = "cash") => {
  const res = await call("cashier", "POST", `/api/billing/invoices/${id}/pay`, { method }, sub);
  assert.equal(res.status, 200, res.raw);
  return res.body.payment as { receiptNumber: string; amount: number };
};
const print = (id: string, sub: string) =>
  call("cashier", "POST", `/api/billing/invoices/${id}/receipt/print`, undefined, sub);

test("P1-09 : la première impression est l'original, les suivantes sont des duplicatas numérotés", async () => {
  const sub = "caisse-recu";
  await openCash(call, sub);
  const patient = await newPatient(call, "<b>Recu</b>");
  const { invoice } = await admitPatient(call, patient.id, { payer: "ASSUR" });
  const early = await print(invoice.id, sub);
  assert.equal(early.status, 409);
  assert.equal(early.body.error.code, "not_paid");
  const { receiptNumber } = await pay(invoice.id, sub);

  const first = await print(invoice.id, sub);
  assert.equal(first.status, 200, first.raw);
  assert.equal(first.body.copy, 0);
  assert.ok(first.body.html.includes(receiptNumber));
  assert.doesNotMatch(first.body.html, /DUPLICATA/);
  assert.doesNotMatch(first.body.html, /<b>Recu/, "le nom saisi est neutralisé");
  assert.match(first.body.html, /مستشفى جيبوتي/);

  const second = await print(invoice.id, "autre-caisse");
  assert.equal(second.body.copy, 1);
  assert.match(second.body.html, /DUPLICATA n° 1/);
  // Deux impressions au même instant : deux rangs différents.
  const both = await Promise.all([print(invoice.id, sub), print(invoice.id, sub)]);
  assert.deepEqual(both.map((r) => r.body.copy).sort(), [2, 3]);

  const audit = await db.owner.query(
    "select detail from audit.log where action = 'receipt.print' and entity_id = $1 order by id",
    [invoice.id],
  );
  assert.deepEqual(
    audit.rows.map((a) => a.detail.copy),
    [0, 1, 2, 3],
  );
  await assert.rejects(
    db.owner.query("delete from billing.receipt_prints"),
    /ajout seul/,
    "un duplicata ne redevient pas un original",
  );
});

test("P1-09 : le reçu d'une facture annulée porte le numéro de l'avoir", async () => {
  const sub = "caisse-avoir";
  await openCash(call, sub);
  const { invoice } = await admitPatient(call, (await newPatient(call)).id);
  await pay(invoice.id, sub);
  const credit = await call(
    "cashier",
    "POST",
    `/api/billing/invoices/${invoice.id}/credit-note`,
    { reason: "erreur de saisie" },
    sub,
  );
  const { html } = (await print(invoice.id, sub)).body;
  assert.ok(
    html.includes(`ANNULÉ par l'avoir ${credit.body.creditNote.number}`.replace("'", "&#39;")),
  );
});

test("P1-09 : seule la caisse imprime un reçu ; facture absente ou identifiant invalide", async () => {
  const { invoice } = await admitPatient(call, (await newPatient(call)).id);
  for (const role of ["reception", "direction", "admin", "doctor"] as const)
    assert.equal(
      (await call(role, "POST", `/api/billing/invoices/${invoice.id}/receipt/print`)).status,
      403,
      role,
    );
  assert.equal((await print(NOBODY, "x")).status, 404);
  assert.equal((await print("abc", "x")).status, 400);
});

test("P1-09 : devis imprimable, sans rien enregistrer dans la facturation", async () => {
  const patient = await newPatient(call, "Devis");
  const before = await db.owner.query("select count(*)::int as n from billing.invoices");
  const body = {
    payerCode: "ASSUR",
    items: [
      { actCode: "LAB-GLY", quantity: 2 },
      { actCode: "IMG-RX", quantity: 1 },
    ],
  };
  const res = await call("reception", "POST", "/api/billing/quotes/print", {
    ...body,
    patientId: patient.id,
  });
  assert.equal(res.status, 200, res.raw);
  assert.match(res.body.html, /Ce devis n&#39;est pas une facture/);
  assert.match(res.body.html, /ليس فاتورة/);
  assert.ok(res.body.html.includes("9 000 FDJ"), "total");
  assert.ok(res.body.html.includes("1 800 FDJ"), "part du patient : 20 %");
  assert.ok(res.body.html.includes(patient.identifier));
  assert.equal((await call("cashier", "POST", "/api/billing/quotes/print", body)).status, 200);
  const after = await db.owner.query("select count(*)::int as n from billing.invoices");
  assert.equal(after.rows[0].n, before.rows[0].n);
  const audit = await db.owner.query(
    "select 1 from audit.log where action = 'quote.print' and patient_id = $1",
    [patient.id],
  );
  assert.equal(audit.rowCount, 1, "tracé seulement pour un patient nommé");

  const send = (over: object, role: "reception" | "direction" = "reception") =>
    call(role, "POST", "/api/billing/quotes/print", { ...body, ...over });
  assert.equal((await send({ payerCode: "INCONNU" })).status, 404);
  assert.equal((await send({ items: [{ actCode: "INCONNU", quantity: 1 }] })).status, 404);
  assert.equal((await send({ items: [] })).status, 400);
  assert.equal((await send({ patientId: NOBODY })).status, 404);
  assert.equal((await send({}, "direction")).status, 403);
});

test("P1-09 : bon de prestations imprimable après paiement seulement", async () => {
  const sub = "caisse-bon";
  await openCash(call, sub);
  const patient = await newPatient(call, "Bon");
  const admission = await admitPatient(call, patient.id);
  const order = await call("doctor", "POST", "/api/service-orders", {
    patientId: patient.id,
    encounterId: admission.encounter.id,
    items: [{ actCode: "LAB-GLY", quantity: 1 }],
  });
  assert.equal(order.status, 201, order.raw);
  const url = `/api/service-orders/${order.body.id}/voucher/print`;
  await t.dispatcher.drain();
  assert.equal((await call("cashier", "POST", url)).body.error.code, "payment_required");
  const list = await call(
    "cashier",
    "GET",
    `/api/billing/invoices?status=pending&orderNumber=${order.body.number}`,
  );
  await pay(list.body.invoices[0].id, sub);
  await t.dispatcher.drain();
  const res = await call("cashier", "POST", url);
  assert.equal(res.status, 200, res.raw);
  assert.match(res.body.html, /T-LAB-\d{6}/);
  assert.match(res.body.html, /Laboratoire/);
  assert.equal((await call("reception", "POST", url)).status, 403);
  assert.equal(
    (await call("cashier", "POST", `/api/service-orders/${NOBODY}/voucher/print`)).status,
    404,
  );
});

test("P1-09 : retrouver une facture par son numéro, son reçu, sa demande ou le patient", async () => {
  const sub = "caisse-recherche";
  await openCash(call, sub);
  const patient = await newPatient(call, "Zahraoui");
  const { invoice } = await admitPatient(call, patient.id);
  const { receiptNumber } = await pay(invoice.id, sub);
  await print(invoice.id, sub);
  const find = async (q: string) =>
    (await call("cashier", "GET", `/api/billing/invoices?newest=true&q=${encodeURIComponent(q)}`))
      .body.invoices as { id: string; receipt?: { number: string; prints: number } }[];
  const short = `r-${Number(receiptNumber.split("-")[1])}`;
  for (const q of [invoice.number, receiptNumber, short, "Zahraoui"]) {
    const hits = await find(q);
    assert.ok(
      hits.some((i) => i.id === invoice.id),
      q,
    );
  }
  const [hit] = await find(receiptNumber);
  assert.deepEqual(hit?.receipt, { number: receiptNumber, method: "cash", prints: 1 });
  assert.deepEqual(await find("Personneici"), []);
  assert.equal((await call("cashier", "GET", "/api/billing/invoices?q=a")).status, 400);
});

test("P1-09 : fiche de caisse après la clôture, avec les avoirs qui expliquent un écart", async () => {
  const sub = "caisse-fiche";
  const session = await openCash(call, sub);
  const bills = [];
  for (const method of ["cash", "cash", "mobile"]) {
    const { invoice } = await admitPatient(call, (await newPatient(call)).id);
    await pay(invoice.id, sub, method);
    bills.push(invoice);
  }
  await call(
    "cashier",
    "POST",
    `/api/billing/invoices/${bills[0]!.id}/credit-note`,
    { reason: "erreur de service" },
    sub,
  );
  const url = `/api/billing/cash-sessions/${session.id}/print`;
  const early = await call("cashier", "GET", url, undefined, sub);
  assert.equal(early.body.error.code, "cash_session_not_closed");
  const closed = await call(
    "cashier",
    "POST",
    `/api/billing/cash-sessions/${session.id}/close`,
    { countedCash: 2000 },
    sub,
  );
  assert.equal(closed.body.difference, -2000);
  const res = await call("cashier", "GET", url, undefined, sub);
  assert.equal(res.status, 200, res.raw);
  assert.match(res.body.html, /-2 000 FDJ/);
  assert.match(
    res.body.html,
    /factures payées : 1, pour 2 000 FDJ, dont 2 000 FDJ payés en espèces/,
  );
  assert.equal((await call("cashier", "GET", url, undefined, "autre")).status, 403);
  assert.equal((await call("direction", "GET", url)).status, 200);
  assert.equal((await call("reception", "GET", url)).status, 403);
  assert.equal(
    (await call("direction", "GET", `/api/billing/cash-sessions/${NOBODY}/print`)).status,
    404,
  );

  const list = (role: "cashier" | "direction" | "lab", who?: string) =>
    call(role, "GET", `/api/billing/cash-sessions?from=${today}&to=${today}`, undefined, who);
  const mine = (await list("cashier", sub)).body.sessions;
  assert.equal(mine.length, 1);
  assert.deepEqual(
    { receipts: mine[0].receipts, collected: mine[0].collected, difference: mine[0].difference },
    { receipts: 3, collected: 6000, difference: -2000 },
  );
  assert.ok((await list("direction")).body.sessions.length > 1);
  assert.equal((await list("lab")).status, 403);
  assert.equal(
    (await call("cashier", "GET", "/api/billing/cash-sessions?from=2026-02-02&to=2026-02-01"))
      .status,
    400,
  );
});

test("P1-09 : recettes par mode de paiement et noms des services dans les deux langues", async () => {
  const report = async (groupBy: string) =>
    (
      await call(
        "direction",
        "GET",
        `/api/billing/reports/revenue?from=${today}&to=${today}&groupBy=${groupBy}`,
      )
    ).body;
  const byMethod = await report("method");
  const byDay = await report("day");
  assert.equal(byMethod.total, byDay.total);
  assert.equal(
    byMethod.rows.reduce((s: number, r: { amount: number }) => s + r.amount, 0),
    byDay.total,
  );
  assert.equal(byMethod.rows.find((r: { key: string }) => r.key === "mobile").amount, 2000);
  const cons = (await report("department")).rows.find((r: { key: string }) => r.key === "CONS");
  assert.notEqual(cons.label, "CONS");
  assert.match(cons.labelAr, /[ء-ي]/);
  assert.equal(
    (await call("direction", "GET", "/api/billing/reports/revenue?from=2026-02-02&to=2026-02-01"))
      .status,
    400,
  );
});
