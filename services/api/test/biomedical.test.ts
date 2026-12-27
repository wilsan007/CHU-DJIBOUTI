import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { ROLES, type Role } from "../src/auth/permissions.ts";
import { addDays, localDate } from "../src/common/time.ts";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import { makeCaller, type Caller } from "./support/scenario.ts";

/** P5-04 : appareils, pannes et maintenance. Appareils, périodicités et montants fictifs. */
let db: TestDatabase;
let t: TestApp;
let call: Caller;
const B = "/api/biomedical";
const today = localDate(new Date());
const HEADER =
  "nom,service,emplacement,marque,modele,numero_serie,fournisseur,mise_en_service,fin_garantie";
let serial = 0;

before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
});
after(async () => {
  await t.close();
  await db.drop();
});

type Res = Awaited<ReturnType<Caller>>;
const bio = (method: "GET" | "POST" | "PUT", path: string, body?: object | string) =>
  call("biomedical", method, `${B}${path}`, body);
const refused = (res: Res, status: number, code: string) => {
  assert.equal(res.status, status, res.raw);
  assert.equal(res.body.error.code, code);
};
const ok = (res: Res, status = 200) => {
  assert.equal(res.status, status, res.raw);
  return res.body;
};
async function asset(over: Record<string, unknown> = {}) {
  serial += 1;
  return ok(
    await bio("POST", "/assets", {
      name: `Appareil ${serial}`,
      departmentCode: "IMG",
      brand: "Fictive",
      serialNumber: `SN-${serial}`,
      ...over,
    }),
    201,
  ) as { id: string; number: string; name: string };
}
const report = (body: object, role: Role = "imaging", user?: string) =>
  call(
    role,
    "POST",
    `${B}/reports`,
    { unusable: true, description: "Ne démarre plus", ...body },
    user,
  );
const card = async (id: string) => ok(await bio("GET", `/assets/${id}`));
const unusable = async (department: string, role: Role = "imaging") =>
  ok(await call(role, "GET", `${B}/unusable?department=${department}`)).equipment as {
    number: string | null;
    name: string;
    waiting: boolean;
  }[];
const openOf = async (assetId: string) =>
  (await card(assetId)).interventions.find(
    (i: { status: string }) => !["done", "cancelled"].includes(i.status),
  ) as { id: string; number: string };
const plan = (over: Record<string, unknown> = {}) => ({
  label: "Contrôle fictif",
  every: 6,
  unit: "month",
  nextDueOn: today,
  ...over,
});
const DONE = { workDone: "Pièce remplacée et essai réussi", backInService: true };

test("droits : tout agent signale, seul le service biomédical gère, la direction ne voit que des nombres", async () => {
  const a = await asset();
  const id = randomUUID();
  const managed: ["GET" | "POST" | "PUT", string, object?][] = [
    ["GET", "/assets"],
    ["POST", "/assets", { name: "x", departmentCode: "IMG" }],
    ["GET", `/assets/${a.id}`],
    ["PUT", `/assets/${a.id}`, { name: "x", departmentCode: "IMG" }],
    ["POST", `/assets/${a.id}/status`, { status: "retired", reason: "Trop ancien" }],
    ["POST", `/assets/${a.id}/plans`, plan()],
    ["PUT", `/plans/${id}`, plan()],
    ["POST", `/plans/${id}/start`, {}],
    ["GET", "/due"],
    ["GET", "/interventions"],
    ["GET", `/interventions/${id}`],
    ["POST", `/interventions/${id}/notes`, { note: "x" }],
    ["POST", `/interventions/${id}/progress`, { status: "in_progress" }],
    ["POST", `/interventions/${id}/attach`, { assetId: a.id }],
    ["POST", `/interventions/${id}/complete`, DONE],
    ["POST", `/interventions/${id}/cancel`, { reason: "Par erreur" }],
  ];
  for (const role of ROLES) {
    if (role !== "biomedical")
      for (const [method, path, body] of managed)
        refused(await call(role, method, `${B}${path}`, body), 403, "forbidden");
    const sees = role !== "direction";
    for (const path of [
      "/departments",
      "/equipment?department=IMG",
      "/unusable?department=IMG",
      "/reports/mine",
    ])
      assert.equal((await call(role, "GET", `${B}${path}`)).status, sees ? 200 : 403, role + path);
    assert.equal(
      (await call(role, "GET", `${B}/summary`)).status,
      role === "biomedical" || role === "direction" ? 200 : 403,
      role,
    );
  }
  refused(await report({ assetId: a.id }, "direction"), 403, "forbidden");
  refused(await call("nurse", "POST", `${B}/assets/import`, `${HEADER}\n`), 403, "forbidden");
  refused(await call("biomedical", "GET", "/api/patients?q=Amina"), 403, "forbidden");
});

