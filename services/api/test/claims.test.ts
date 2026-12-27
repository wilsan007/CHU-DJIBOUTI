import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Role } from "../src/auth/permissions.ts";
import { addDays, localDate } from "../src/common/time.ts";
import { receivables } from "../src/modules/billing/claims.ts";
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

/** P3-01 : créances des organismes payeurs. Organismes et montants fictifs. */
let db: TestDatabase;
let t: TestApp;
let call: Caller;
const today = localDate(new Date());
const NOBODY = "00000000-0000-4000-8000-000000000000";
const BATCHES = "/api/billing/claim-batches";
const CASH = "caisse-creances";

before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
  await importCatalogs(call);
  await openCash(call, CASH);
});
after(async () => {
  await t.close();
  await db.drop();
});

/** Chaque test a son organisme : les factures d'un test n'entrent pas dans le bordereau d'un autre. */
async function newPayer(code: string, share = "20%"): Promise<string> {
  const csv = `code,libelle_fr,libelle_ar,part_patient,responsable,date_maj\n${code},Organisme ${code},جهة ${code},${share},Responsable test,2026-11-01\n`;
  const res = await call("admin", "POST", "/api/catalog/payers/import", csv);
  assert.equal(res.status, 200, res.raw);
  return code;
}
/** Consultation à 2 000 FDJ : 400 pour le patient, 1 600 pour l'organisme quand la part du patient est de 20 %. */
async function paidInvoice(payer: string, name = "Assure") {
  const patient = await newPatient(call, name);
  const { invoice } = await admitPatient(call, patient.id, { payer });
  const method = invoice.patientAmount === 0 ? "exempt" : "cash";
  const res = await call(
    "cashier",
    "POST",
    `/api/billing/invoices/${invoice.id}/pay`,
    { method },
    CASH,
  );
  assert.equal(res.status, 200, res.raw);
  return { ...invoice, patient };
}
const credit = async (id: string) => {
  const res = await call("cashier", "POST", `/api/billing/invoices/${id}/credit-note`, {
    reason: "erreur de saisie",
  });
  assert.equal(res.status, 201, res.raw);
  return res.body.creditNote.number as string;
};
const period = { from: today, to: today };
const pending = (payerCode: string, role: Role = "cashier", from = today, to = today) =>
  call(role, "GET", `/api/billing/claims/pending?payerCode=${payerCode}&from=${from}&to=${to}`);
const create = (payerCode: string, over: object = {}) =>
  call("cashier", "POST", BATCHES, { payerCode, ...period, ...over });
const act = (id: string, what: string, body?: unknown, role: Role = "cashier") =>
  call(role, "POST", `${BATCHES}/${id}/${what}`, body ?? {});
const decide = (id: string, body: object) =>
  call("cashier", "POST", `/api/billing/claims/${id}/decision`, body);
const pay = (id: string, amount: number, reference: string, receivedOn = today) =>
  act(id, "payments", { amount, reference, receivedOn });
/** Bordereau envoyé de `n` factures à 1 600 FDJ. */
async function sentBatch(code: string, n: number) {
  await newPayer(code);
  const invoices = [];
  for (let i = 0; i < n; i += 1) invoices.push(await paidInvoice(code));
  const created = await create(code);
  assert.equal(created.status, 201, created.raw);
  const sent = await act(created.body.id, "send");
  assert.equal(sent.status, 200, sent.raw);
  return { invoices, batch: sent.body };
}
const code = (res: { body: { error: { code: string } } }) => res.body.error.code;

test("P3-01 : seules les factures payées avec une part d'organisme sont à réclamer", async () => {
  await newPayer("ORG-A");
  const paid = await paidInvoice("ORG-A");
  const cancelled = await paidInvoice("ORG-A");
  await credit(cancelled.id);
  // Pas encore payée par le patient.
  await admitPatient(call, (await newPatient(call)).id, { payer: "ORG-A" });
  await paidInvoice("DIRECT");

  const res = await pending("ORG-A");
  assert.equal(res.status, 200, res.raw);
  assert.deepEqual(
    [res.body.count, res.body.total, res.body.invoices.map((i: { number: string }) => i.number)],
    [1, 1600, [paid.number]],
  );
  assert.equal(res.body.invoices[0].patient.identifier, paid.patient.identifier);
  assert.equal((await pending("DIRECT")).body.count, 0, "aucune part d'organisme");
  const yesterday = addDays(today, -1);
  assert.equal((await pending("ORG-A", "cashier", yesterday, yesterday)).body.count, 0);
});

