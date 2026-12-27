import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { ROLES, type Role } from "../src/auth/permissions.ts";
import { addDays, localDate } from "../src/common/time.ts";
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

/** P5-02 : événements indésirables, mesures, infections et isolements. Tout est fictif. */
let db: TestDatabase;
let t: TestApp;
let call: Caller;
const Q = "/api/quality";
const today = localDate(new Date());
const tomorrow = addDays(today, 1);

before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
  await importCatalogs(call);
  await openCash(call);
});
after(async () => {
  await t.close();
  await db.drop();
});

type Res = Awaited<ReturnType<Caller>>;
type Method = "GET" | "POST" | "PUT";
const quality = (method: Method, path: string, body?: object) =>
  call("quality", method, `${Q}${path}`, body);
const nurse = (method: Method, path: string, body?: object) =>
  call("nurse", method, `${Q}${path}`, body);
const refused = (res: Res, status: number, code: string) => {
  assert.equal(res.status, status, res.raw);
  assert.equal(res.body.error.code, code);
};
const ok = (res: Res, status = 200) => {
  assert.equal(res.status, status, res.raw);
  return res.body;
};
const INCIDENT = {
  kind: "fall",
  severity: "minor",
  departmentCode: "HOSP",
  happenedOn: today,
  description: "Chute fictive au lever du lit",
};
const declare = async (over: object = {}, role: Role = "nurse", sub?: string) =>
  ok(await call(role, "POST", `${Q}/incidents`, { ...INCIDENT, ...over }, sub), 201) as {
    number: string;
  };
const idOf = async (number: string): Promise<string> =>
  (await db.owner.query("select id from quality.incidents where number = $1", [number])).rows[0].id;
const opened = async (over: object = {}) => idOf((await declare(over)).number);

async function member(user: string | null = null) {
  const res = await db.owner.query(
    `insert into staff.members (matricule, given_name, family_name, category, job_title, department_code, hired_on,
       user_id, created_by)
     values ($1, 'Agent', $2, 'nurse', 'Infirmier fictif', 'HOSP', '2020-01-01', $3, 'test') returning id`,
    [`T-${randomUUID().slice(0, 8)}`, `Fictif ${randomUUID().slice(0, 4)}`, user],
  );
  return res.rows[0].id as string;
}
let bed = 0;
async function stay(admitted = true) {
  const patient = await newPatient(call, "Qualite");
  const adm = await admitPatient(call, patient.id);
  const made = ok(
    await call("doctor", "POST", "/api/stays", {
      patientId: patient.id,
      encounterId: adm.encounter.id,
      items: [{ actCode: "HOSP-1J", quantity: 1 }],
    }),
    201,
  ) as { id: string; number: string };
  if (admitted) {
    bed += 1;
    const code = `QL-${bed}`;
    await db.owner.query(
      "insert into hosp.beds (code, ward, label) values ($1, 'Unité test', $1)",
      [code],
    );
    await db.owner.query(
      "update hosp.stays set status = 'admitted', bed_code = $2, admitted_at = now(), admitted_by = 'test' where id = $1",
      [made.id, code],
    );
  }
  return { ...made, patient };
}

