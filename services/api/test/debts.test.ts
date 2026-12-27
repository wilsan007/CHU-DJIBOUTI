import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Role } from "../src/auth/permissions.ts";
import { addDays, localDate } from "../src/common/time.ts";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import {
  ACTS_CSV,
  admitPatient,
  importCatalogs,
  makeCaller,
  newPatient,
  openCash,
  type Caller,
} from "./support/scenario.ts";

/** P3-02 : dettes des sorties impayées et des urgences non réglées. Personnes et montants fictifs. */
let db: TestDatabase;
let t: TestApp;
let call: Caller;
const CASH = "caisse-dettes";
const DR = "dr-dettes";
const NURSE = "inf-dettes";
const CHIEF = "directeur-dettes";
const DEBTS = "/api/billing/debts";
const REASON = "Famille sans ressources, engagement écrit";
const VITAL = "Hémorragie sévère, geste immédiat";
const today = localDate(new Date());
let beds = 0;

before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
  await importCatalogs(call);
  const acts = await call(
    "admin",
    "POST",
    "/api/catalog/acts/import",
    `${ACTS_CSV}HOSP-SOIN,Soins infirmiers du jour,رعاية تمريضية يومية,2000,HOSP,hospitalisation,Responsable test,2026-11-01\n`,
  );
  assert.equal(acts.status, 200, acts.raw);
  await openCash(call, CASH);
});
after(async () => {
  await t.close();
  await db.drop();
});
/** Chaque test part sans dette : ce qui reste dû est encaissé. */
beforeEach(async () => {
  for (const d of (await list()).body.debts) await pay(d.id);
});

const list = (query = "", role: Role = "cashier") => call(role, "GET", `${DEBTS}${query}`);
const summary = (role: Role = "direction") => call(role, "GET", `${DEBTS}/summary`);
const flag = (patientId: string, role: Role = "reception") =>
  call(role, "GET", `/api/billing/patients/${patientId}/debt`);
const held = () => call("direction", "GET", "/api/stays/held");
const code = (res: { body: { error: { code: string } } }) => res.body.error.code;

async function pay(invoiceId: string) {
  const res = await call(
    "cashier",
    "POST",
    `/api/billing/invoices/${invoiceId}/pay`,
    { method: "cash" },
    CASH,
  );
  assert.equal(res.status, 200, res.raw);
  await t.dispatcher.drain();
}
async function invoiceOf(orderNumber: string) {
  const res = await call("cashier", "GET", `/api/billing/invoices?orderNumber=${orderNumber}`);
  return res.body.invoices[0] as { id: string; number: string; amountDue: number };
}
async function ok(role: Role, url: string, body: object, sub: string) {
  const res = await call(role, "POST", url, body, sub);
  assert.ok(res.status < 300, res.raw);
  return res.body;
}
/** Séjour dont le médecin a ordonné la sortie. Trois soins à 2 000 FDJ : la facture de sortie est de 6 000 FDJ. */
async function leaving(name: string, options: { emergency?: boolean; care?: number } = {}) {
  const patient = await newPatient(call, name);
  const { encounter } = await admitPatient(call, patient.id);
  const stay = await ok(
    "doctor",
    "/api/stays",
    {
      patientId: patient.id,
      encounterId: encounter.id,
      items: [{ actCode: "HOSP-1J", quantity: 1 }],
      ...(options.emergency ? { emergency: { justification: VITAL } } : {}),
    },
    DR,
  );
  await t.dispatcher.drain();
  const first = await invoiceOf(stay.order.number);
  if (!options.emergency) await pay(first.id);
  beds += 1;
  const bedCode = `DET-${beds}`;
  await ok("admin", "/api/beds", { code: bedCode, ward: "Médecine", label: bedCode }, "admin-1");
  await ok("nurse", `/api/stays/${stay.id}/admit`, { bedCode }, NURSE);
  const care = options.care ?? 3;
  if (care)
    await ok(
      "nurse",
      `/api/stays/${stay.id}/charges`,
      { actCode: "HOSP-SOIN", quantity: care },
      NURSE,
    );
  await ok("doctor", `/api/stays/${stay.id}/discharge`, {}, DR);
  await t.dispatcher.drain();
  return { patient, stay: stay as { id: string; number: string }, first };
}
const letGo = (stayId: string) =>
  ok("direction", `/api/stays/${stayId}/exit`, { unpaidReason: REASON }, CHIEF);
/** Prestation faite en urgence vitale, sans hospitalisation. */
async function urgentOrder(name: string) {
  const patient = await newPatient(call, name);
  const { encounter } = await admitPatient(call, patient.id);
  const order = await ok(
    "doctor",
    "/api/service-orders",
    {
      patientId: patient.id,
      encounterId: encounter.id,
      items: [{ actCode: "HOSP-SOIN", quantity: 1 }],
      emergency: { justification: VITAL },
    },
    DR,
  );
  await t.dispatcher.drain();
  return { patient, order, invoice: await invoiceOf(order.number) };
}