test("inventaire : ajout, correction, numéro de série unique, réforme", async () => {
  const a = await asset({ serialNumber: "AB-1", location: "Salle 2" });
  assert.match(a.number, /^EQ-\d{6}$/);
  refused(await bio("POST", "/assets", { name: "x", departmentCode: "ZZZ" }), 404, "not_found");
  refused(
    await bio("POST", "/assets", { name: " ", departmentCode: "IMG" }),
    400,
    "validation_error",
  );
  refused(
    await bio("POST", "/assets", {
      name: "x",
      departmentCode: "IMG",
      commissionedOn: today,
      warrantyUntil: addDays(today, -1),
    }),
    400,
    "validation_error",
  );
  const twin = { name: "Autre", departmentCode: "LAB", brand: "fictive", serialNumber: "ab-1" };
  refused(await bio("POST", "/assets", twin), 409, "serial_exists");
  // Même numéro chez un autre fabricant : ce n'est pas le même appareil.
  const other = ok(await bio("POST", "/assets", { ...twin, brand: "Autre marque" }), 201);
  refused(await bio("PUT", `/assets/${other.id}`, twin), 409, "serial_exists");
  const moved = ok(
    await bio("PUT", `/assets/${a.id}`, { name: "Échographe", departmentCode: "LAB" }),
  );
  assert.deepEqual([moved.name, moved.departmentCode, moved.location], ["Échographe", "LAB", null]);
  refused(await bio("PUT", `/assets/${randomUUID()}`, twin), 404, "not_found");
  refused(await bio("GET", `/assets/${randomUUID()}`), 404, "not_found");

  const status = (body: object) => bio("POST", `/assets/${a.id}/status`, body);
  refused(await status({ status: "in_service", reason: "Sans raison" }), 409, "same_status");
  refused(await status({ status: "retired", reason: "x" }), 400, "validation_error");
  ok(await status({ status: "retired", reason: "Remplacé par un neuf" }));
  const list = async (query: string) =>
    ok(await bio("GET", `/assets?${query}`)).assets.map((x: { id: string }) => x.id) as string[];
  assert.equal((await list("q=échographe")).includes(a.id), false, "réformé : hors de la liste");
  assert.deepEqual(await list("q=échographe&status=retired"), [a.id]);
  refused(await report({ assetId: a.id }), 409, "asset_retired");
  refused(await bio("POST", `/assets/${a.id}/plans`, plan()), 409, "asset_retired");
  assert.deepEqual(
    (await card(a.id)).states.map((s: { status: string }) => s.status),
    ["retired", "in_service"],
  );
  // Une réforme décidée par erreur se corrige, avec un motif.
  ok(await status({ status: "in_service", reason: "Réformé par erreur" }));
});