test("droits : tout le monde déclare, seule la cellule qualité analyse, seuls les soignants notent une infection", async () => {
  const id = await opened();
  const s = await stay();
  for (const role of ROLES) {
    assert.equal((await call(role, "POST", `${Q}/incidents`, INCIDENT)).status, 201, role);
    assert.equal((await call(role, "GET", `${Q}/incidents/mine`)).status, 200, role);
    assert.equal((await call(role, "GET", `${Q}/actions/mine`)).status, 200, role);
    const seesNumbers = role === "quality" || role === "direction";
    const summary = await call(role, "GET", `${Q}/summary?from=${today}&to=${today}`);
    assert.equal(summary.status, seesNumbers ? 200 : 403, role);
    const careful = role === "doctor" || role === "nurse";
    assert.equal(
      (await call(role, "GET", `${Q}/stays/${s.id}/infections`)).status,
      careful || role === "quality" ? 200 : 403,
      role,
    );
    assert.equal(
      (await call(role, "GET", `${Q}/isolations`)).status,
      careful || role === "quality" ? 200 : 403,
      role,
    );
    if (!careful)
      refused(await call(role, "POST", `${Q}/stays/${s.id}/infections`, {}), 403, "forbidden");
    if (role === "quality") continue;
    const managed: [Method, string][] = [
      ["GET", "/incidents"],
      ["GET", "/incidents?format=csv"],
      ["GET", `/incidents/${id}`],
      ["GET", "/people"],
      ["GET", "/actions"],
      ["GET", "/infections"],
      ["POST", `/incidents/${id}/start`],
      ["POST", `/incidents/${id}/qualify`],
      ["POST", `/incidents/${id}/notes`],
      ["POST", `/incidents/${id}/close`],
      ["POST", `/incidents/${id}/reopen`],
      ["POST", `/incidents/${id}/actions`],
      ["PUT", `/actions/${id}`],
      ["POST", `/actions/${id}/cancel`],
    ];
    for (const [method, path] of managed)
      refused(
        await call(role, method, `${Q}${path}`, method === "GET" ? undefined : {}),
        403,
        "forbidden",
      );
    if (!careful)
      for (const [method, path] of [
        ["PUT", ""],
        ["POST", "/isolation"],
        ["POST", "/resolve"],
        ["POST", "/void"],
      ] as [Method, string][])
        refused(await call(role, method, `${Q}/infections/${id}${path}`, {}), 403, "forbidden");
  }
  for (const p of ["patient:read", "clinical:read", "lab:read"])
    assert.ok(!ok(await call("quality", "GET", "/api/me")).permissions.includes(p), p);
});

test("déclaration nommée : suivi par la personne, sans l'analyse ; saisies refusées", async () => {
  const patient = await newPatient(call, "Chute");
  const { number } = await declare({ patientId: patient.id, happenedAt: "07:30" }, "lab", "labo-1");
  assert.match(number, /^EI-\d{6}$/);
  const id = await idOf(number);
  const d = ok(await quality("GET", `/incidents/${id}`));
  assert.equal(d.anonymous, false);
  assert.equal(d.reportedBy, "user-lab");
  assert.equal(d.happenedAt, "07:30");
  assert.equal(d.patient.identifier, patient.identifier);
  ok(
    await quality("POST", `/incidents/${id}/close`, {
      outcome: "analysed",
      conclusion: "Conclusion réservée à la cellule",
      answer: "Merci, une barre a été posée",
    }),
  );
  const mine = ok(await call("lab", "GET", `${Q}/incidents/mine`, undefined, "labo-1")).incidents;
  assert.deepEqual([mine.length, mine[0].answer], [1, "Merci, une barre a été posée"]);
  assert.ok(!JSON.stringify(mine).includes("réservée"));
  assert.equal(
    ok(await call("lab", "GET", `${Q}/incidents/mine`, undefined, "labo-2")).incidents.length,
    0,
  );

  for (const over of [
    { kind: "inconnu" },
    { happenedOn: tomorrow },
    { happenedOn: "2026-02-31" },
    { happenedAt: "25:00" },
    { description: "abc" },
  ])
    refused(await nurse("POST", "/incidents", { ...INCIDENT, ...over }), 400, "validation_error");
  assert.equal(
    (await nurse("POST", "/incidents", { ...INCIDENT, departmentCode: "XX" })).status,
    404,
  );
  assert.equal(
    (await nurse("POST", "/incidents", { ...INCIDENT, patientId: randomUUID() })).status,
    404,
  );
});

