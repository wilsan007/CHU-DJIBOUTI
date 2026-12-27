import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import { importCatalogs, makeCaller, type Caller } from "./support/scenario.ts";

// Biens durables ordinaires : inventaire, pannes et sorties.

let db: TestDatabase;
let t: TestApp;
let call: Caller;
const keep = (method: "GET" | "POST" | "PUT", url: string, body?: unknown) =>
  call("storekeeper", method, url, body, "magasinier-biens");
const item = (code: string) => `/api/assets/items/${code}`;
const add = async (code: string, over: object = {}) => {
  const res = await keep("POST", "/api/assets", {
    code,
    label: `Bien ${code}`,
    category: "it",
    ...over,
  });
  assert.equal(res.status, 201, res.raw);
  return res.body;
};
const report = (code: string, over: object = {}, role: "nurse" | "doctor" = "nurse") =>
  call(role, "POST", `${item(code)}/faults`, {
    description: "Ne s'allume plus",
    blocking: true,
    ...over,
  });
const close = (id: string, outcome: string, note = "Pièce changée") =>
  keep("POST", `/api/assets/faults/${id}/close`, { outcome, note });
let department = "";

before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
  await importCatalogs(call);
  department = (await keep("GET", "/api/assets/departments")).body.departments[0].code;
});
after(async () => {
  await t.close();
  await db.drop();
});

test("création, déplacement et recherche ; code automatique ; code pris", async () => {
  const auto = await keep("POST", "/api/assets", { label: "Écran", category: "it" });
  assert.equal(auto.status, 201, auto.raw);
  assert.equal(auto.body.code, "BIEN-000001");
  assert.equal(auto.body.departmentCode, null);

  await add("SRV-1", { brand: "Marque test", serialNumber: "SN-77", departmentCode: department });
  const again = await keep("POST", "/api/assets", {
    code: "srv-1",
    label: "Autre",
    category: "it",
  });
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, "asset_exists");

  const moved = await keep("PUT", item("SRV-1"), {
    label: "Serveur",
    category: "it",
    departmentCode: department,
    floor: 2,
    room: "204",
    serialNumber: "SN-77",
  });
  assert.equal(moved.status, 200, moved.raw);
  assert.deepEqual([moved.body.floor, moved.body.room, moved.body.brand], [2, "204", null]);

  const found = await call("nurse", "GET", "/api/assets?q=ecran");
  assert.deepEqual(
    found.body.assets.map((a: { code: string }) => a.code),
    ["BIEN-000001"],
  );
  const here = await call("nurse", "GET", `/api/assets?department=${department}`);
  assert.equal(here.body.assets.length, 1);
  const nowhere = await call("nurse", "GET", "/api/assets?department=-");
  assert.equal(nowhere.body.assets.length, 1);
});

test("saisies refusées", async () => {
  const bad = async (over: object, status: number, code: string) => {
    const res = await keep("POST", "/api/assets", { label: "X", category: "it", ...over });
    assert.equal(res.status, status, res.raw);
    assert.equal(res.body.error.code, code);
  };
  await bad({ serialNumber: "S1", quantity: 2 }, 400, "validation_error");
  await bad({ acquiredOn: "2999-01-01" }, 400, "validation_error");
  // Un appareil médical va dans le module biomédical : jamais deux inventaires pour un même appareil.
  await bad({ category: "device" }, 400, "validation_error");
  await bad({ code: "BIEN-000009" }, 400, "validation_error");
  const unknown = await keep("POST", "/api/assets", {
    label: "X",
    category: "it",
    departmentCode: "INCONNU",
  });
  assert.ok(unknown.status >= 400 && unknown.status < 500, unknown.raw);
  assert.equal((await keep("GET", item("RIEN"))).status, 404);
  assert.equal((await report("RIEN")).status, 404);
  assert.equal((await close("00000000-0000-4000-8000-000000000000", "repaired")).status, 404);
});

