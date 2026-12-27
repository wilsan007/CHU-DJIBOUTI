import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import {
  importCatalogs,
  importClinicalCatalogs,
  makeCaller,
  newPatient,
  type Caller,
} from "./support/scenario.ts";

// P1-10 : commandes, inventaire en deux temps, rappel de lot et dépôts.

const ITEMS_CSV = `code,libelle_fr,libelle_ar,famille,unite,responsable,date_maj
SYR-5,Seringue 5 ml,محقنة 5 مل,consommable,seringue,Magasinier test,2026-11-01
GANT,Gants,قفازات,consommable,paire,Magasinier test,2026-11-01
`;
const KEEPER = "magasinier-cmd";
let db: TestDatabase;
let t: TestApp;
let call: Caller;
const day = (days: number) =>
  new Date(Date.now() + 3 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10);
const keep = (method: "GET" | "POST" | "PUT", url: string, body?: unknown) =>
  call("storekeeper", method, url, body, KEEPER);
const receive = (itemCode: string, lotNumber: string, quantity: number, over: object = {}) =>
  keep("POST", "/api/stock/receipts", {
    depot: "MG",
    lines: [{ itemCode, lotNumber, expiresOn: day(300), quantity }],
    ...over,
  });
const lotOf = async (number: string): Promise<string> =>
  (await db.owner.query("select id from stock.lots where lot_number = $1", [number])).rows[0].id;
const left = async (number: string): Promise<number> =>
  Number(
    (
      await db.owner.query(
        "select coalesce(sum(s.quantity), 0) n from stock.stock_levels s join stock.lots l on l.id = s.lot_id where l.lot_number = $1",
        [number],
      )
    ).rows[0].n,
  );

before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
  await importCatalogs(call);
  await importClinicalCatalogs(call);
  assert.equal((await keep("POST", "/api/stock/items/import", ITEMS_CSV)).status, 200);
});
after(async () => {
  await t.close();
  await db.drop();
});

test("commande : seuil, réception partielle, bon imprimable, solde du reste avec motif", async () => {
  await keep("PUT", "/api/stock/thresholds/SYR-5", { minimum: 80 });
  const made = await keep("POST", "/api/stock/orders", {
    supplier: "Fournisseur <test>",
    note: "Livrer le matin",
    lines: [
      { itemCode: "SYR-5", quantity: 100 },
      { itemCode: "GANT", quantity: 20 },
    ],
  });
  assert.equal(made.status, 201, made.raw);
  const id = made.body.id as string;
  assert.equal(made.body.note, "Livrer le matin");
  assert.equal(made.body.lines[0].labelAr, "محقنة 5 مل");

  const below = async () =>
    (await keep("GET", "/api/stock/alerts")).body.belowThreshold.find(
      (b: { itemCode: string }) => b.itemCode === "SYR-5",
    );
  assert.equal((await below()).onOrder, 100, "la quantité déjà commandée évite un doublon");

  const part = await receive("SYR-5", "C-1", 60, { orderId: id });
  assert.equal(part.body.order.status, "partially_received", part.raw);
  assert.equal((await below()).onOrder, 40);
  assert.equal(
    (await keep("GET", "/api/stock/orders?status=open")).body.orders[0].lines[0].received,
    60,
  );

  const page = await keep("GET", `/api/stock/orders/${id}/print`);
  assert.match(page.body.html, /Fournisseur &lt;test&gt;/);
  assert.match(page.body.html, /طلبية شراء/);

  const cancel = (reason: string, role: "storekeeper" | "pharmacy" | "nurse" = "storekeeper") =>
    call(role, "POST", `/api/stock/orders/${id}/cancel`, { reason }, KEEPER);
  assert.equal((await cancel("non")).body.error.code, "validation_error");
  assert.equal((await cancel("Reste jamais livré", "nurse")).status, 403);
  assert.equal(
    (await cancel("Reste jamais livré", "pharmacy")).body.error.code,
    "wrong_item_family",
  );
  const closed = await cancel("Reste jamais livré");
  assert.equal(closed.body.status, "cancelled", closed.raw);
  assert.equal(closed.body.cancelled.reason, "Reste jamais livré");
  assert.equal(await left("C-1"), 60, "ce qui est reçu reste en stock");
  assert.equal((await below()).onOrder, 0);
  assert.equal((await cancel("Encore une fois")).body.error.code, "order_closed");
  assert.equal((await receive("SYR-5", "C-2", 1, { orderId: id })).body.error.code, "order_closed");
  assert.equal((await keep("GET", "/api/stock/orders?status=open")).body.orders.length, 0);
  assert.equal(
    (
      await keep("POST", "/api/stock/orders/00000000-0000-4000-8000-000000000000/cancel", {
        reason: "Commande inconnue",
      })
    ).status,
    404,
  );
  assert.equal((await call("nurse", "GET", `/api/stock/orders/${id}/print`)).status, 403);
  assert.equal(
    (await db.owner.query("select 1 from audit.log where action = 'stock.order.cancel'")).rowCount,
    1,
  );
});

