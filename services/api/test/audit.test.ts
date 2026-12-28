import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { ROLES } from "../src/auth/permissions.ts";
import { addDays, localDate } from "../src/common/time.ts";
import { kindOf, visibleDetail } from "../src/modules/audit/service.ts";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import { importCatalogs, makeCaller, newPatient, type Caller } from "./support/scenario.ts";

/** Actions dont le nom est composé par une petite fonction de leur module : dossier du module → début du nom. */
const COMPOSED: Record<string, string> = {
  "modules/maternity/service.ts": "maternity.",
  "modules/ambulance/interface.ts": "ambulance.",
  "modules/ambulance/service.ts": "ambulance.",
  "modules/biomedical/service.ts": "biomedical.",
  "modules/quality/incidents.ts": "quality.",
  "modules/quality/infections.ts": "quality.infection.",
  "modules/billing/claims.ts": "",
  "modules/childhealth/service.ts": "",
  "modules/mortuary/service.ts": "",
  "modules/sessions/programmes.ts": "sessions.",
  "modules/sessions/service.ts": "sessions.",
  "modules/blood/bedside.ts": "blood.",
  "modules/blood/requests.ts": "blood.",
  "modules/blood/settings.ts": "blood.",
  "modules/blood/units.ts": "blood.",
};

/** P7-02 : lecture du journal d'audit. Tout est fictif. */
let db: TestDatabase;
let t: TestApp;
let call: Caller;
const today = localDate(new Date());
const PERIOD = `from=${today}&to=${today}`;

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

type Entry = {
  id: string;
  at: string;
  action: string;
  kind: string;
  actor: { id: string; type: string; name: string | null; username: string | null };
  patient: { id: string; identifier: string; name: string } | null;
  detail: { shown: { key: string; value: string | number }[]; more: boolean };
};
const read = async (query: string) => {
  const res = await call("admin", "GET", `/api/audit?${query}`);
  assert.equal(res.status, 200, res.raw);
  return res.body as { entries: Entry[]; next: string | null };
};
const refused = async (query: string) => {
  const res = await call("admin", "GET", `/api/audit?${query}`);
  assert.equal(res.status, 400, `${query} ${res.raw}`);
  assert.equal(res.body.error.code, "validation_error");
};
const line = (over: Record<string, unknown> = {}) => {
  const v = {
    actor: "agent-x",
    action: "test.line",
    at: "2025-03-10T09:00:00Z",
    patient: null,
    detail: {},
    ...over,
  };
  return db.owner.query(
    "insert into audit.log (actor_id, action, at, patient_id, entity_type, detail) values ($1, $2, $3, $4, 'test', $5)",
    [v.actor, v.action, v.at, v.patient, JSON.stringify(v.detail)],
  );
};

test("droits : seule l'administration lit le journal", async () => {
  const id = randomUUID();
  for (const role of ROLES.filter((r) => r !== "admin"))
    for (const path of [
      `?${PERIOD}`,
      `?${PERIOD}&format=csv`,
      "/people",
      `/patients/${id}/visitors`,
    ]) {
      const res = await call(role, "GET", `/api/audit${path}`);
      assert.equal(res.status, 403, `${role} ${path}`);
      assert.equal(res.body.error.code, "forbidden");
    }
});

test("période ou patient obligatoire, dates vérifiées, un an au plus", async () => {
  for (const q of [
    "",
    "actorId=agent-x",
    `from=${today}`,
    `from=${today}&to=${addDays(today, -1)}`,
    "from=2026-02-31&to=2026-03-01",
    "from=2024-01-01&to=2025-06-01",
    `${PERIOD}&kind=autre`,
    `${PERIOD}&before=abc`,
    `${PERIOD}&action=${encodeURIComponent("x' or 1=1")}`,
    "patientId=abc",
  ])
    await refused(q);
  const missing = await call("admin", "GET", `/api/audit?patientId=${randomUUID()}`);
  assert.equal(missing.status, 404);
});