test("panne : hors service aussitôt, visible du service, puis réparé et rendu", async () => {
  const a = await asset({ departmentCode: "LAB", name: "Centrifugeuse" });
  const first = ok(await report({ assetId: a.id }, "lab", "tech-1"), 201);
  assert.equal(first.joined, false);
  assert.match(first.number, /^IB-\d{6}$/);
  assert.equal((await card(a.id)).status, "out_of_service");
  assert.ok((await unusable("LAB")).some((x) => x.number === a.number && !x.waiting));
  assert.equal(
    (await unusable("IMG")).some((x) => x.number === a.number),
    false,
  );
  // Une deuxième personne signale la même panne : même intervention.
  const second = ok(
    await report({ assetId: a.id, unusable: false, description: "Bruit anormal" }, "lab", "tech-2"),
    201,
  );
  assert.deepEqual(second, { number: first.number, joined: true });
  const i = await openOf(a.id);
  const detail = ok(await bio("GET", `/interventions/${i.id}`));
  assert.equal(detail.unusable, true, "un second signalement moins grave ne remet pas en service");
  assert.equal(detail.notes[0].note, "Bruit anormal");

  const act = (path: string, body: object = {}) =>
    bio("POST", `/interventions/${i.id}${path}`, body);
  refused(
    await bio("POST", `/assets/${a.id}/status`, { status: "in_service", reason: "Essai rapide" }),
    409,
    "still_down",
  );
  refused(
    await bio("POST", `/assets/${a.id}/status`, { status: "retired", reason: "Trop ancien" }),
    409,
    "open_interventions",
  );
  refused(await act("/progress", { status: "waiting" }), 400, "validation_error");
  ok(await act("/progress", { status: "in_progress" }));
  refused(await act("/progress", { status: "in_progress" }), 409, "same_status");
  ok(await act("/progress", { status: "waiting", note: "Pièce commandée" }));
  assert.ok((await unusable("LAB")).some((x) => x.number === a.number && x.waiting));
  ok(await act("/notes", { note: "Pièce reçue" }));
  refused(await act("/complete", { workDone: "ok", backInService: true }), 400, "validation_error");
  const done = ok(await act("/complete", { ...DONE, provider: "Société fictive", cost: 12000 }));
  assert.deepEqual([done.status, done.cost, done.asset.status], ["done", 12000, "in_service"]);
  assert.equal(
    (await unusable("LAB")).some((x) => x.number === a.number),
    false,
  );
  for (const [path, body] of [
    ["/notes", { note: "x" }],
    ["/progress", { status: "waiting", note: "x" }],
    ["/complete", DONE],
    ["/cancel", { reason: "Par erreur" }],
  ] as const)
    refused(await act(path, body), 409, "intervention_closed");
  // Chaque personne qui a signalé voit la réponse.
  for (const user of ["tech-1", "tech-2"]) {
    const mine = ok(await call("lab", "GET", `${B}/reports/mine`, undefined, user)).reports;
    assert.deepEqual(
      [mine[0].number, mine[0].status, mine[0].answer],
      [first.number, "done", DONE.workDone],
    );
  }
  assert.equal(
    ok(await call("lab", "GET", `${B}/reports/mine`, undefined, "tech-3")).reports.length,
    0,
  );
});

test("panne réparée en partie : l'appareil reste hors service jusqu'à la décision du service biomédical", async () => {
  const a = await asset();
  ok(await report({ assetId: a.id, unusable: false }), 201);
  assert.equal((await card(a.id)).status, "in_service", "gênant, mais utilisable");
  ok(await report({ assetId: a.id, unusable: true }), 201);
  assert.equal((await card(a.id)).status, "out_of_service", "devenu inutilisable");
  const i = await openOf(a.id);
  ok(await bio("POST", `/interventions/${i.id}/complete`, { ...DONE, backInService: false }));
  assert.equal((await card(a.id)).status, "out_of_service");
  ok(await bio("POST", `/assets/${a.id}/status`, { status: "in_service", reason: "Essai réussi" }));
  assert.equal(
    (await unusable("IMG")).some((x) => x.number === a.number),
    false,
  );
});

test("appareil absent de l'inventaire : signalé par son nom, puis rattaché", async () => {
  refused(await report({ equipment: "Lampe" }), 400, "validation_error");
  refused(await report({ equipment: "Lampe", departmentCode: "ZZZ" }), 404, "not_found");
  refused(await report({ assetId: randomUUID() }), 404, "not_found");
  refused(
    await report({ equipment: "Lampe", departmentCode: "IMG", description: "x" }),
    400,
    "validation_error",
  );
  const made = ok(await report({ equipment: "Lampe scialytique", departmentCode: "IMG" }), 201);
  assert.ok(
    (await unusable("IMG")).some((x) => x.number === null && x.name === "Lampe scialytique"),
  );
  const open = ok(await bio("GET", "/interventions?department=IMG")).interventions as {
    id: string;
    number: string;
  }[];
  const id = open.find((x) => x.number === made.number)?.id as string;
  const attach = (assetId: string) => bio("POST", `/interventions/${id}/attach`, { assetId });
  const busy = await asset();
  ok(await report({ assetId: busy.id }), 201);
  refused(await attach(busy.id), 409, "already_reported");
  refused(await attach(randomUUID()), 404, "not_found");
  const a = await asset({ departmentCode: "HOSP" });
  const attached = ok(await attach(a.id));
  assert.deepEqual([attached.asset.status, attached.departmentCode], ["out_of_service", "HOSP"]);
  refused(await attach(a.id), 409, "already_attached");
  // Annulé : l'appareil, que seul ce signalement avait arrêté, reprend.
  refused(
    await bio("POST", `/interventions/${id}/cancel`, { reason: "x" }),
    400,
    "validation_error",
  );
  const cancelled = ok(
    await bio("POST", `/interventions/${id}/cancel`, { reason: "Prise débranchée" }),
  );
  assert.deepEqual([cancelled.status, cancelled.asset.status], ["cancelled", "in_service"]);
  refused(await bio("GET", `/interventions/${randomUUID()}`), 404, "not_found");
  refused(
    await bio("POST", `/interventions/${randomUUID()}/notes`, { note: "x" }),
    404,
    "not_found",
  );
});