test("déclaration anonyme : aucune trace de la personne, dans aucune table", async () => {
  const sub = "personne-a-proteger";
  // La personne s'est déjà connectée : son compte est connu, on cherche ce que la déclaration ajoute.
  ok(await call("nurse", "GET", "/api/me", undefined, sub));
  const traces = async (): Promise<string[]> => {
    const tables = await db.owner.query<{ t: string }>(
      `select format('%I.%I', table_schema, table_name) as t from information_schema.tables
        where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema') order by 1`,
    );
    const found: string[] = [];
    for (const { t: name } of tables.rows) {
      const hit = await db.owner.query(
        `select 1 from ${name} x where strpos(x::text, $1) > 0 limit 1`,
        [sub],
      );
      if (hit.rowCount) found.push(name);
    }
    return found;
  };
  const before = await traces();
  const token = randomUUID();
  const key = randomUUID();
  const send = async () =>
    t.app.inject({
      method: "POST",
      url: `${Q}/incidents/anonymous`,
      // Un poste mal réglé enverrait la clé : elle doit être ignorée.
      headers: {
        authorization: `Bearer ${await t.token(["nurse"], { sub })}`,
        "idempotency-key": key,
      },
      payload: { ...INCIDENT, token },
    });
  const answers = await Promise.all([send(), send(), send()]);
  const first = answers[0]?.json() as { number: string; code: string };
  for (const a of answers) {
    assert.equal(a.statusCode, 201, a.body);
    assert.deepEqual(a.json(), first, "un envoi répété rend la même déclaration");
  }
  assert.deepEqual(await traces(), before);
  assert.equal(
    (await db.owner.query("select 1 from requests.idempotency_keys where key = $1", [key]))
      .rowCount,
    0,
  );

  const id = await idOf(first.number);
  const lines = await db.owner.query(
    "select actor_id, actor_roles, request_id from audit.log where entity_id = $1",
    [id],
  );
  assert.equal(lines.rowCount, 1);
  assert.equal(lines.rows[0].actor_id, "anonyme");
  assert.deepEqual(lines.rows[0].actor_roles, []);
  assert.notEqual(lines.rows[0].request_id, answers[0]?.headers["x-request-id"]);
  const stored = await db.owner.query(
    "select i::text as line from quality.incidents i where id = $1",
    [id],
  );
  assert.ok(!stored.rows[0].line.includes(token) && !stored.rows[0].line.includes(first.code));

  const seen = ok(await quality("GET", `/incidents/${id}`));
  assert.deepEqual([seen.anonymous, seen.reportedBy], [true, null]);
  assert.equal(
    ok(await call("nurse", "GET", `${Q}/incidents/mine`, undefined, sub)).incidents.length,
    0,
  );
  // Le code suffit pour lire la réponse, depuis n'importe quel compte, en minuscules et sans tirets.
  ok(
    await quality("POST", `/incidents/${id}/close`, {
      outcome: "analysed",
      conclusion: "Analyse interne",
      answer: "Réponse lue avec le code",
    }),
  );
  const followed = ok(
    await call("reception", "POST", `${Q}/follow`, {
      code: first.code.toLowerCase().replaceAll("-", " "),
    }),
  );
  assert.deepEqual([followed.status, followed.answer], ["closed", "Réponse lue avec le code"]);
  assert.ok(!JSON.stringify(followed).includes("Analyse interne"));
  refused(await nurse("POST", "/follow", { code: "ZZZZ-ZZZZ-ZZZZ" }), 404, "unknown_code");
  refused(await nurse("POST", "/incidents/anonymous", INCIDENT), 400, "validation_error");
});

test("la même déclaration nommée, renvoyée après une coupure, n'est pas créée deux fois", async () => {
  const headers = {
    authorization: `Bearer ${await t.token(["nurse"])}`,
    "idempotency-key": randomUUID(),
  };
  const send = () =>
    t.app.inject({ method: "POST", url: `${Q}/incidents`, headers, payload: INCIDENT });
  const a = await send();
  const b = await send();
  assert.equal(a.statusCode, 201);
  assert.equal(a.json().number, b.json().number);
});