test("un dossier : qui l'a ouvert, y compris par un dossier fusionné ; la lecture laisse une trace", async () => {
  const kept = await newPatient(call, "Garde");
  const double = await newPatient(call, "Double");
  await call("nurse", "GET", `/api/patients/${double.id}`, undefined, "inf-audit");
  await db.owner.query(
    `insert into staff.members (matricule, given_name, family_name, category, job_title, department_code, hired_on, user_id, created_by)
     values ('AUD-1', 'Agent', 'Fictif', 'nurse', 'Infirmier fictif', 'HOSP', '2020-01-01', 'inf-audit', 'test')`,
  );
  const merge = await call("admin", "POST", "/api/patients/merge", {
    survivorId: kept.id,
    mergedId: double.id,
    reason: "Même personne, essai",
  });
  const list = await read(`patientId=${kept.id}`);
  const opened = list.entries.find(
    (e) => e.action === "patient.read" && e.actor.id === "inf-audit",
  );
  assert.ok(merge.status < 300, merge.raw);
  assert.ok(opened, "lecture faite sur l'ancien dossier");
  assert.equal(opened.actor.name, "Agent Fictif");
  assert.equal(opened.patient?.identifier, kept.identifier, "nom du dossier conservé");
  assert.equal(opened.kind, "read");

  const again = await read(`patientId=${kept.id}`);
  assert.equal(again.entries[0]?.action, "audit.read", "la première lecture est au journal");

  const res = await call("admin", "GET", `/api/audit/patients/${kept.id}/visitors`);
  assert.equal(res.status, 200, res.raw);
  const nurse = res.body.people.find((p: { actor: { id: string } }) => p.actor.id === "inf-audit");
  assert.deepEqual([nurse.reads, nurse.others, nurse.exceptional], [1, 0, 0]);
  assert.deepEqual(nurse.roles, ["nurse"]);
  const admin = res.body.people.find((p: { actor: { id: string } }) => p.actor.id === "user-admin");
  assert.equal(admin?.reads ?? 0, 0, "lire le journal n'est pas ouvrir le dossier");
});

test("pages : ni trou ni doublon, même si des lignes s'ajoutent ou partagent la même heure", async () => {
  for (let i = 0; i < 230; i += 1)
    await line({
      at: i % 3 ? "2025-04-01T08:00:00Z" : "2025-04-01T09:00:00Z",
      detail: { count: i },
    });
  const seen: string[] = [];
  let before = "";
  for (let page = 0; page < 5; page += 1) {
    const r = await read(`from=2025-04-01&to=2025-04-01${before}`);
    seen.push(...r.entries.map((e) => e.id));
    await line({ at: "2025-04-01T20:00:00Z", action: "test.late" });
    if (!r.next) break;
    before = `&before=${r.next}`;
  }
  assert.equal(seen.length, 230);
  assert.equal(new Set(seen).size, 230);
});