test("inventaire : feuille sans quantité, lot qui bouge signalé, rien d'appliqué si le stock a changé", async () => {
  await receive("GANT", "I-1", 30);
  await receive("GANT", "I-2", 10);
  const [one, two] = [await lotOf("I-1"), await lotOf("I-2")];
  const sheet = await keep("GET", "/api/stock/inventory/sheet?depot=MG");
  assert.equal(sheet.status, 200, sheet.raw);
  assert.ok(sheet.body.lots.some((l: { lotId: string }) => l.lotId === one));
  assert.ok(!sheet.raw.includes("quantity"), "le comptage se fait à l'aveugle");
  assert.equal(
    (await call("pharmacy", "GET", "/api/stock/inventory/sheet?depot=MG")).body.lots.length,
    0,
    "chacun ne compte que sa famille d'articles",
  );
  const print = await keep("GET", "/api/stock/inventory/sheet/print?depot=MG");
  assert.match(print.body.html, /I-1/);
  assert.equal(
    (await keep("GET", "/api/stock/inventory/sheet?depot=NON")).body.error.code,
    "unknown_depot",
  );
  assert.equal((await call("nurse", "GET", "/api/stock/inventory/sheet?depot=MG")).status, 403);
  assert.equal(
    (await call("nurse", "GET", "/api/stock/inventory/sheet/print?depot=MG")).status,
    403,
  );

  // Une sortie pendant le comptage.
  await keep("POST", "/api/stock/consumptions", {
    depot: "MG",
    itemCode: "GANT",
    quantity: 2,
    reason: "Pansement",
  });
  const run = (body: object) =>
    keep("POST", "/api/stock/inventory", { depot: "MG", mark: sheet.body.mark, ...body });
  const seen = await run({
    counts: [
      { lotId: one, counted: 25 },
      { lotId: two, counted: 10 },
    ],
    apply: false,
  });
  assert.deepEqual(
    seen.body.gaps.map((g: { expected: number; gap: number; moved: boolean }) => [
      g.expected,
      g.gap,
      g.moved,
    ]),
    [
      [28, -3, true],
      [10, 0, false],
    ],
  );
  const again = await run({
    counts: [{ lotId: one, counted: 25, mark: seen.body.mark }],
    apply: false,
  });
  assert.equal(again.body.gaps[0].moved, false, "recompté après la sortie : plus de mention");
  const counts = [
    { lotId: one, counted: 25, expected: 28 },
    { lotId: two, counted: 10, expected: 10 },
  ];
  await keep("POST", "/api/stock/consumptions", {
    depot: "MG",
    itemCode: "GANT",
    quantity: 1,
    reason: "Pansement",
  });
  const stale = await run({ counts, apply: true, reason: "Comptage mensuel" });
  assert.equal(stale.body.error.code, "stock_moved", stale.raw);
  assert.equal(await left("I-1"), 27, "rien n'a été appliqué");
  assert.equal(
    (await run({ counts: [counts[0], counts[0]], apply: false })).body.error.code,
    "duplicate_lot",
  );

  const done = await run({
    counts: [{ ...counts[0], expected: 27 }, counts[1]],
    apply: true,
    reason: "Comptage mensuel",
  });
  assert.match(done.body.number, /^INV-\d{6}$/, done.raw);
  assert.equal(await left("I-1"), 25);
  const list = await keep("GET", "/api/stock/inventories");
  assert.equal(list.body.inventories[0].number, done.body.number);
  assert.equal(list.body.inventories[0].counted, 2);
  assert.deepEqual(list.body.inventories[0].gaps, [
    { itemCode: "GANT", lotNumber: "I-1", expected: 27, counted: 25, gap: -2 },
  ]);
  assert.equal((await call("nurse", "GET", "/api/stock/inventories")).status, 403);
  await assert.rejects(db.owner.query("delete from stock.inventories"), /ne se modifie/);
});