test("analyse : commencer, reclasser, noter, clore, rouvrir ; chaque refus a son code", async () => {
  const id = await opened();
  const d = ok(await quality("POST", `/incidents/${id}/start`));
  assert.equal(d.status, "analysing");
  refused(await quality("POST", `/incidents/${id}/start`), 409, "already_started");
  const same = { kind: "fall", severity: "minor", departmentCode: "HOSP", reason: "Même chose" };
  refused(await quality("POST", `/incidents/${id}/qualify`, same), 409, "nothing_changed");
  const q = ok(
    await quality("POST", `/incidents/${id}/qualify`, {
      ...same,
      severity: "serious",
      reason: "Fracture confirmée",
    }),
  );
  assert.equal(q.severity, "serious");
  ok(await quality("POST", `/incidents/${id}/notes`, { note: "Témoin entendu" }));
  refused(
    await quality("POST", `/incidents/${id}/reopen`, { reason: "Pas encore close" }),
    409,
    "not_closed",
  );
  const closing = { outcome: "analysed", conclusion: "Sol mouillé, sans panneau" };
  ok(await quality("POST", `/incidents/${id}/close`, closing));
  for (const [path, body] of [
    ["close", closing],
    ["start", {}],
    ["notes", { note: "Trop tard" }],
    ["qualify", { ...same, severity: "none" }],
    ["actions", { label: "Mesure tardive", ownerName: "Comité", dueOn: tomorrow }],
  ] as [string, object][])
    refused(await quality("POST", `/incidents/${id}/${path}`, body), 409, "incident_closed");
  const again = ok(await quality("POST", `/incidents/${id}/reopen`, { reason: "Nouveau témoin" }));
  assert.deepEqual([again.status, again.conclusion, again.closedAt], ["analysing", null, null]);
  assert.deepEqual(
    again.events.map((e: { kind: string }) => e.kind),
    ["started", "qualified", "note", "closed", "reopened"],
  );
  assert.equal(again.events[3].note, "Sol mouillé, sans panneau", "la conclusion reste lisible");
  assert.equal((await quality("GET", `/incidents/${randomUUID()}`)).status, 404);
});

test("mesures : responsable du registre ou nom libre, retard, fin par la personne chargée, clôture bloquée", async () => {
  const user = "inf-mesure";
  const owner = await member(user);
  const id = await opened({ description: "Détail que le responsable ne doit pas lire" });
  const measure = { label: "Poser une barre d'appui", ownerMemberId: owner, dueOn: tomorrow };
  const d = ok(await quality("POST", `/incidents/${id}/actions`, measure), 201);
  assert.equal(d.status, "analysing", "décider une mesure commence l'analyse");
  const a = d.actions[0];
  assert.match(a.ownerName, /^Agent Fictif/);

  refused(
    await quality("POST", `/incidents/${id}/actions`, { ...measure, dueOn: addDays(today, -1) }),
    400,
    "validation_error",
  );
  refused(
    await quality("POST", `/incidents/${id}/actions`, { ...measure, ownerMemberId: null }),
    400,
    "validation_error",
  );
  refused(
    await quality("POST", `/incidents/${id}/actions`, { ...measure, ownerMemberId: randomUUID() }),
    409,
    "owner_absent",
  );
  refused(
    await quality("POST", `/incidents/${id}/close`, {
      outcome: "analysed",
      conclusion: "Trop tôt pour clore",
    }),
    409,
    "actions_open",
  );

  // En retard : l'échéance passe.
  await db.owner.query("update quality.actions set due_on = $2 where id = $1", [
    a.id,
    addDays(today, -2),
  ]);
  const mine = ok(await call("nurse", "GET", `${Q}/actions/mine`, undefined, user)).actions;
  assert.equal(mine.length, 1);
  assert.equal(mine[0].late, true);
  assert.ok(!JSON.stringify(mine).includes("ne doit pas lire"));
  assert.ok(
    ok(await quality("GET", "/actions")).actions.some(
      (x: { id: string; late: boolean }) => x.id === a.id && x.late,
    ),
  );

  const result = { result: "Barre posée et essayée" };
  assert.equal(
    (await call("nurse", "POST", `${Q}/actions/${a.id}/done`, result, "autre-agent")).status,
    404,
    "la mesure d'un autre reste inconnue",
  );
  ok(await call("nurse", "POST", `${Q}/actions/${a.id}/done`, result, user));
  refused(await quality("POST", `/actions/${a.id}/done`, result), 409, "action_closed");

  const free = ok(
    await quality("POST", `/incidents/${id}/actions`, {
      label: "Revoir le contrat de nettoyage",
      ownerName: "Prestataire fictif",
      dueOn: tomorrow,
    }),
    201,
  ).actions.find((x: { doneOn: string | null }) => !x.doneOn);
  ok(
    await quality("PUT", `/actions/${free.id}`, {
      label: free.label,
      ownerName: "Autre prestataire",
      dueOn: addDays(today, 5),
    }),
  );
  ok(await quality("POST", `/actions/${free.id}/cancel`, { reason: "Contrat déjà revu" }));
  refused(
    await quality("POST", `/actions/${free.id}/cancel`, { reason: "Encore une fois" }),
    409,
    "action_closed",
  );
  ok(
    await quality("POST", `/incidents/${id}/close`, {
      outcome: "analysed",
      conclusion: "Mesures terminées",
    }),
  );
});