test("filtres : personne, domaine, nature, jour de Djibouti", async () => {
  await line({ at: "2025-05-01T21:30:00Z", action: "lab.read", actor: "bio-1" }); // le 2 mai à 0 h 30
  await line({ at: "2025-05-02T10:00:00Z", action: "lab.collect", actor: "bio-1" });
  await line({ at: "2025-05-02T11:00:00Z", action: "order.emergency", actor: "doc-1" });
  await line({ at: "2025-05-02T12:00:00Z", action: "receipt.print", actor: "caisse-1" });
  await line({
    at: "2025-05-02T13:00:00Z",
    action: "portal.login",
    actor: `patient:${randomUUID()}`,
  });
  await line({ at: "2025-05-02T14:00:00Z", action: "queue.enqueue", actor: "system:queue" });
  const actions = async (q: string, day = "2025-05-02") =>
    (await read(`from=${day}&to=${day}${q}`)).entries.map((e) => e.action);
  assert.equal((await actions("")).length, 6);
  assert.deepEqual(await actions("", "2025-05-01"), []);
  assert.deepEqual(await actions("&actorId=bio-1"), ["lab.collect", "lab.read"]);
  assert.deepEqual(await actions("&actorId=portal"), ["portal.login"]);
  assert.deepEqual(await actions("&actorId=system"), ["queue.enqueue"]);
  assert.deepEqual(await actions("&family=lab"), ["lab.collect", "lab.read"]);
  assert.deepEqual(await actions("&action=lab.read"), ["lab.read"]);
  assert.deepEqual(await actions("&kind=read"), ["lab.read"]);
  assert.deepEqual(await actions("&kind=export"), ["receipt.print"]);
  assert.deepEqual(await actions("&kind=exceptional"), ["order.emergency"]);
  assert.deepEqual(await actions("&kind=write"), ["queue.enqueue", "portal.login", "lab.collect"]);
  const portal = (await read("from=2025-05-02&to=2025-05-02&actorId=portal")).entries[0];
  assert.deepEqual([portal?.actor.id, portal?.actor.type], ["portal", "portal"]);
});

test("aucun contenu médical : seuls les détails de la liste fermée sortent", async () => {
  const { shown, more } = visibleDetail("consultation.close", { diagnoses: ["E11"], version: 3 });
  assert.deepEqual([shown, more], [[{ key: "version", value: 3 }], true]);
  assert.equal(visibleDetail("patient.read", { via: "dossier", id: randomUUID() }).more, false);
  assert.deepEqual(visibleDetail("appointment.cancel", { reason: "texte" }).shown, []);
  assert.deepEqual(visibleDetail("order.emergency", { justification: "texte" }).shown, []);
  assert.deepEqual(visibleDetail("invoice.credit", { reason: "Erreur de saisie" }).shown, [
    { key: "reason", value: "Erreur de saisie" },
  ]);
  assert.deepEqual(visibleDetail("admin.user.reset-second-factor", { reason: "Perdu" }).shown, [
    { key: "reason", value: "Perdu" },
  ]);
  assert.deepEqual(visibleDetail("emergency.box", { from: "B1", to: "B2" }), {
    shown: [],
    more: true,
  });
  const place = { departmentCode: "PSY", ticket: "PSY-001", bed: "PSY-1" };
  assert.deepEqual(visibleDetail("queue.call", place, true), { shown: [], more: true });
  assert.equal(visibleDetail("catalog.department.update", place).shown.length, 3);
  await line({
    at: "2025-06-01T10:00:00Z",
    action: "lab.result.correct",
    detail: { testCode: "VIH-SECRET", previous: { value: "positif-secret" }, flag: "critical" },
  });
  const day = "from=2025-06-01&to=2025-06-01";
  const json = await call("admin", "GET", `/api/audit?${day}`);
  const csv = await call("admin", "GET", `/api/audit?${day}&format=csv`);
  for (const raw of [json.raw, csv.raw]) assert.ok(!/secret|critical/i.test(raw), raw);
  assert.equal(json.body.entries[0].detail.more, true);
});

test("fichier : dossier par numéro, jamais par nom ; formule neutralisée ; export tracé", async () => {
  const p = await newPatient(call, "Nomsecret");
  await line({
    at: "2025-07-01T10:00:00Z",
    action: "stock.adjust",
    patient: p.id,
    actor: "=cmd()",
    detail: { reason: "=1+1" },
  });
  const res = await call("admin", "GET", "/api/audit?from=2025-07-01&to=2025-07-01&format=csv");
  assert.equal(res.status, 200, res.raw);
  assert.ok(res.raw.includes(p.identifier) && res.raw.includes("2025-07-01,13:00"));
  assert.ok(!res.raw.includes("Nomsecret"));
  assert.ok(res.raw.includes("'=cmd()") && !res.raw.includes(",=cmd"));
  const log = await db.owner.query(
    "select detail from audit.log where action = 'audit.read' order by id desc limit 1",
  );
  assert.deepEqual([log.rows[0].detail.format, log.rows[0].detail.count], ["csv", 1]);
});