test("P3-02 : une sortie impayée devient une dette, puis disparaît après paiement ; l'admission reste possible", async () => {
  const s = await leaving("Sortie");
  assert.equal((await list()).body.count, 0, "encore au lit : ce n'est pas une dette");
  assert.deepEqual((await flag(s.patient.id)).body, { pending: false });
  await letGo(s.stay.id);

  const res = await list();
  assert.equal(res.status, 200, res.raw);
  assert.deepEqual([res.body.count, res.body.total], [1, 6000]);
  const d = res.body.debts[0];
  assert.equal(d.patient.identifier, s.patient.identifier);
  assert.match(d.phone, /55/);
  assert.deepEqual(d.debt, {
    kind: "exit",
    since: today,
    days: 0,
    reason: REASON,
    stayNumber: s.stay.number,
  });

  // L'accueil sait qu'une facture attend, sans montant, et l'admission passe.
  assert.deepEqual((await flag(s.patient.id)).body, { pending: true });
  // Le patient revient un autre jour : son passage précédent est terminé.
  await db.owner.query(
    "update billing.encounters set opened_at = opened_at - interval '2 days' where patient_id = $1",
    [s.patient.id],
  );
  await admitPatient(call, s.patient.id);

  await pay(d.id);
  assert.equal((await list()).body.count, 0);
  assert.deepEqual((await flag(s.patient.id)).body, { pending: false });
});

test("P3-02 : une demande ordinaire impayée n'est pas une dette ; une urgence exécutée en est une, sans sa justification", async () => {
  const waiting = await newPatient(call, "Attente");
  await admitPatient(call, waiting.id);
  assert.equal((await list()).body.count, 0);

  const u = await urgentOrder("Urgent");
  const res = await list();
  assert.deepEqual([res.body.count, res.body.total], [1, 2000]);
  assert.equal(res.body.debts[0].number, u.invoice.number);
  assert.deepEqual(
    [res.body.debts[0].debt.kind, res.body.debts[0].debt.reason],
    ["emergency", null],
  );
  assert.ok(!res.raw.includes(VITAL), "la justification médicale ne sort pas du dossier");
});

test("P3-02 : séjour en urgence sorti sans payer : l'urgence et la facture de sortie portent le même motif", async () => {
  const s = await leaving("Double", { emergency: true });
  // L'urgence est déjà due pendant le séjour ; la facture de sortie ne l'est qu'après.
  assert.deepEqual(
    (await list()).body.debts.map((d: { debt: { kind: string } }) => d.debt.kind),
    ["emergency"],
  );
  await letGo(s.stay.id);
  const { body } = await list();
  assert.equal(body.count, 2);
  for (const d of body.debts)
    assert.deepEqual(
      [d.debt.kind, d.debt.reason, d.debt.stayNumber],
      ["exit", REASON, s.stay.number],
    );
  assert.equal(body.total, s.first.amountDue + 6000);
  assert.equal((await summary()).body.patients, 1, "deux factures, un seul patient");
});

test("P3-02 : la direction voit les sorties retenues sans nom, et peut les autoriser", async () => {
  const s = await leaving("Retenu");
  const res = await held();
  assert.equal(res.status, 200, res.raw);
  assert.equal(res.body.stays.length, 1);
  const h = res.body.stays[0];
  assert.deepEqual(
    [h.id, h.number, h.ward, h.amountDue],
    [s.stay.id, s.stay.number, "Médecine", 6000],
  );
  assert.deepEqual(
    h.invoices.map((i: { amountDue: number }) => i.amountDue),
    [6000],
  );
  assert.ok(!res.raw.includes("Retenu") && !res.raw.includes(s.patient.identifier));
  assert.ok(!res.raw.includes(s.patient.id));
  await letGo(s.stay.id);
  assert.deepEqual((await held()).body.stays, []);
});

test("P3-02 : une sortie sans rien à payer n'attend pas la direction", async () => {
  await leaving("Libre", { care: 0 });
  assert.deepEqual((await held()).body.stays, []);
});

test("P3-02 : urgence impayée d'un séjour : retenue aussi ; une fois payée, elle ne l'est plus", async () => {
  const s = await leaving("Vital", { emergency: true, care: 0 });
  const before = (await held()).body.stays;
  assert.deepEqual(
    [before.length, before[0].invoices[0].number, before[0].amountDue],
    [1, s.first.number, s.first.amountDue],
  );
  await pay(s.first.id);
  assert.deepEqual((await held()).body.stays, []);
});