test("clôture et nouvelle mesure en même temps : jamais une déclaration close avec une mesure en cours", async () => {
  for (let k = 0; k < 5; k += 1) {
    const id = await opened();
    const [closing, adding] = await Promise.all([
      quality("POST", `/incidents/${id}/close`, {
        outcome: "not_retained",
        conclusion: "Rien à retenir",
      }),
      quality("POST", `/incidents/${id}/actions`, {
        label: "Mesure simultanée",
        ownerName: "Comité",
        dueOn: tomorrow,
      }),
    ]);
    assert.deepEqual(
      [closing.status, adding.status].sort((a, b) => a - b),
      closing.status === 200 ? [200, 409] : [201, 409],
    );
  }
});

test("registre et chiffres : filtres, fichier sans nom ni texte, direction sans détail", async () => {
  const patient = await newPatient(call, "Secret");
  const { number } = await declare({
    kind: "medication",
    severity: "critical",
    departmentCode: "LAB",
    patientId: patient.id,
    description: "Texte confidentiel fictif",
  });
  const list = ok(
    await quality("GET", "/incidents?kind=medication&department=LAB&severity=critical"),
  );
  assert.deepEqual(
    list.incidents.map((i: { number: string }) => i.number),
    [number],
  );
  assert.ok(!JSON.stringify(list).includes("confidentiel"));
  assert.equal(
    ok(await quality("GET", `/incidents?state=all&from=${tomorrow}&to=${tomorrow}`)).total,
    0,
  );
  const csv = await quality("GET", "/incidents?state=all&format=csv");
  assert.equal(csv.status, 200);
  assert.ok(csv.raw.includes(number) && csv.raw.includes("médicament"));
  for (const word of ["confidentiel", "Secret", "user-nurse"])
    assert.ok(!csv.raw.includes(word), word);

  const s = await call("direction", "GET", `${Q}/summary?from=${today}&to=${today}`);
  const counts = ok(s).incidents;
  assert.equal(counts.byKind.medication, 1);
  assert.equal(
    counts.total,
    Object.values(counts.bySeverity as Record<string, number>).reduce((n, x) => n + x, 0),
  );
  assert.ok(counts.closed >= 1 && counts.medianDaysToClose !== null);
  assert.ok(!/EI-|user-|Secret/.test(s.raw));
  refused(
    await call("direction", "GET", `${Q}/summary?from=${tomorrow}&to=${today}`),
    400,
    "validation_error",
  );
});

test("infection : notée dans le séjour, isolement visible au tableau des lits, corrigée, levée, terminée", async () => {
  const s = await stay();
  const base = `/stays/${s.id}/infections`;
  const input = { site: "urinary", detectedOn: today };
  const i = ok(await nurse("POST", base, { ...input, isolation: "contact" }), 201);
  assert.deepEqual([i.hospitalAcquired, i.isolation, i.inBed], [null, "contact", true]);
  const isolated = async () =>
    ok(await nurse("GET", "/isolations")).isolations.find(
      (x: { stayId: string }) => x.stayId === s.id,
    );
  assert.deepEqual(await isolated(), { stayId: s.id, kinds: ["contact"] });
  // Un second foyer, un autre isolement : les deux s'affichent.
  const other = ok(
    await nurse("POST", base, {
      site: "other",
      siteNote: "Site fictif",
      detectedOn: today,
      isolation: "air",
    }),
    201,
  );
  assert.deepEqual((await isolated()).kinds, ["air", "contact"]);
  ok(await nurse("POST", `/infections/${other.id}/void`, { reason: "Saisie par erreur" }));
  assert.deepEqual((await isolated()).kinds, ["contact"]);
  refused(await nurse("PUT", `/infections/${other.id}`, input), 409, "voided");

  refused(
    await nurse("POST", `/infections/${i.id}/isolation`, { isolation: "contact" }),
    409,
    "same_isolation",
  );
  refused(
    await nurse("POST", `/infections/${i.id}/isolation`, { isolation: null }),
    400,
    "validation_error",
  );
  const fixed = ok(
    await quality("PUT", `/infections/${i.id}`, {
      ...input,
      germ: "Germe fictif",
      hospitalAcquired: true,
    }),
  );
  assert.deepEqual([fixed.germ, fixed.hospitalAcquired], ["Germe fictif", true]);
  assert.equal(fixed.events.at(-1).note, "germ,hospitalAcquired");
  ok(
    await nurse("POST", `/infections/${i.id}/isolation`, {
      isolation: null,
      reason: "Prélèvement négatif",
    }),
  );
  assert.equal(await isolated(), undefined);
  ok(await nurse("POST", `/infections/${i.id}/isolation`, { isolation: "droplet" }));
  refused(
    await nurse("POST", `/infections/${i.id}/resolve`, { resolvedOn: addDays(today, -1) }),
    409,
    "date_order",
  );
  const done = ok(await nurse("POST", `/infections/${i.id}/resolve`, { resolvedOn: today }));
  assert.deepEqual([done.resolvedOn, done.isolation], [today, null]);
  assert.equal(await isolated(), undefined);
  refused(
    await nurse("POST", `/infections/${i.id}/resolve`, { resolvedOn: today }),
    409,
    "infection_resolved",
  );
  refused(
    await nurse("POST", `/infections/${i.id}/isolation`, { isolation: "air" }),
    409,
    "infection_resolved",
  );
});