test("index utilisés : patient, personne et période", async () => {
  await db.owner.query(
    `insert into audit.log (actor_id, action, at, patient_id, entity_type)
     select 'charge-' || (i % 200), 'patient.read', '2024-01-01'::timestamptz + i * interval '5 minutes', gen_random_uuid(), 'patient'
       from generate_series(1, 60000) i`,
  );
  await db.owner.query("analyze audit.log");
  const plan = async (condition: string) =>
    JSON.stringify(
      (
        await db.owner.query(
          `explain (format json) select * from audit.log where ${condition} order by at desc, id desc limit 101`,
        )
      ).rows,
    );
  assert.match(
    await plan("patient_id = any(array['00000000-0000-0000-0000-000000000001']::uuid[])"),
    /audit_log_patient_idx/,
  );
  assert.match(await plan("actor_id = 'charge-7'"), /audit_log_actor_idx/);
  assert.match(await plan("at >= '2024-02-01' and at < '2024-02-02'"), /audit_log_at_idx/);
});

test("chaque action écrite par le code a son libellé en français et en arabe", () => {
  const root = new URL("../src/", import.meta.url);
  // Noms dont la fin est une variable : aucune chaîne complète à lire dans le code.
  const found = new Set<string>([
    ...["call", "start", "done", "left"].map((x) => `queue.${x}`),
    ...["disable", "enable"].map((x) => `admin.user.${x}`),
    ...["visits", "results"].map((x) => `childhealth.${x}.void`),
    ...["dose", "reaction"].map((x) => `vaccination.${x}.void`),
    ...["placed", "removed", "corrected", "voided"].map((x) => `nursing.device-${x}`),
    ...["done", "missed", "cancelled"].map((x) => `rehab.session-${x}`),
    ...["absent", "cancelled"].map((x) => `sessions.session.${x}`),
    ...["place", "check"].map((x) => `mortuary.${x}-save`),
    ...["service.on", "service.off", "compatibility", "compatibility.remove"].map(
      (x) => `blood.${x}`,
    ),
    ...["request.create", "unit.issue", "unit.issue-vital"].map((x) => `blood.${x}`),
  ]);
  for (const f of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!f.endsWith(".ts")) continue;
    const source = readFileSync(new URL(f.replaceAll("\\", "/"), root), "utf8");
    const start = COMPOSED[f.replaceAll("\\", "/")];
    if (start !== undefined)
      for (const m of source.matchAll(
        /\baudit(?:Read|Unit|Request)?\(\s*(?:tx|db),\s*ctx,\s*"([a-z.-]+)"/g,
      ))
        found.add(`${start}${m[1]}`);
    // Les écrans n'affichent un code brut que si cette liste est incomplète.
    for (const m of source.matchAll(/action: [^\n]*/g))
      for (const s of m[0].matchAll(/"([a-z]+(?:\.[a-z-]+)+)"/g)) found.add(s[1] as string);
  }
  assert.ok(found.size > 150, `${found.size} actions lues`);
  for (const lang of ["fr", "ar"]) {
    const texts = JSON.parse(
      readFileSync(new URL(`../../../packages/i18n/src/${lang}.json`, import.meta.url), "utf8"),
    ) as Record<string, string>;
    const missing = [...found].filter(
      (a) => !texts[`audit.action.${a}`] || !texts[`audit.family.${a.split(".")[0]}`],
    );
    assert.deepEqual(missing, [], lang);
  }
  assert.equal(kindOf("quality.infection.list"), "read");
  assert.equal(kindOf("imaging.report"), "write");
  assert.equal(kindOf("inpatient.notes-read"), "read");
  assert.equal(kindOf("downtime.ward-print"), "export");
  assert.equal(kindOf("blood.unit.issue-vital"), "exceptional");
});