test("P3-02 : résumé de la direction : nombres et ancienneté, sans nom ; somme égale à la liste", async () => {
  const old = await leaving("Ancien");
  await letGo(old.stay.id);
  const mid = await leaving("Moyen");
  await letGo(mid.stay.id);
  const u = await urgentOrder("Recent");
  const ago = (id: string, days: number) =>
    db.owner.query(
      "update hosp.stays set exited_at = exited_at - make_interval(days => $2) where id = $1",
      [id, days],
    );
  await ago(old.stay.id, 91);
  await ago(mid.stay.id, 31);

  const res = await summary();
  assert.equal(res.status, 200, res.raw);
  assert.deepEqual(res.body, {
    count: 3,
    total: 14000,
    patients: 3,
    exits: { count: 2, total: 12000 },
    emergencies: { count: 1, total: 2000 },
    ages: {
      d30: { count: 1, total: 2000 },
      d90: { count: 1, total: 6000 },
      older: { count: 1, total: 6000 },
    },
  });
  const all = (await list()).body;
  assert.equal(all.total, res.body.total);
  assert.deepEqual(
    all.debts.map((d: { debt: { days: number; since: string } }) => [d.debt.days, d.debt.since]),
    [
      [91, addDays(today, -91)],
      [31, addDays(today, -31)],
      [0, today],
    ],
    "la plus ancienne d'abord",
  );

  // Recherches et liste coupée : le total reste celui de la recherche.
  const cut = (await list("?limit=1")).body;
  assert.deepEqual([cut.debts.length, cut.count, cut.total], [1, 3, 14000]);
  assert.equal((await list("?kind=emergency")).body.count, 1);
  const numbers = async (q: string) =>
    (await list(`?q=${encodeURIComponent(q)}`)).body.debts.map((d: { number: string }) => d.number);
  assert.deepEqual(await numbers(u.invoice.number), [u.invoice.number]);
  assert.deepEqual(await numbers(u.order.number), [u.invoice.number]);
  assert.equal((await numbers(old.stay.number)).length, 1);
  assert.equal((await numbers("Moyen")).length, 1);
  assert.deepEqual(await numbers("Personne-Introuvable"), []);
});

test("P3-02 : une remise réduit la dette ; un avoir l'éteint", async () => {
  const s = await leaving("Remise");
  await letGo(s.stay.id);
  const inv = (await list()).body.debts[0];
  await ok(
    "cashier",
    `/api/billing/invoices/${inv.id}/discount`,
    { amount: 500, reason: "geste social" },
    CASH,
  );
  assert.equal((await list()).body.total, 5500);
  await ok(
    "cashier",
    `/api/billing/invoices/${inv.id}/credit-note`,
    { reason: "facture émise par erreur" },
    CASH,
  );
  assert.equal((await list()).body.count, 0);
});

test("P3-02 : après une fusion de dossiers, la dette suit le dossier conservé", async () => {
  const s = await leaving("Doublon");
  await letGo(s.stay.id);
  const kept = await newPatient(call, "Conserve");
  await ok(
    "admin",
    "/api/patients/merge",
    { survivorId: kept.id, mergedId: s.patient.id, reason: "même personne" },
    "admin-1",
  );
  assert.deepEqual((await flag(kept.id)).body, { pending: true });
  const d = (await list("?q=Conserve")).body.debts[0];
  assert.equal(d.patient.identifier, kept.identifier);
});

test("P3-02 : relevé et fichier : tracés, sans motif sur le relevé remis au patient", async () => {
  const s = await leaving("Releve");
  await letGo(s.stay.id);
  const print = (id: string, role: Role = "cashier") =>
    call(role, "GET", `/api/billing/patients/${id}/debts/print`);
  const page = await print(s.patient.id);
  assert.equal(page.status, 200, page.raw);
  assert.match(page.body.html, /Relevé des sommes dues/);
  assert.ok(page.body.html.includes(s.patient.identifier));
  assert.ok(!page.body.html.includes("ressources"), "motif interne absent");

  const csv = await list("?format=csv");
  const lines = csv.raw.trim().split(/\r?\n/);
  assert.equal(lines.length, 2);
  assert.match(lines[0] ?? "", /facture.identifiant.patient.telephone/);
  assert.match(lines[1] ?? "", /sortie impayée/);

  const log = await db.owner.query(
    "select action, detail from audit.log where action like 'debt.%' order by action",
  );
  assert.deepEqual(
    log.rows.map((r) => [r.action, r.detail.total]),
    [
      ["debt.export", 6000],
      ["debt.statement", 6000],
    ],
  );
  const none = await print((await newPatient(call, "SansDette")).id);
  assert.deepEqual([none.status, code(none)], [409, "no_debt"]);
});

test("P3-02 : droits et saisies refusées", async () => {
  const p = await newPatient(call, "Droits");
  for (const role of ["direction", "reception", "doctor", "nurse", "admin"] as const) {
    assert.equal((await list("", role)).status, 403, role);
    assert.equal(
      (await call(role, "GET", `/api/billing/patients/${p.id}/debts/print`)).status,
      403,
      role,
    );
  }
  for (const role of ["cashier", "reception", "doctor", "admin"] as const)
    assert.equal((await summary(role)).status, 403, role);
  for (const role of ["direction", "doctor", "nurse"] as const)
    assert.equal((await flag(p.id, role)).status, 403, role);
  for (const role of ["cashier", "nurse", "doctor"] as const)
    assert.equal((await call(role, "GET", "/api/stays/held")).status, 403, role);
  assert.equal((await list("?kind=autre")).status, 400);
  assert.equal((await list("?limit=0")).status, 400);
  assert.equal((await flag("pas-un-identifiant")).status, 400);
});