test("ambulance : refusée à l'ajout, à la modification et à l'import ; les autres véhicules restent", async () => {
  const vehicle = (label: string) => ({ label, category: "vehicle" });
  for (const label of ["Ambulance 2", "AMBULANCE", "سيارة إسعاف"]) {
    const res = await keep("POST", "/api/assets", vehicle(label));
    assert.equal(res.status, 409, res.raw);
    assert.equal(res.body.error.code, "asset_ambulance");
  }
  await add("VOIT-1", vehicle("Voiture de service"));
  const renamed = await keep("PUT", item("VOIT-1"), vehicle("Ambulance"));
  assert.equal(renamed.body.error.code, "asset_ambulance");
  // Le mot seul ne suffit pas : ce mobilier n'est pas une ambulance.
  await add("SUP-1", { label: "Armoire du garage des ambulances", category: "furniture" });

  const csv = [
    "code,nom,famille,service,etage,chambre,nombre,marque,numero_serie,achat,remarque",
    "AMB-9,Ambulance 9,vehicule,,,,1,,,,",
    "VOIT-9,Camionnette,véhicule,,,,1,,,,",
  ].join("\n");
  const res = await call("storekeeper", "POST", "/api/assets/import", csv, "magasinier-biens");
  assert.equal(res.status, 200, res.raw);
  assert.equal(res.body.imported, 1);
  assert.equal(res.body.rejected[0].code, "AMB-9");
  assert.match(res.body.rejected[0].errors[0], /écran « Ambulances »/);
});

test("panne : signalée, prise en charge, réparée ; transitions interdites", async () => {
  await add("PC-1");
  const made = await report("PC-1");
  assert.equal(made.status, 201, made.raw);
  assert.match(made.body.number, /^PAN-\d{6}$/);
  assert.equal((await keep("GET", item("PC-1"))).body.down, 1);

  const twice = await report("PC-1", {}, "doctor");
  assert.equal(twice.status, 409);
  assert.equal(twice.body.error.code, "fault_already_reported");

  const start = `/api/assets/faults/${made.body.id}/start`;
  assert.equal((await keep("POST", start)).status, 200);
  assert.equal((await keep("POST", start)).body.error.code, "fault_started");
  const open = await call("nurse", "GET", "/api/assets/faults");
  assert.equal(open.body.faults[0].status, "in_progress");

  assert.equal((await close(made.body.id, "repaired", "ok")).status, 400, "motif trop court");
  assert.equal((await close(made.body.id, "repaired")).status, 200);
  assert.equal((await close(made.body.id, "repaired")).body.error.code, "fault_closed");
  assert.equal((await keep("POST", start)).body.error.code, "fault_closed");
  const after = await keep("GET", item("PC-1"));
  assert.deepEqual([after.body.down, after.body.quantity], [0, 1]);
  assert.equal(after.body.faults[0].outcome, "repaired");
  const history = await call("nurse", "GET", "/api/assets/faults?closed=true");
  assert.equal(history.body.faults[0].closingNote, "Pièce changée");
});

test("mise au rebut : le bien quitte l'inventaire, son histoire reste", async () => {
  await add("PC-2");
  await report("PC-2", { blocking: false });
  const down = await report("PC-2");
  const mixed = (await keep("GET", item("PC-2"))).body;
  assert.deepEqual([mixed.down, mixed.faulty], [1, 0], "compté une seule fois, hors service");
  assert.equal((await close(down.body.id, "scrapped", "Irréparable")).status, 200);
  const gone = (await keep("GET", item("PC-2"))).body;
  assert.equal(gone.retired, true);
  assert.equal(gone.removals[0].reason, "Irréparable");
  assert.ok(gone.faults.every((f: { status: string }) => f.status === "closed"));
  assert.equal((await report("PC-2")).body.error.code, "asset_retired");
  const list = await keep("GET", "/api/assets?q=PC-2");
  assert.equal(list.body.assets.length, 0);
});

test("lot de mobilier : panne partielle, sortie avec motif, jamais moins de biens que de pannes", async () => {
  await add("CHAISE", { category: "furniture", quantity: 10 });
  assert.equal((await report("CHAISE", { quantity: 11 })).body.error.code, "asset_quantity");
  const broken = await report("CHAISE", { quantity: 4 });
  assert.equal(broken.status, 201, broken.raw);
  const less = await keep("PUT", item("CHAISE"), {
    label: "Chaise",
    category: "furniture",
    quantity: 8,
  });
  assert.equal(less.body.error.code, "asset_removal_needed");
  const remove = (quantity: number, reason = "Don à une école") =>
    keep("POST", `${item("CHAISE")}/remove`, { quantity, reason });
  assert.equal((await remove(1, "x")).status, 400);
  assert.equal((await remove(11)).body.error.code, "asset_quantity");
  assert.equal((await remove(7)).body.error.code, "asset_faults_open");
  assert.equal((await remove(6)).body.quantity, 4);
  assert.equal((await close(broken.body.id, "scrapped", "Cassées")).status, 200);
  assert.equal((await keep("GET", item("CHAISE"))).body.retired, true);
});

