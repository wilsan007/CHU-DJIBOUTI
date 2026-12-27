import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import { importCatalogs, makeCaller, type Caller } from "./support/scenario.ts";

/** P1-08 : contrôle qualité, automates et réglages du laboratoire. Valeurs FICTIVES, pour les tests seulement. */
const TESTS_CSV = `code,loinc,act_code,libelle_fr,libelle_ar,echantillon,unite,type_valeur,responsable,date_maj
GLY,2345-7,LAB-GLY,Glycémie,سكر الدم,Sérum,mmol/L,numeric,Biologiste test,2026-11-01
GRP,883-9,LAB-NFS,Groupe sanguin,فصيلة الدم,Sang,,text,Biologiste test,2026-11-01
`;
let db: TestDatabase;
let t: TestApp;
let call: Caller;
before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
  await importCatalogs(call);
  const imp = await call("biologist", "POST", "/api/lab/tests/import", TESTS_CSV, "bio");
  assert.equal(imp.body.imported, 2, imp.raw);
});
after(async () => {
  await t.close();
  await db.drop();
});

const target = (over: object = {}, role: "biologist" | "lab" = "biologist") =>
  call(role, "PUT", "/api/lab/qc/targets", {
    testCode: "GLY",
    level: "N1",
    mean: 5,
    sd: 0.2,
    setOn: "2026-11-01",
    lot: "L-01",
    ...over,
  });
const run = (value: number, level = "N1") =>
  call("lab", "POST", "/api/lab/qc/runs", { testCode: "GLY", level, value }, "tech");
const series = async () =>
  (await call("lab", "GET", "/api/lab/qc/series?testCode=GLY&level=N1")).body;
const status = async () =>
  (await call("lab", "GET", "/api/lab/qc/status")).body.tests as Record<string, unknown>[];

test("P1-08 : cible réservée au biologiste, numérique, écart type positif", async () => {
  assert.equal((await target({}, "lab")).status, 403);
  assert.equal((await target({ testCode: "GRP" })).body.error.code, "not_numeric");
  assert.equal((await target({ testCode: "INCONNU" })).status, 404);
  assert.equal((await target({ sd: 0 })).status, 400);
  assert.equal((await target()).status, 200);
  assert.equal((await call("lab", "GET", "/api/lab/qc/targets")).status, 403);
  const list = (await call("biologist", "GET", "/api/lab/qc/targets")).body.targets;
  assert.deepEqual(
    [list[0].testCode, list[0].labelFr, list[0].lot, list[0].active, list[0].setOn],
    ["GLY", "Glycémie", "L-01", true, "2026-11-01"],
  );
});

test("P1-08 : contrôle rejeté puis action corrective ; un nouveau lot ne réécrit pas l'histoire", async () => {
  const ok = await run(5.1);
  const bad = await run(5.7);
  assert.equal(bad.body.status, "reject");
  const act = (
    id: unknown,
    note = "Réactif remplacé, contrôle refait",
    role: "lab" | "doctor" = "lab",
  ) => call(role, "POST", `/api/lab/qc/runs/${String(id)}/actions`, { note });
  assert.equal((await act(ok.body.id)).body.error.code, "qc_run_ok");
  assert.equal((await act(bad.body.id, "non")).status, 400);
  assert.equal((await act(999999)).status, 404);
  assert.equal((await act("abc")).status, 400);
  assert.equal((await act(bad.body.id, undefined, "doctor")).status, 403);
  assert.equal((await act(bad.body.id)).status, 201);
  await assert.rejects(db.owner.query("delete from lab.qc_actions"), /ne se supprime/);

  await target({ mean: 8, sd: 0.4, lot: "L-02" });
  await run(8.2);
  const s = await series();
  assert.deepEqual(
    s.points.map((x: { zScore: number; lot: string }) => [Math.round(x.zScore * 10) / 10, x.lot]),
    [
      [0.5, "L-01"],
      [3.5, "L-01"],
      [0.5, "L-02"],
    ],
  );
  assert.equal(s.points[1].actions[0].note, "Réactif remplacé, contrôle refait");
  assert.equal(s.lot, "L-02");
  const today = (await status())[0];
  assert.deepEqual([today?.lastValue, today?.lastStatus, today?.unit], [8.2, "ok", "mmol/L"]);
});