test("annuler un signalement ne remet pas en service un appareil arrêté pour une autre raison", async () => {
  const a = await asset();
  ok(
    await bio("POST", `/assets/${a.id}/status`, {
      status: "out_of_service",
      reason: "Rappel du fabricant",
    }),
  );
  ok(await report({ assetId: a.id }), 201);
  const i = await openOf(a.id);
  ok(await bio("POST", `/interventions/${i.id}/cancel`, { reason: "Déjà arrêté" }));
  assert.equal((await card(a.id)).status, "out_of_service");
});

test("maintenance : échéance, lancement unique, date suivante comptée du jour où elle est faite", async () => {
  const a = await asset();
  const add = (over: object) => bio("POST", `/assets/${a.id}/plans`, plan(over as never));
  refused(await add({ every: 0 }), 400, "validation_error");
  const late = ok(await add({ nextDueOn: addDays(today, -40), every: 10, unit: "day" }), 201);
  const soon = ok(await add({ label: "Étalonnage fictif", nextDueOn: addDays(today, 20) }), 201);
  const due = async (days: number) =>
    (ok(await bio("GET", `/due?days=${days}`)).plans as { id: string; late: boolean }[]).filter(
      (p) => p.id === late.id || p.id === soon.id,
    );
  assert.deepEqual(
    (await due(0)).map((p) => [p.id, p.late]),
    [[late.id, true]],
  );
  assert.deepEqual(
    (await due(20)).map((p) => p.late),
    [true, false],
  );

  const starts = await Promise.all([
    bio("POST", `/plans/${late.id}/start`, {}),
    bio("POST", `/plans/${late.id}/start`, {}),
  ]);
  assert.deepEqual(starts.map((s) => s.status).sort(), [201, 409]);
  const started = starts.find((s) => s.status === 201)?.body as { id: string; number: string };
  // Une panne peut arriver pendant la maintenance : elle a sa propre intervention.
  ok(await report({ assetId: a.id }), 201);
  refused(await bio("POST", `/interventions/${started.id}/complete`, DONE), 409, "still_down");
  const breakdown = (await card(a.id)).interventions.find(
    (x: { kind: string }) => x.kind === "breakdown",
  ) as { id: string };
  ok(await bio("POST", `/interventions/${breakdown.id}/complete`, DONE));
  ok(await bio("POST", `/interventions/${started.id}/complete`, DONE));
  const plans = (await card(a.id)).plans as { id: string; nextDueOn: string }[];
  assert.equal(plans.find((p) => p.id === late.id)?.nextDueOn, addDays(today, 10));

  // Annulée : l'échéance ne bouge pas. Arrêtée : plus d'échéance.
  const again = ok(await bio("POST", `/plans/${soon.id}/start`, {}), 201);
  ok(await bio("POST", `/interventions/${again.id}/cancel`, { reason: "Lancée par erreur" }));
  assert.equal((await due(20)).find((p) => p.id === soon.id)?.late, false);
  ok(await bio("PUT", `/plans/${soon.id}`, plan({ active: false })));
  assert.equal(
    (await due(20)).some((p) => p.id === soon.id),
    false,
  );
  refused(await bio("POST", `/plans/${soon.id}/start`, {}), 409, "plan_inactive");
  refused(await bio("POST", `/plans/${randomUUID()}/start`, {}), 404, "not_found");
  refused(await bio("PUT", `/plans/${randomUUID()}`, plan()), 404, "not_found");
});