test("P3-01 : une facture gratuite est réclamée en entier au ministère", async () => {
  await newPayer("ORG-GRA", "0");
  const free = await paidInvoice("ORG-GRA");
  assert.equal(free.patientAmount, 0);
  assert.equal((await pending("ORG-GRA")).body.total, 2000);
});

test("P3-01 : deux créations simultanées ne réclament la facture qu'une fois ; total = somme des lignes", async () => {
  await newPayer("ORG-B");
  await paidInvoice("ORG-B");
  await paidInvoice("ORG-B");
  const both = await Promise.all([create("ORG-B"), create("ORG-B")]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  assert.equal(code(both.find((r) => r.status === 409) as never), "nothing_to_claim");
  const b = both.find((r) => r.status === 201)?.body;
  assert.match(b.number, /^B-\d{6}$/);
  assert.equal(b.status, "draft");
  assert.equal(
    b.total,
    b.claims.reduce((n: number, c: { amount: number }) => n + c.amount, 0),
  );
  assert.equal(b.total, 3200);
  assert.equal((await pending("ORG-B")).body.count, 0);
  // Payée après coup : elle entre dans un nouveau bordereau, au numéro suivant sans trou.
  await paidInvoice("ORG-B");
  const next = await create("ORG-B");
  assert.equal(Number(next.body.number.slice(2)), Number(b.number.slice(2)) + 1);
});

test("P3-01 : brouillon : ligne retirée, annulation, puis factures de nouveau réclamables", async () => {
  await newPayer("ORG-C");
  await paidInvoice("ORG-C");
  await paidInvoice("ORG-C");
  const b = (await create("ORG-C")).body;
  const less = await call("cashier", "DELETE", `/api/billing/claims/${b.claims[0].id}`);
  assert.equal(less.status, 200, less.raw);
  assert.deepEqual([less.body.lines, less.body.total], [1, 1600]);
  assert.equal((await pending("ORG-C")).body.count, 1);
  assert.equal((await act(b.id, "cancel", { reason: "non" })).status, 400);
  const gone = await act(b.id, "cancel", { reason: "mauvaise période" });
  assert.deepEqual([gone.body.status, gone.body.lines, gone.body.total], ["cancelled", 0, 0]);
  assert.equal((await pending("ORG-C")).body.count, 2);
  for (const what of ["export", "print"])
    assert.equal(
      code(await call("cashier", "GET", `${BATCHES}/${b.id}/${what}`)),
      "batch_cancelled",
    );

  const empty = (await create("ORG-C")).body;
  for (const c of empty.claims) await call("cashier", "DELETE", `/api/billing/claims/${c.id}`);
  assert.equal(code(await act(empty.id, "send")), "batch_empty");
});

test("P3-01 : un bordereau envoyé est figé, y compris en base", async () => {
  const { batch } = await sentBatch("ORG-D", 1);
  assert.deepEqual([batch.status, batch.sentOn, batch.due], ["sent", today, 1600]);
  const claim = batch.claims[0].id;
  assert.equal(
    code(await call("cashier", "DELETE", `/api/billing/claims/${claim}`)),
    "batch_not_draft",
  );
  assert.equal(code(await act(batch.id, "send")), "batch_not_draft");
  assert.equal(code(await act(batch.id, "cancel", { reason: "trop tard" })), "batch_not_draft");
  for (const sql of [
    "delete from billing.claims",
    "update billing.claims set amount = 1",
    "delete from billing.claim_batches",
    "update billing.claim_batches set total = 1 where status = 'sent'",
    "update billing.claim_batches set status = 'draft', sent_on = null where status = 'sent'",
  ])
    await assert.rejects(db.owner.query(sql), { code: "42501" }, sql);
});

test("P3-01 : décision ligne par ligne, corrigée et tracée", async () => {
  const { batch } = await sentBatch("ORG-E", 3);
  const [one, two, three] = batch.claims as { id: string }[] as [
    { id: string },
    { id: string },
    { id: string },
  ];
  for (const bad of [
    { status: "partial", reason: "plafond atteint" },
    { status: "partial", acceptedAmount: 500 },
    { status: "rejected" },
    { status: "accepted", acceptedAmount: 10 },
    { status: "partial", acceptedAmount: 0, reason: "plafond atteint" },
    { status: "pending" },
  ])
    assert.equal((await decide(one.id, bad)).status, 400, JSON.stringify(bad));
  const tooMuch = { status: "partial", acceptedAmount: 1600, reason: "plafond atteint" };
  assert.equal(code(await decide(one.id, tooMuch)), "accepted_too_large");

  await decide(one.id, { status: "rejected", reason: "carte expirée" });
  const partial = await decide(two.id, {
    status: "partial",
    acceptedAmount: 1000,
    reason: "plafond atteint",
  });
  assert.equal(partial.status, 200, partial.raw);
  // Refusée : 0. Partielle : 1 000. Sans décision : 1 600 encore attendus.
  assert.deepEqual(
    [partial.body.accepted, partial.body.due, partial.body.pending],
    [1000, 2600, 1],
  );
  const fixed = await decide(one.id, { status: "accepted" });
  assert.equal(fixed.body.claims.find((c: { id: string }) => c.id === one.id).reason, null);
  assert.equal(fixed.body.accepted, 2600);
  const rest = await act(batch.id, "accept-pending");
  assert.deepEqual([rest.body.accepted, rest.body.pending], [4200, 0]);
  assert.equal(
    rest.body.claims.find((c: { id: string }) => c.id === three.id).acceptedAmount,
    1600,
  );
  assert.equal(rest.body.claims.find((c: { id: string }) => c.id === two.id).acceptedAmount, 1000);
  assert.equal(code(await act(batch.id, "accept-pending")), "nothing_pending");
  const audit = await db.owner.query(
    "select detail from audit.log where action = 'claim.decide' and entity_id = $1 order by id",
    [batch.id],
  );
  assert.deepEqual(
    audit.rows.map((r) => [r.detail.previous, r.detail.status]),
    [
      ["pending", "rejected"],
      ["pending", "partial"],
      ["rejected", "accepted"],
    ],
  );
});

test("P3-01 : versements partiels, solde, doublon de référence, écriture inverse", async () => {
  const { batch } = await sentBatch("ORG-F", 2);
  const first = await pay(batch.id, 1000, "VIR-1");
  assert.equal(first.status, 201, first.raw);
  assert.deepEqual([first.body.status, first.body.received, first.body.due], ["sent", 1000, 2200]);
  assert.equal(code(await pay(batch.id, 10, "vir-1")), "reference_exists");
  assert.equal(code(await pay(batch.id, 2201, "VIR-2")), "payment_too_large");
  assert.equal(code(await pay(batch.id, 100, "VIR-2", addDays(today, -1))), "received_before_sent");
  assert.equal((await pay(batch.id, 0, "VIR-2")).status, 400);
  assert.equal((await pay(batch.id, 1.5, "VIR-2")).status, 400);
  assert.equal((await pay(batch.id, 100, "VIR-2", addDays(today, 1))).status, 400);

  // Tout est versé, mais sans décision le bordereau n'est pas réglé.
  const all = await pay(batch.id, 2200, "VIR-2");
  assert.deepEqual([all.body.status, all.body.due], ["sent", 0]);
  assert.equal((await act(batch.id, "accept-pending")).body.status, "settled");

  // Versement mal saisi : l'inverse rouvre le bordereau, la référence peut être ressaisie.
  const wrong = all.body.payments[1].id;
  const reverse = (id: string, reason = "montant mal saisi") =>
    call("cashier", "POST", `/api/billing/payer-payments/${id}/reverse`, { reason });
  const twice = await Promise.all([reverse(wrong), reverse(wrong)]);
  assert.deepEqual(twice.map((r) => r.status).sort(), [200, 409]);
  const back = twice.find((r) => r.status === 200)?.body;
  assert.deepEqual([back.status, back.received, back.due], ["sent", 1000, 2200]);
  assert.equal(code(await reverse(back.payments[2].id)), "already_reversed");
  assert.equal((await reverse(NOBODY)).status, 404);
  assert.equal((await pay(batch.id, 2200, "VIR-2")).body.status, "settled");
  await assert.rejects(db.owner.query("delete from billing.payer_payments"), /ajout seul/);
});

test("P3-01 : deux versements simultanés ne dépassent pas le montant réclamé", async () => {
  const { batch } = await sentBatch("ORG-G", 1);
  const both = await Promise.all([pay(batch.id, 1000, "A-1"), pay(batch.id, 1000, "A-2")]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
});

test("P3-01 : tout refusé, le bordereau est réglé sans versement ; une décision revue le rouvre", async () => {
  const { batch } = await sentBatch("ORG-H", 1);
  const no = { status: "rejected", reason: "assuré radié" };
  assert.equal((await decide(batch.claims[0].id, no)).body.status, "settled");
  const yes = await decide(batch.claims[0].id, { status: "accepted" });
  assert.deepEqual([yes.body.status, yes.body.due], ["sent", 1600]);
});

test("P3-01 : avoir : la ligne quitte un brouillon, reste à régulariser sur un bordereau envoyé", async () => {
  await newPayer("ORG-I");
  const kept = await paidInvoice("ORG-I");
  const dropped = await paidInvoice("ORG-I");
  const draft = (await create("ORG-I")).body;
  await credit(dropped.id);
  const after = (await call("cashier", "GET", `${BATCHES}/${draft.id}`)).body;
  assert.deepEqual([after.lines, after.total], [1, 1600]);

  await act(draft.id, "send");
  await pay(draft.id, 1600, "VIR-9");
  const note = await credit(kept.id);
  const sent = (await call("cashier", "GET", `${BATCHES}/${draft.id}`)).body;
  assert.deepEqual(
    [sent.total, sent.credited, sent.due, sent.overpaid, sent.claims[0].creditNote],
    [1600, 1, 0, 1600, note],
  );
  assert.equal(code(await decide(sent.claims[0].id, { status: "accepted" })), "claim_credited");
  // La somme reçue pour rien est rendue à l'organisme, pas davantage.
  assert.equal(code(await pay(draft.id, -1601, "REMB-1")), "refund_too_large");
  const refunded = await pay(draft.id, -1600, "REMB-1");
  assert.deepEqual([refunded.body.received, refunded.body.overpaid], [0, 0]);
  // Annuler le versement déjà rendu donnerait un total impossible.
  const first = refunded.body.payments[0].id;
  const undo = await call("cashier", "POST", `/api/billing/payer-payments/${first}/reverse`, {
    reason: "essai refusé",
  });
  assert.equal(code(undo), "reversal_order");
});

test("P3-01 : un avoir et une création simultanés ne réclament jamais une facture annulée", async () => {
  await newPayer("ORG-J");
  const invoice = await paidInvoice("ORG-J");
  await paidInvoice("ORG-J");
  const [made] = await Promise.all([create("ORG-J"), credit(invoice.id)]);
  const b = (await call("cashier", "GET", `${BATCHES}/${made.body.id}`)).body;
  assert.deepEqual([b.lines, b.total], [1, 1600]);
});

test("P3-01 : la direction voit montants et numéros, jamais un patient", async () => {
  await newPayer("ORG-K");
  const invoice = await paidInvoice("ORG-K", "Nomsecret");
  const secret = new RegExp(`Nomsecret|${invoice.patient.identifier}(?!\\d)|${invoice.patient.id}`);
  const seen = await pending("ORG-K", "direction");
  assert.ok(seen.raw.includes(invoice.number));
  assert.doesNotMatch(seen.raw, /Nomsecret|"patient"/);
  const made = await call("direction", "POST", BATCHES, { payerCode: "ORG-K", ...period });
  assert.equal(made.status, 201, made.raw);
  const url = `${BATCHES}/${made.body.id}`;
  for (const path of ["", "/export", "/print"]) {
    const res = await call("direction", "GET", `${url}${path}`);
    assert.equal(res.status, 200);
    assert.doesNotMatch(res.raw, /Nomsecret/, path);
    if (path !== "/print")
      assert.doesNotMatch(res.raw.replaceAll(invoice.number, ""), secret, path);
    assert.match((await call("cashier", "GET", `${url}${path}`)).raw, /Nomsecret/, path);
  }
  const csv = (await call("cashier", "GET", `${url}/export`)).raw.trim().split("\n");
  assert.equal(csv.length, 2);
  assert.ok(csv[1]?.includes(`${invoice.number},${today}`));
  assert.ok(csv[1]?.includes(",2000,400,1600,en attente,"));
  const print = (await call("cashier", "GET", `${url}/print`)).body.html;
  assert.match(print, /BROUILLON/);
  assert.match(print, /1 600 FDJ/);
  const audit = await db.owner.query(
    "select 1 from audit.log where action = 'claim.batch-export' and entity_id = $1",
    [made.body.id],
  );
  assert.equal(audit.rowCount, 6, "chaque sortie est tracée");
});

test("P3-01 : situation par organisme et ancienneté au jour local", async () => {
  const { batch } = await sentBatch("ORG-L", 2);
  await paidInvoice("ORG-L");
  await pay(batch.id, 1000, "VIR-L");
  const at = async (days: number) =>
    (await receivables(db.app, addDays(today, days))).payers.find((p) => p.payerCode === "ORG-L");
  const now = await at(0);
  assert.deepEqual(now?.unclaimed, { count: 1, amount: 1600, oldest: today });
  assert.deepEqual([now?.claimed, now?.received, now?.due], [3200, 1000, 2200]);
  for (const [days, age] of [
    [30, "d30"],
    [31, "d60"],
    [60, "d60"],
    [61, "d90"],
    [90, "d90"],
    [91, "older"],
  ] as const) {
    const ages = (await at(days))?.ages;
    assert.deepEqual(
      ages,
      { d30: 0, d60: 0, d90: 0, older: 0, [age]: 2200 },
      `${days} jours : ${age}`,
    );
  }
  const res = await call("direction", "GET", "/api/billing/receivables");
  assert.equal(res.body.today, today);
  const csv = await call("direction", "GET", "/api/billing/receivables?format=csv");
  assert.match(csv.raw, /ORG-L,Organisme ORG-L,1600,3200,0,1000,2200,2200,0,0,0,0/);
});

test("P3-01 : date d'envoi, liste filtrée, refus par rôle, saisies invalides", async () => {
  const { batch } = await sentBatch("ORG-M", 1);
  await paidInvoice("ORG-M");
  const draft = (await create("ORG-M")).body;
  assert.equal(
    code(await act(draft.id, "send", { sentOn: addDays(today, -1) })),
    "sent_before_period",
  );
  assert.equal((await act(draft.id, "send", { sentOn: addDays(today, 1) })).status, 400);
  assert.equal(code(await pay(draft.id, 10, "X")), "batch_not_sent");
  assert.equal(code(await act(draft.id, "accept-pending")), "batch_not_sent");
  assert.equal(code(await decide(draft.claims[0].id, { status: "accepted" })), "batch_not_sent");

  const list = async (query: string) =>
    (await call("cashier", "GET", `${BATCHES}?payerCode=ORG-M&${query}`)).body.batches.map(
      (b: { number: string }) => b.number,
    );
  assert.deepEqual(await list("status=open"), [draft.number, batch.number]);
  assert.deepEqual(await list("status=sent"), [batch.number]);
  assert.deepEqual(await list("status=settled"), []);

  assert.equal((await create("INCONNU")).status, 404);
  assert.equal((await create("ORG-M", { from: addDays(today, 1) })).status, 400);
  assert.equal((await create("ORG-M", { to: addDays(today, 1) })).status, 400);
  assert.equal((await call("cashier", "GET", `${BATCHES}/${NOBODY}`)).status, 404);
  assert.equal((await call("cashier", "GET", `${BATCHES}/abc`)).status, 400);
  assert.equal((await decide(NOBODY, { status: "accepted" })).status, 404);
  assert.equal((await call("cashier", "DELETE", `/api/billing/claims/${NOBODY}`)).status, 404);

  const routes: ["GET" | "POST" | "DELETE", string][] = [
    ["GET", "/api/billing/receivables"],
    ["GET", `/api/billing/claims/pending?payerCode=ORG-M&from=${today}&to=${today}`],
    ["GET", BATCHES],
    ["POST", BATCHES],
    ["GET", `${BATCHES}/${draft.id}`],
    ["GET", `${BATCHES}/${draft.id}/export`],
    ["GET", `${BATCHES}/${draft.id}/print`],
    ["POST", `${BATCHES}/${draft.id}/send`],
    ["POST", `${BATCHES}/${draft.id}/cancel`],
    ["POST", `${BATCHES}/${draft.id}/accept-pending`],
    ["POST", `${BATCHES}/${draft.id}/payments`],
    ["POST", `/api/billing/claims/${draft.claims[0].id}/decision`],
    ["DELETE", `/api/billing/claims/${draft.claims[0].id}`],
    ["POST", `/api/billing/payer-payments/${NOBODY}/reverse`],
  ];
  for (const role of ["reception", "admin", "doctor"] as const)
    for (const [method, url] of routes)
      assert.equal((await call(role, method, url)).status, 403, `${role} ${method} ${url}`);
});