test("rappel de lot : recherche même épuisé, nombre ou noms selon le droit, retrait de ce qui reste", async () => {
  await receive("SYR-5", "RAPPEL%1", 12);
  await receive("SYR-5", "RAPPEL-AUTRE", 1);
  const lot = await lotOf("RAPPEL%1");
  const p = await newPatient(call, "Rappel");
  for (const patientId of [p.id, undefined])
    await keep("POST", "/api/stock/transfers", {
      from: "MG",
      to: "HOSP",
      lines: [{ lotId: lot, quantity: 3 }],
    }).then(() =>
      call("nurse", "POST", "/api/stock/consumptions", {
        depot: "HOSP",
        itemCode: "SYR-5",
        quantity: 2,
        reason: "Injection",
        ...(patientId ? { patientId } : {}),
      }),
    );
  const hits = await keep("GET", `/api/stock/lots?q=${encodeURIComponent("RAPPEL%")}`);
  assert.deepEqual(
    hits.body.lots.map((l: { lotNumber: string }) => l.lotNumber),
    ["RAPPEL%1"],
    "le signe % se cherche tel quel",
  );
  assert.equal((await keep("GET", "/api/stock/lots?q=x")).status, 400);
  assert.equal((await call("nurse", "GET", "/api/stock/lots?q=rappel")).status, 403);

  const mine = await keep("GET", `/api/stock/lots/${lot}/patients`);
  assert.equal(mine.body.patientCount, 1);
  assert.equal(mine.body.withoutPatient, 2, "les sorties sans patient sont signalées");
  assert.deepEqual(
    mine.body.remaining.map((r: { depot: string; quantity: number }) => [r.depot, r.quantity]),
    [
      ["HOSP", 2],
      ["MG", 6],
    ],
  );
  const hidden = await keep("GET", `/api/stock/lots/${lot}/patients/print`);
  assert.ok(!hidden.body.html.includes(p.identifier));
  const named = await call("pharmacy", "GET", `/api/stock/lots/${lot}/patients/print`);
  assert.ok(named.body.html.includes(p.identifier), named.raw);
  assert.equal((await call("nurse", "GET", `/api/stock/lots/${lot}/patients/print`)).status, 403);
  assert.equal(
    (
      await db.owner.query(
        "select 1 from audit.log where action = 'stock.lot-trace' and entity_id = $1",
        [lot],
      )
    ).rowCount,
    3,
    "chaque lecture est tracée",
  );

  const withdraw = (role: "storekeeper" | "pharmacy" | "nurse", reason = "Rappel du fabricant") =>
    call(role, "POST", `/api/stock/lots/${lot}/withdraw`, { reason }, KEEPER);
  assert.equal((await withdraw("nurse")).status, 403);
  assert.equal((await withdraw("pharmacy")).body.error.code, "wrong_item_family");
  assert.equal((await withdraw("storekeeper", "x")).status, 400);
  assert.equal((await withdraw("storekeeper")).body.withdrawn, 8);
  assert.equal(await left("RAPPEL%1"), 0);
  assert.equal((await withdraw("storekeeper")).body.error.code, "lot_empty");
  assert.equal(
    (
      await keep("POST", "/api/stock/lots/00000000-0000-4000-8000-000000000000/withdraw", {
        reason: "Lot inconnu",
      })
    ).status,
    404,
  );
});

test("dépôts : création, modification, fermeture refusée s'il reste du stock ou un service", async () => {
  const base = { name: "Réserve test", kind: "ward", servesDepartment: null, active: true };
  assert.equal((await keep("POST", "/api/stock/depots", { code: "TST", ...base })).status, 201);
  assert.equal(
    (await keep("POST", "/api/stock/depots", { code: "TST", ...base })).body.error.code,
    "depot_exists",
  );
  assert.equal(
    (
      await keep("POST", "/api/stock/depots", {
        code: "TS2",
        name: "Service inconnu",
        servesDepartment: "RIEN",
      })
    ).status,
    404,
  );
  const put = (code: string, over: object) =>
    keep("PUT", `/api/stock/depots/${code}`, { ...base, ...over });
  assert.equal((await put("TST", { name: "Réserve renommée" })).body.name, "Réserve renommée");
  assert.equal(
    (await put("TST", { servesDepartment: "LAB" })).body.error.code,
    "department_has_depot",
  );
  assert.equal(
    (await put("LAB", { servesDepartment: "LAB", active: false })).body.error.code,
    "depot_serves_department",
  );
  await receive("GANT", "D-1", 5, { depot: "TST" });
  assert.equal((await put("TST", { active: false })).body.error.code, "depot_not_empty");
  await keep("POST", `/api/stock/lots/${await lotOf("D-1")}/withdraw`, { reason: "Lot abîmé" });
  assert.equal((await put("TST", { active: false })).body.active, false);
  assert.equal(
    (await receive("GANT", "D-2", 5, { depot: "TST" })).body.error.code,
    "unknown_depot",
  );
  assert.equal((await put("ABSENT", {})).status, 404);
  assert.equal((await call("nurse", "PUT", "/api/stock/depots/TST", base)).status, 403);
});