test("P1-08 : un niveau retiré n'est plus attendu ni accepté, ses mesures restent", async () => {
  await target({ active: false });
  assert.deepEqual(await status(), []);
  assert.equal((await run(5)).body.error.code, "no_qc_target");
  assert.equal((await series()).points.length, 3);
});

test("P1-08 : correspondances d'un automate, lisibles et sans code en double", async () => {
  const url = "/api/lab/analyzers/XN1/mappings";
  const put = (mappings: object[], role: "biologist" | "lab" = "biologist", to = url) =>
    call(role, "PUT", to, { mappings });
  const glu = { analyzerCode: "GLU", testCode: "GLY" };
  assert.equal((await put([glu], "lab")).status, 403);
  assert.equal((await put([glu, glu])).body.error.code, "duplicate_code");
  assert.equal((await put([{ ...glu, testCode: "ZZZ" }])).body.error.code, "unknown_test");
  assert.equal((await put([glu], "biologist", "/api/lab/analyzers/a%7Cb/mappings")).status, 400);
  assert.equal((await put([glu])).status, 200);
  assert.deepEqual((await call("biologist", "GET", url)).body.mappings, [glu]);
  assert.equal((await call("lab", "GET", url)).status, 403);
});

test("P1-08 : le journal garde les refus, même quand rien n'a été enregistré, sans aucune valeur", async () => {
  const send = (message: string) =>
    call("lab", "POST", "/api/lab/analyzers/XN1/messages", { message }, "pont");
  assert.equal((await send("n'importe quoi")).body.error.code, "bad_message");
  assert.equal((await send("H|XN1\nO|SP1.S-000001.99\nR|GLU|7777")).status, 400);
  const res = await call("lab", "GET", "/api/lab/analyzers/XN1/messages");
  assert.equal(res.body.messages.length, 2);
  assert.match(res.body.messages[0].rejected[0].reason, /illisible/);
  assert.ok(!res.raw.includes("7777"));
  const list = (await call("lab", "GET", "/api/lab/analyzers")).body.analyzers;
  assert.deepEqual([list[0].analyzer, list[0].mappings, list[0].refusedThisWeek], ["XN1", 1, 2]);
  assert.ok(list[0].lastMessageAt);
  for (const path of ["", "/XN1/messages"])
    assert.equal((await call("doctor", "GET", `/api/lab/analyzers${path}`)).status, 403);
});

test("P1-08 : réglages lus avec les destinataires possibles ; un compte désactivé est signalé", async () => {
  assert.equal((await call("lab", "GET", "/api/lab/settings")).status, 403);
  await call("doctor", "GET", "/api/me", undefined, "dr-garde");
  const read = async () =>
    (await call("biologist", "GET", "/api/lab/settings", undefined, "bio")).body;
  const first = await read();
  assert.equal(first.criticalAckMinutes, 30);
  assert.equal(first.escalationReady, false);
  const ids = first.candidates.map((c: { id: string }) => c.id);
  assert.ok(ids.includes("dr-garde") && ids.includes("bio"));
  assert.equal(
    (await call("biologist", "PUT", "/api/lab/settings", { escalationUser: "dr-garde" }, "bio"))
      .body.escalationReady,
    true,
  );
  await db.owner.query(
    "update admin.users set status = 'disabled', disabled_at = now(), disabled_by = 'x', disabled_reason = 'x' where id = 'dr-garde'",
  );
  assert.equal((await read()).escalationReady, false);
});