test("infection : dates et séjour vérifiés ; sortie du patient ; lecture par la cellule qualité tracée", async () => {
  const waiting = await stay(false);
  const input = { site: "skin", detectedOn: today };
  refused(await nurse("POST", `/stays/${waiting.id}/infections`, input), 409, "stay_not_admitted");
  assert.equal((await nurse("POST", `/stays/${randomUUID()}/infections`, input)).status, 404);
  const s = await stay();
  const path = `/stays/${s.id}/infections`;
  refused(
    await nurse("POST", path, {
      ...input,
      detectedOn: addDays(today, -3),
      hospitalAcquired: true,
    }),
    409,
    "before_admission",
  );
  refused(await nurse("POST", path, { ...input, site: "other" }), 400, "validation_error");
  refused(await nurse("POST", path, { ...input, detectedOn: tomorrow }), 400, "validation_error");
  const i = ok(await nurse("POST", path, { ...input, isolation: "contact" }), 201);
  const current = async (state = "current") =>
    ok(await quality("GET", `/infections?state=${state}`)).infections.find(
      (x: { id: string }) => x.id === i.id,
    );
  assert.equal((await current()).patient.identifier, s.patient.identifier);
  await db.owner.query(
    "update hosp.stays set status = 'discharged', exited_at = now() where id = $1",
    [s.id],
  );
  assert.equal(await current(), undefined, "sorti : plus en cours");
  assert.equal((await current("all")).inBed, false);
  assert.ok(
    !ok(await nurse("GET", "/isolations")).isolations.some(
      (x: { stayId: string }) => x.stayId === s.id,
    ),
  );
  // Découverte après la sortie : elle se note encore sur le séjour.
  ok(await nurse("POST", path, { ...input, site: "surgical" }), 201);
  const log = await db.owner.query(
    "select detail::text as d from audit.log where action like 'quality.infection.%'",
  );
  assert.ok(log.rows.some((r) => /count/.test(r.d)));
  assert.ok(
    !log.rows.some((r) => /Germe fictif|urinary|surgical/.test(r.d)),
    "audit sans contenu médical",
  );
});

test("la base refuse de réécrire une déclaration, un journal ou une mesure terminée", async () => {
  const { number } = await declare();
  const id = await idOf(number);
  await assert.rejects(
    db.app.query("update quality.incidents set description = 'autre chose' where id = $1", [id]),
    /ne se réécrit pas/,
  );
  await assert.rejects(
    db.app.query("delete from quality.incidents where id = $1", [id]),
    /permission denied/,
  );
  await assert.rejects(
    db.owner.query("update quality.incident_events set note = 'x'"),
    /ne se modifie/,
  );
  await assert.rejects(
    db.owner.query("update quality.actions set label = 'x' where done_on is not null"),
    /plus modifiable/,
  );
  const words = await db.owner.query(
    "select detail::text as d from audit.log where action like 'quality.incident.%'",
  );
  assert.ok(!words.rows.some((r) => /confidentiel|Chute fictive|Témoin|Sol mouillé/.test(r.d)));
});