test("concurrence : une seule déclaration, une seule clôture, un seul code", async () => {
  await add("PC-3");
  const both = await Promise.all([report("PC-3"), report("PC-3", {}, "doctor")]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  const id = both.find((r) => r.status === 201)?.body.id as string;
  const closing = await Promise.all([close(id, "repaired"), close(id, "scrapped")]);
  assert.deepEqual(closing.map((r) => r.status).sort(), [200, 409]);
  const body = { code: "DOUBLE", label: "Double", category: "it" };
  const made = await Promise.all([1, 2].map(() => keep("POST", "/api/assets", body)));
  assert.deepEqual(made.map((r) => r.status).sort(), [201, 409]);
});

test("import : lignes justes enregistrées, lignes fausses expliquées, rien n'est écrasé", async () => {
  const head = "code,nom,famille,service,etage,chambre,nombre,marque,numero_serie,achat,remarque";
  const res = await keep(
    "POST",
    "/api/assets/import",
    `${head}
TAB-1,Table,mobilier,${department},1,101,3,,,2024-05-02,
,Camionnette,véhicule,,,,,,,,
,Imprimante,informatique,,,,,,,,
TAB-1,Doublon,mobilier,,,,,,,,
PC-1,Déjà là,mobilier,,,,,,,,
X-1,Appareil médical,appareil,NULLE,,,,,,,
`,
  );
  assert.equal(res.status, 200, res.raw);
  assert.deepEqual([res.body.total, res.body.imported], [6, 3]);
  assert.deepEqual(
    res.body.rejected.map((r: { line: number }) => r.line),
    [5, 6, 7],
  );
  assert.equal(res.body.rejected[2].errors.length, 2);
  const table = (await keep("GET", item("TAB-1"))).body;
  assert.deepEqual([table.quantity, table.acquiredOn, table.room], [3, "2024-05-02", "101"]);
  // La numérotation automatique continue après l'import, sans doublon.
  const next = await keep("POST", "/api/assets", { label: "Suivant", category: "other" });
  assert.equal(next.body.code, "BIEN-000004");
  const wrong = await keep("POST", "/api/assets/import", "a,b\n1,2\n");
  assert.equal(wrong.body.error.code, "bad_header");
});

test("droits : chacun consulte et signale, seul le magasin gère ; la direction n'a que des nombres", async () => {
  await add("DROIT-1");
  assert.equal((await call("nurse", "GET", "/api/assets")).status, 200);
  const body = { label: "X", category: "it" };
  const id = (await report("DROIT-1")).body.id as string;
  for (const role of ["nurse", "lab", "imaging", "hr"] as const) {
    for (const [method, url, data] of [
      ["POST", "/api/assets", body],
      ["PUT", item("DROIT-1"), body],
      ["POST", `${item("DROIT-1")}/remove`, { quantity: 1, reason: "Perdu hier" }],
      ["POST", "/api/assets/import", "x"],
      ["POST", `/api/assets/faults/${id}/start`, undefined],
      ["POST", `/api/assets/faults/${id}/close`, { outcome: "repaired", note: "Réparé" }],
    ] as const)
      assert.equal((await call(role, method, url, data)).status, 403, `${role} ${url}`);
  }
  for (const url of ["/api/assets", "/api/assets/faults", "/api/assets/summary", item("DROIT-1")])
    assert.equal((await call("direction", "GET", url)).status, 403, url);
  assert.equal(
    (
      await call("direction", "POST", `${item("DROIT-1")}/faults`, {
        description: "Ne marche plus",
        blocking: true,
      })
    ).status,
    403,
  );

  const summary = (await keep("GET", "/api/assets/summary")).body;
  const board = (await call("direction", "GET", "/api/dashboard")).body;
  assert.deepEqual(board.assets, summary);
  const direct = await db.owner.query(
    "select sum(quantity)::int as n from assets.items where retired_at is null",
  );
  assert.equal(summary.total, direct.rows[0].n);
  assert.ok(summary.down >= 1);
  assert.doesNotMatch(JSON.stringify(board.assets), /DROIT-1/);
});

test("chaque écriture est tracée ; les sorties sont en ajout seul", async () => {
  const log = await db.owner.query(
    "select distinct action from audit.log where action like 'asset.%' order by action",
  );
  assert.deepEqual(
    log.rows.map((r) => r.action),
    [
      "asset.create",
      "asset.fault.close",
      "asset.fault.report",
      "asset.fault.start",
      "asset.import",
      "asset.remove",
      "asset.update",
    ],
  );
  await assert.rejects(db.app.query("update assets.removals set reason = 'autre motif'"));
  await assert.rejects(db.app.query("delete from assets.faults"));
});