test("dix signalements simultanés du même appareil : une seule intervention", async () => {
  const a = await asset();
  const all = await Promise.all(
    Array.from({ length: 10 }, (_, n) => report({ assetId: a.id }, "nurse", `inf-${n}`)),
  );
  assert.equal(new Set(all.map((r) => ok(r, 201).number)).size, 1);
  assert.equal(all.filter((r) => !r.body.joined).length, 1);
  const states = (await card(a.id)).states as { status: string }[];
  assert.deepEqual(
    states.map((s) => s.status),
    ["out_of_service", "in_service"],
  );
});

test("import : lignes justes ajoutées, autres expliquées, second envoi sans effet, export relu", async () => {
  const file = `${HEADER.replaceAll(",", ";")}
Moniteur fictif;HOSP;Lit 1;Fictive;M1;IMP-1;Fournisseur;2024-01-10;2026-01-10
Pèse-bébé fictif;HOSP;Salle 3;;;;;;
Pèse-bébé fictif;HOSP;Salle 3;;;;;;
;HOSP;;;;;;;
Pompe;ZZZ;;;;;;;
Pompe;HOSP;;;;;;2025-02-31;
Pompe;HOSP;;;;;;2025-02-01;2024-02-01
`;
  const send = () => bio("POST", "/assets/import", file);
  const first = ok(await send());
  assert.deepEqual([first.total, first.imported], [7, 2]);
  assert.deepEqual(
    first.rejected.map((r: { line: number }) => r.line),
    [4, 5, 6, 7, 8],
  );
  assert.equal(ok(await send()).imported, 0);
  refused(await bio("POST", "/assets/import", "a,b\n1,2\n"), 400, "bad_header");
  refused(await bio("POST", "/assets/import", { a: 1 }), 400, "invalid_body");
  const csv = await bio("GET", "/assets?q=IMP-1&format=csv");
  assert.equal(csv.status, 200);
  assert.match(csv.raw, /^numero,nom,service.*\nEQ-\d{6},Moniteur fictif,HOSP,.*en service,\n$/);
});

test("journal : chaque écriture laisse une trace ; notes, états et interventions closes ne changent plus", async () => {
  const a = await asset();
  ok(await report({ assetId: a.id }), 201);
  ok(await report({ assetId: a.id }), 201);
  const i = await openOf(a.id);
  ok(await bio("POST", `/interventions/${i.id}/complete`, DONE));
  const traces = await db.owner.query<{ action: string }>(
    "select action from audit.log where entity_id = any($1) order by id",
    [[a.id, i.id]],
  );
  assert.deepEqual(
    traces.rows.map((r) => r.action),
    [
      "biomedical.asset.create",
      "biomedical.fault.report",
      "biomedical.fault.report",
      "biomedical.intervention.complete",
    ],
  );
  for (const sql of [
    "update biomedical.intervention_notes set note = 'x'",
    "delete from biomedical.asset_states",
    `update biomedical.interventions set work_done = 'x' where id = '${i.id}'`,
  ])
    await assert.rejects(db.owner.query(sql), { code: "42501" });
  await assert.rejects(db.app.query("delete from biomedical.assets"), { code: "42501" });
});

test("résumé de la direction : des nombres par service, sans nom", async () => {
  const before = ok(await call("direction", "GET", `${B}/summary`));
  const a = await asset({ departmentCode: "LAB" });
  ok(await bio("POST", `/assets/${a.id}/plans`, plan({ nextDueOn: addDays(today, -1) })), 201);
  ok(await report({ assetId: a.id }), 201);
  const res = await call("direction", "GET", `${B}/summary`);
  const now = ok(res);
  assert.equal(now.outOfService, before.outOfService + 1);
  assert.equal(now.openFaults, before.openFaults + 1);
  assert.equal(now.lateMaintenance, before.lateMaintenance + 1);
  assert.ok(now.byDepartment.some((d: { departmentCode: string }) => d.departmentCode === "LAB"));
  assert.equal(res.raw.includes(a.name), false);
  const i = await openOf(a.id);
  ok(await bio("POST", `/interventions/${i.id}/complete`, { ...DONE, cost: 5000 }));
  assert.equal(
    ok(await call("direction", "GET", `${B}/summary`)).costThisYear,
    before.costThisYear + 5000,
  );
});
