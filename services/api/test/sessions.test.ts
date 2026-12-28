import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { can, ROLES, type Permission } from "../src/auth/permissions.ts";
import { addDays, formatLocal, isoWeekday, localDate } from "../src/common/time.ts";
import { programmeDays } from "../src/modules/sessions/programmes.ts";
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

let db: TestDatabase;
let t: TestApp;
let call: Caller;

const NIL = "00000000-0000-4000-8000-000000000000";
const today = (): string => localDate(new Date());
const inMinutes = (n: number): string => new Date(Date.now() + n * 60_000).toISOString();
const S = "/api/sessions";

before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
  await importCatalogs(call);
  const acts = await call(
    "admin",
    "POST",
    "/api/catalog/acts/import",
    `code,libelle_fr,libelle_ar,tarif_fdj,service,categorie,responsable,date_maj
NEPH-DIAL,Séance de dialyse,جلسة غسيل,15000,NEPH,autre,Responsable test,2026-11-01
ONCO-SEA,Séance d'hôpital de jour,جلسة,9000,ONCO,autre,Responsable test,2026-11-01
`,
  );
  assert.equal(acts.status, 200, acts.raw);
  if (acts.body.rejected.length > 0) {
    // Services absents du catalogue de base : créés, puis réimport.
    for (const [code, nameFr, nameAr] of [
      ["NEPH", "Néphrologie", "أمراض الكلى"],
      ["ONCO", "Cancérologie", "أورام"],
    ])
      await call("admin", "POST", "/api/catalog/departments", { code, nameFr, nameAr });
    const again = await call(
      "admin",
      "POST",
      "/api/catalog/acts/import",
      `code,libelle_fr,libelle_ar,tarif_fdj,service,categorie,responsable,date_maj
NEPH-DIAL,Séance de dialyse,جلسة غسيل,15000,NEPH,autre,Responsable test,2026-11-01
ONCO-SEA,Séance d'hôpital de jour,جلسة,9000,ONCO,autre,Responsable test,2026-11-01
`,
    );
    assert.equal(again.body.rejected.length, 0, again.raw);
  }
  await openCash(call);
});
after(async () => {
  await t.close();
  await db.drop();
});

let n = 0;
async function station(over: Record<string, unknown> = {}): Promise<string> {
  n += 1;
  const res = await call("nurse", "POST", `${S}/stations`, {
    kind: "dialysis",
    name: `Poste ${n}`,
    ...over,
  });
  assert.equal(res.status, 201, res.raw);
  return res.body.id;
}
const prescription = (patientId: string, over: Record<string, unknown> = {}) => ({
  patientId,
  kind: "dialysis",
  actCode: "NEPH-DIAL",
  indication: "Insuffisance rénale (cas fictif)",
  weekdays: [1, 3, 5],
  startTime: "07:30",
  durationMinutes: 240,
  startsOn: today(),
  ...over,
});
async function programme(over: Record<string, unknown> = {}, admitted = true) {
  const patient = await newPatient(call, "Seance");
  if (admitted) await admitPatient(call, patient.id);
  const res = await call("doctor", "POST", `${S}/programmes`, prescription(patient.id, over));
  assert.equal(res.status, 201, res.raw);
  return { id: res.body.id as string, patientId: patient.id, number: res.body.number as string };
}
async function pay(patientId: string): Promise<void> {
  const list = await call(
    "cashier",
    "GET",
    `/api/billing/invoices?status=pending&patientId=${patientId}`,
  );
  for (const inv of list.body.invoices) {
    const res = await call("cashier", "POST", `/api/billing/invoices/${inv.id}/pay`, {
      method: "cash",
      receivedAmount: 1_000_000,
    });
    assert.equal(res.status, 200, res.raw);
  }
  await t.dispatcher.drain();
}
async function paid(p: { id: string; patientId: string }, quantity: number): Promise<void> {
  const res = await call("nurse", "POST", `${S}/programmes/${p.id}/request`, { quantity });
  assert.equal(res.status, 200, res.raw);
  await t.dispatcher.drain();
  await pay(p.patientId);
}
const single = (id: string, stationId: string, startsAt: string, durationMinutes = 60) =>
  call("nurse", "POST", `${S}/programmes/${id}/sessions`, { stationId, startsAt, durationMinutes });
const act = (id: string, path: string, body: unknown = {}, role: "nurse" | "doctor" = "nurse") =>
  call(role, "POST", `${S}/${id}/${path}`, body);
/** Une séance placée maintenant (jamais à cheval sur minuit pour le contrôle du jour). */
async function now(p: { id: string }, stationId: string, minutes = 60): Promise<string> {
  const res = await single(p.id, stationId, new Date().toISOString(), minutes);
  assert.equal(res.status, 201, res.raw);
  return res.body.id;
}
const code = (res: { body: { error?: { code: string } } }) => res.body.error?.code;

test("droits : le médecin prescrit, l'infirmier fait, la direction ne lit que des nombres", async () => {
  const period = `from=${today()}&to=${today()}`;
  const routes: [Permission | "summary", "GET" | "POST" | "PUT", string][] = [
    ["session:read", "GET", `board?date=${today()}`],
    ["session:read", "GET", `register?${period}`],
    ["session:read", "GET", "programmes?status=active"],
    ["session:read", "GET", `programmes/${NIL}`],
    ["session:read", "GET", `patients/${NIL}`],
    ["session:read", "GET", NIL],
    ["summary", "GET", `summary?${period}`],
    ["session:plan", "POST", "stations"],
    ["session:plan", "PUT", `stations/${NIL}`],
    ["session:plan", "POST", `stations/${NIL}/status`],
    ["session:prescribe", "POST", "programmes"],
    ["session:prescribe", "PUT", `programmes/${NIL}`],
    ["session:prescribe", "POST", `programmes/${NIL}/end`],
    ...["plan", "clear", "request", "sessions"].map(
      (x) => ["session:plan", "POST", `programmes/${NIL}/${x}`] as [Permission, "POST", string],
    ),
    ...["move", "cancel", "absent", "reinstate", "notes"].map(
      (x) => ["session:plan", "POST", `${NIL}/${x}`] as [Permission, "POST", string],
    ),
    ...["start", "undo-start", "measures", "finish"].map(
      (x) => ["session:run", "POST", `${NIL}/${x}`] as [Permission, "POST", string],
    ),
  ];
  for (const role of ROLES)
    for (const [permission, method, url] of routes) {
      const allowed =
        permission === "summary"
          ? can([role], "session:read") || role === "direction"
          : can([role], permission);
      const res = await call(role, method, `${S}/${url}`, method === "GET" ? undefined : {});
      assert.equal(res.status === 403, !allowed, `${role} ${method} ${url} : ${res.status}`);
      assert.ok(res.status < 500, res.raw);
    }
});

test("jours du programme : semaines alternées comptées depuis la première, début respecté", () => {
  const p = { weekdays: [2, 4], every_weeks: 3, starts_on: "2027-01-06" }; // mercredi
  assert.deepEqual(programmeDays(p, "2027-01-01", "2027-02-20"), [
    "2027-01-07",
    "2027-01-26",
    "2027-01-28",
    "2027-02-16",
    "2027-02-18",
  ]);
  assert.deepEqual(programmeDays({ ...p, every_weeks: 1 }, "2027-01-12", "2027-01-14"), [
    "2027-01-12",
    "2027-01-14",
  ]);
});

test("programme : un seul par type, acte de séance seulement, poids visé réservé à la dialyse", async () => {
  const p = await programme({ targetWeight: 62.5 });
  const again = await call("doctor", "POST", `${S}/programmes`, prescription(p.patientId));
  assert.equal(code(again), "programme_exists", again.raw);
  const other = await call(
    "doctor",
    "POST",
    `${S}/programmes`,
    prescription(p.patientId, { kind: "chemotherapy", actCode: "ONCO-SEA" }),
  );
  assert.equal(other.status, 201, other.raw);
  const patient = await newPatient(call);
  for (const [over, status] of [
    [{ actCode: "LAB-GLY" }, 400],
    [{ actCode: "INCONNU" }, 404],
    [{ kind: "chemotherapy", targetWeight: 60 }, 400],
    [{ weekdays: [] }, 400],
    [{ weekdays: [8] }, 400],
    [{ startTime: "25:00" }, 400],
    [{ targetWeight: 60.55 }, 400],
    [{ stationId: NIL }, 404],
    [{ dose: "100 mg" }, 400],
  ] as const) {
    const res = await call("doctor", "POST", `${S}/programmes`, prescription(patient.id, over));
    assert.equal(res.status, status, `${JSON.stringify(over)} ${res.raw}`);
  }
  const change = (body: Record<string, unknown>) => {
    const rhythm: Record<string, unknown> = prescription(patient.id);
    for (const fixed of ["patientId", "kind", "startsOn"]) delete rhythm[fixed];
    return call("doctor", "PUT", `${S}/programmes/${p.id}`, { ...rhythm, ...body });
  };
  assert.equal((await change({})).status, 400, "motif obligatoire");
  const updated = await change({ weekdays: [6, 2], targetWeight: 61, reason: "Poids revu" });
  assert.deepEqual(updated.body.weekdays, [2, 6], updated.raw);
  assert.equal(updated.body.targetWeight, 61);
  assert.match(
    updated.body.log[0].note,
    /Poids revu · 1,3,5\/1 07:30 240 → 2,6\/1 .* 62\.5 → 61 kg/,
  );
});

test("dix demandes simultanées du même créneau : une seule séance ; la base refuse aussi", async () => {
  const st = await station();
  const people = await Promise.all(Array.from({ length: 10 }, () => programme({}, false)));
  const at = `${addDays(today(), 3)}T08:00:00+03:00`;
  const results = await Promise.all(people.map((p) => single(p.id, st, at, 240)));
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  for (const r of results.filter((x) => x.status !== 201)) {
    assert.equal(r.status, 409, r.raw);
    assert.equal(code(r), "station_busy");
  }
  // Fin de l'une, début de l'autre à la même minute : permis.
  assert.equal(
    (await single(people[0]!.id, st, `${addDays(today(), 3)}T12:00:00+03:00`)).status,
    201,
  );
  const row = results.find((r) => r.status === 201)!.body;
  await assert.rejects(
    db.app.query(
      `insert into sessions.sessions (number, programme_id, patient_id, act_code, station_id, starts_at, ends_at, created_by)
       select 'X', id, gen_random_uuid(), act_code, $2, $3, $4, 'x' from sessions.programmes where id = $1`,
      [row.programmeId, st, row.startsAt, row.endsAt],
    ),
    /sessions_station_free/,
  );
});

test("placer une période : autre poste si besoin, jours impossibles dits, une séance déplacée ne laisse pas de trou", async () => {
  await db.app.query("update sessions.stations set status = 'retired', status_reason = 'essai'");
  const from = addDays(today(), 1);
  const to = addDays(today(), 14);
  const every = [isoWeekday(from), isoWeekday(addDays(from, 2))];
  const a = await programme({ weekdays: every });
  const none = await call("nurse", "POST", `${S}/programmes/${a.id}/plan`, { from, to });
  assert.equal(code(none), "no_station", none.raw);
  const [one, two] = [await station(), await station()];
  const plan = (id: string) => call("nurse", "POST", `${S}/programmes/${id}/plan`, { from, to });
  const first = await plan(a.id);
  assert.equal(first.body.planned.length, 4, first.raw);
  assert.deepEqual(first.body.skipped, []);
  const b = await programme({ weekdays: every, stationId: one });
  assert.equal((await plan(b.id)).body.planned.length, 4);
  const detail = await call("nurse", "GET", `${S}/programmes/${b.id}`);
  assert.ok(detail.body.sessions.every((s: { station: { id: string } }) => s.station.id === two));
  const c = await programme({ weekdays: every });
  const full = await plan(c.id);
  assert.equal(full.body.planned.length, 0);
  assert.ok(
    full.body.skipped.every((s: { reason: string }) => s.reason === "full"),
    full.raw,
  );
  // Déplacée d'un jour, puis période replacée : rien de plus.
  const moved = detail.body.sessions.at(-1);
  const res = await act(moved.id, "move", {
    stationId: one,
    startsAt: `${addDays(formatLocal(new Date(moved.startsAt)).date, 1)}T14:00:00+03:00`,
    reason: "Jour férié",
  });
  assert.equal(res.status, 200, res.raw);
  assert.match(res.body.log[0].note, /→ .* · Jour férié/);
  const again = await plan(b.id);
  assert.equal(again.body.planned.length, 0, again.raw);
  assert.ok(again.body.skipped.every((s: { reason: string }) => s.reason === "already"));
  // Tout annuler, puis replacer : possible.
  const cleared = await call("nurse", "POST", `${S}/programmes/${b.id}/clear`, {
    reason: "Nouveau rythme",
  });
  assert.equal(cleared.body.cancelled, 4, cleared.raw);
  assert.equal((await plan(b.id)).body.planned.length, 4);
  const long = await call("nurse", "POST", `${S}/programmes/${b.id}/plan`, {
    from,
    to: addDays(from, 200),
  });
  assert.equal(long.status, 400);
});

test("pas de séance sans paiement ; une unité par séance ; le ticket se termine avec la dernière", async () => {
  const st = await station();
  const p = await programme();
  const first = await now(p, st, 15);
  const refused = await act(first, "start");
  assert.equal(code(refused), "payment_required", refused.raw);
  const asked = await call("nurse", "POST", `${S}/programmes/${p.id}/request`, { quantity: 2 });
  assert.equal(asked.status, 200, asked.raw);
  await t.dispatcher.drain();
  const waiting = await act(first, "start");
  assert.match(waiting.body.error.message, /pas encore payées/);
  await pay(p.patientId);
  const board = await call("nurse", "GET", `${S}/board?date=${today()}`);
  const line = board.body.sessions.find((s: { id: string }) => s.id === first);
  assert.equal(line.paid, true, board.raw);
  assert.equal(line.report, undefined);

  const started = await act(first, "start", { weightBefore: 64.2 });
  assert.equal(started.status, 200, started.raw);
  assert.equal(started.body.unitsLeft, 1);
  assert.equal(code(await act(first, "start")), "wrong_status");
  // Le ticket ne se termine pas à la main tant qu'il reste des séances payées.
  const tickets = await call("nurse", "GET", "/api/department-tickets?department=NEPH");
  const ticket = tickets.body.tickets.find(
    (x: { patient: { id: string } }) => x.patient.id === p.patientId,
  );
  assert.equal(ticket.status, "in_progress");
  const manual = await call("nurse", "POST", `/api/department-tickets/${ticket.id}/complete`, {});
  assert.equal(code(manual), "sessions_left", manual.raw);
  assert.equal(manual.body.error.details.left, 2);

  // Mesures : bornes de saisie, deux chiffres de tension, jamais modifiées.
  assert.equal((await act(first, "measures", {})).status, 400);
  assert.equal((await act(first, "measures", { systolic: 120 })).status, 400);
  assert.equal((await act(first, "measures", { systolic: 80, diastolic: 120 })).status, 400);
  assert.equal((await act(first, "measures", { at: inMinutes(-60), pulse: 80 })).status, 400);
  const measured = await act(first, "measures", { systolic: 130, diastolic: 80, pulse: 76 });
  assert.equal(measured.body.measures.length, 1, measured.raw);
  await assert.rejects(db.app.query("update sessions.measures set pulse = 1"), /denied|refus/);

  assert.equal((await act(first, "finish", {})).status, 400, "compte rendu obligatoire");
  const done = await act(first, "finish", { weightAfter: 62, report: "Séance bien supportée." });
  assert.equal(done.status, 200, done.raw);
  assert.equal(done.body.weightAfter, 62);
  await assert.rejects(
    db.app.query("update sessions.sessions set report = 'autre' where id = $1", [first]),
    /close/,
  );
  // Une remarque s'ajoute ensuite, le compte rendu ne change pas.
  const noted = await act(first, "notes", { note: "Rappel du patient" }, "doctor");
  assert.equal(noted.body.report, "Séance bien supportée.");

  const second = await now(p, st, 15);
  assert.equal((await act(second, "start")).status, 200);
  const last = await act(second, "finish", {
    report: "Arrêtée plus tôt.",
    interruptReason: "Demande du patient",
  });
  assert.equal(last.body.interruptReason, "Demande du patient", last.raw);
  const after = await call(
    "nurse",
    "GET",
    "/api/department-tickets?department=NEPH&status=completed",
  );
  assert.ok(
    after.body.tickets.some((x: { id: string }) => x.id === ticket.id),
    after.raw,
  );
  const third = await now(p, st, 15);
  assert.equal(code(await act(third, "start")), "payment_required");
});

test("deux démarrages simultanés pour une seule séance payée : un seul passe", async () => {
  const [a, b] = [await station(), await station({ kind: "chemotherapy" })];
  const p = await programme();
  await paid(p, 1);
  const chemo = await call(
    "doctor",
    "POST",
    `${S}/programmes`,
    prescription(p.patientId, { kind: "chemotherapy" }),
  );
  assert.equal(chemo.status, 201, chemo.raw);
  const one = await now(p, a, 15);
  const later = await single(chemo.body.id, b, inMinutes(16), 15);
  if (localDate(new Date(Date.now() + 16 * 60_000)) !== today()) return; // minuit : rien à comparer
  assert.equal(later.status, 201, later.raw);
  const results = await Promise.all([act(one, "start"), act(later.body.id, "start")]);
  assert.deepEqual(
    results.map((r) => r.status).sort(),
    [200, 409],
    results.map((r) => r.raw).join(),
  );
});

test("démarrée par erreur, absent puis venu, avoir après le début : l'unité payée suit", async () => {
  const st = await station();
  const p = await programme();
  await paid(p, 3);
  const id = await now(p, st, 30);
  await act(id, "start", { weightBefore: 70 });
  const undone = await act(id, "undo-start", { reason: "Mauvais patient" });
  assert.equal(undone.body.status, "planned", undone.raw);
  assert.equal(undone.body.unitsLeft, 3);
  assert.equal(undone.body.weightBefore, null);
  const soon = await single(p.id, st, inMinutes(40), 15);
  if (soon.status === 201 && localDate(new Date(soon.body.startsAt)) === today())
    assert.equal(code(await act(soon.body.id, "absent", { reason: "Pas venu" })), "not_yet");
  const absent = await act(id, "absent", { reason: "Pas venu, pas joint" });
  assert.equal(absent.body.status, "absent", absent.raw);
  // Le créneau est pris entre-temps : pas de retour possible, sinon oui.
  const other = await programme();
  const taken = await now(other, st, 20);
  assert.equal(code(await act(id, "reinstate")), "station_busy");
  await act(taken, "cancel", { reason: "Libère le poste" });
  assert.equal((await act(id, "reinstate")).body.status, "planned");
  assert.equal((await act(id, "start")).status, 200);
  await act(id, "finish", { report: "Fait." });

  // Remboursé après la première : les deux autres ne se consomment plus.
  const invoices = await call("cashier", "GET", `/api/billing/invoices?patientId=${p.patientId}`);
  const invoice = invoices.body.invoices.find((i: { total: number }) => i.total === 45_000);
  const credit = await call("cashier", "POST", `/api/billing/invoices/${invoice.id}/credit-note`, {
    reason: "Départ du patient",
  });
  assert.ok(credit.status < 300, credit.raw);
  await t.dispatcher.drain();
  const detail = await call("nurse", "GET", `${S}/programmes/${p.id}`);
  assert.equal(detail.body.unitsLeft, 0, detail.raw);
  assert.equal(detail.body.orders[0].refunded, true);
});

test("postes : panne, déplacement en cours de séance, retrait refusé tant qu'une séance y est placée", async () => {
  const [a, b] = [await station({ name: "Panne A" }), await station({ name: "Panne B" })];
  const chemo = await station({ kind: "chemotherapy", name: "Fauteuil" });
  assert.equal(
    (await call("nurse", "POST", `${S}/stations`, { kind: "dialysis", name: "panne a" })).status,
    409,
  );
  const p = await programme();
  await paid(p, 1);
  const id = await now(p, a);
  const status = (st: string, s: string) =>
    call("nurse", "POST", `${S}/stations/${st}/status`, { status: s, reason: "Fuite d'eau" });
  assert.equal(code(await status(a, "retired")), "station_planned");
  const down = await status(a, "out_of_service");
  assert.equal(down.body.toMove, 1, down.raw);
  assert.equal(code(await act(id, "start")), "station_unavailable");
  assert.equal((await status(a, "in_service")).status, 200);
  assert.equal((await act(id, "start")).status, 200);
  assert.equal(code(await status(a, "out_of_service")), "session_running");
  const reason = "Machine en alarme";
  assert.equal(code(await act(id, "move", { stationId: chemo, reason })), "station_kind");
  assert.equal(code(await act(id, "move", { stationId: a, reason })), "nothing_changed");
  assert.equal(
    code(await act(id, "move", { stationId: b, startsAt: inMinutes(5), reason })),
    "already_started",
  );
  const moved = await act(id, "move", { stationId: b, reason });
  assert.equal(moved.body.station.name, "Panne B", moved.raw);
  assert.equal((await status(a, "retired")).status, 200);
  assert.equal(
    code(await call("doctor", "POST", `${S}/programmes/${p.id}/end`, { reason: "Transféré" })),
    "session_running",
  );
  await act(id, "finish", { report: "Fait." });
  // Programme terminé : les séances à venir s'annulent, le patient peut en avoir un autre.
  const next = await single(p.id, b, `${addDays(today(), 2)}T08:00:00+03:00`);
  const ended = await call("doctor", "POST", `${S}/programmes/${p.id}/end`, {
    reason: "Transféré",
  });
  assert.equal(ended.body.status, "ended", ended.raw);
  assert.equal((await call("nurse", "GET", `${S}/${next.body.id}`)).body.status, "cancelled");
  assert.equal(code(await single(p.id, b, inMinutes(300))), "programme_ended");
  const again = await call("doctor", "POST", `${S}/programmes`, prescription(p.patientId));
  assert.equal(again.status, 201, again.raw);
});

test("autre jour, sans admission, jour passé : refus expliqués", async () => {
  const st = await station();
  const p = await programme({}, false);
  const none = await call("nurse", "POST", `${S}/programmes/${p.id}/request`, { quantity: 1 });
  assert.equal(code(none), "no_open_encounter", none.raw);
  const past = await single(p.id, st, `${addDays(today(), -2)}T08:00:00+03:00`);
  assert.equal(code(past), "past_day");
  const later = await single(p.id, st, `${addDays(today(), 2)}T08:00:00+03:00`);
  assert.equal(code(await act(later.body.id, "start")), "other_day");
});

test("dossiers fusionnés en cours de programme : séances, paiement et historique suivent le dossier gardé", async () => {
  const st = await station();
  const p = await programme();
  await paid(p, 1);
  const kept = await newPatient(call, "Garde");
  const merged = await call("admin", "POST", "/api/patients/merge", {
    mergedId: p.patientId,
    survivorId: kept.id,
    reason: "Même personne (essai)",
  });
  assert.ok(merged.status < 300, merged.raw);
  const other = await call("doctor", "POST", `${S}/programmes`, prescription(kept.id));
  assert.equal(code(other), "programme_exists", other.raw);
  const id = await now(p, st, 15);
  const started = await act(id, "start");
  assert.equal(started.status, 200, started.raw);
  assert.equal(started.body.patient.id, kept.id);
  assert.equal((await act(id, "finish", { report: "Fait." })).status, 200);
  const file = await call("doctor", "GET", `${S}/patients/${kept.id}`);
  assert.equal(file.body.programmes.length, 1, file.raw);
  assert.equal(file.body.sessions.length, 1);
});

test("urgence vitale : la séance commence avant le paiement, avec la justification du médecin", async () => {
  const st = await station();
  const patient = await newPatient(call, "Urgent");
  const { encounter } = await admitPatient(call, patient.id);
  const res = await call("doctor", "POST", `${S}/programmes`, prescription(patient.id));
  const order = await call("doctor", "POST", "/api/service-orders", {
    patientId: patient.id,
    encounterId: encounter.id,
    items: [{ actCode: "NEPH-DIAL", quantity: 1 }],
    emergency: { justification: "Urgence vitale fictive pour l'essai" },
  });
  assert.equal(order.status, 201, order.raw);
  await t.dispatcher.drain();
  const id = await now({ id: res.body.id }, st);
  const started = await act(id, "start");
  assert.equal(started.status, 200, started.raw);
});

test("stock : chaque séance prélève sa recette le jour même, une seule fois", async () => {
  const st = await station();
  const p = await programme();
  await paid(p, 2);
  const skipped = async (): Promise<number> =>
    (
      await db.app.query<{ n: number }>(
        "select count(*)::int as n from stock.act_recipes where act_code = 'NEPH-DIAL'",
      )
    ).rows[0]!.n;
  if ((await skipped()) === 0) {
    const item = await call(
      "storekeeper",
      "POST",
      "/api/stock/items/import",
      `code,libelle_fr,libelle_ar,famille,unite,responsable,date_maj
KIT-DIAL,Kit de séance fictif,طقم جلسة,consommable,kit,Magasinier test,2026-11-01
`,
    );
    assert.equal(item.body.rejected.length, 0, item.raw);
    const recipe = await call("storekeeper", "PUT", "/api/stock/recipes/NEPH-DIAL", {
      items: [{ itemCode: "KIT-DIAL", quantity: 1 }],
      responsible: "Magasinier test",
      updatedOn: "2026-11-01",
    });
    assert.ok(recipe.status < 300, recipe.raw);
  }
  const traces = async (): Promise<number> =>
    (
      await db.app.query<{ n: number }>(
        `select coalesce(sum((detail->>'times')::int), 0)::int as n from audit.log
          where action = 'stock.consume-act' and entity_id = 'NEPH-DIAL' and patient_id = $1`,
        [p.patientId],
      )
    ).rows[0]!.n;
  for (const expected of [1, 2]) {
    const id = await now(p, st, 15);
    await act(id, "start");
    assert.equal((await act(id, "finish", { report: "Fait." })).status, 200);
    await t.dispatcher.drain();
    assert.equal(
      await traces(),
      expected,
      "une consommation par séance, aucune à la fin du ticket",
    );
  }
});

test("dossier, registre, résumé : aucun nom dans le fichier ni pour la direction ; lectures tracées", async () => {
  const st = await station({ name: "Registre" });
  const p = await programme();
  await now(p, st, 15);
  // À venir : dans la ligne du programme, pas parmi les séances passées.
  await single(p.id, st, `${addDays(today(), 5)}T08:00:00+03:00`);
  const file = await call("doctor", "GET", `${S}/patients/${p.patientId}`);
  assert.equal(file.body.programmes.length, 1, file.raw);
  assert.equal(file.body.sessions.length, 1);
  assert.ok(file.body.programmes[0].nextAt);
  const period = `from=${today()}&to=${today()}`;
  const csv = await call("nurse", "GET", `${S}/register?${period}&format=csv`);
  assert.match(csv.raw, /^numero,type,poste/);
  assert.match(csv.raw, /dialyse,Registre/);
  assert.doesNotMatch(csv.raw, /Seance|Séance bien/);
  const summary = await call("direction", "GET", `${S}/summary?${period}`);
  assert.deepEqual(
    summary.body.kinds.map((k: { kind: string }) => k.kind),
    ["dialysis", "chemotherapy"],
  );
  assert.ok(summary.body.kinds[0].done >= 3, summary.raw);
  assert.doesNotMatch(summary.raw, /Seance/);
  await call("nurse", "GET", `${S}/programmes/${p.id}`);
  const trace = await db.app.query<{ action: string }>(
    "select distinct action from audit.log where patient_id = $1 and action like 'sessions.%'",
    [p.patientId],
  );
  const actions = trace.rows.map((r) => r.action);
  for (const a of [
    "sessions.programme.create",
    "sessions.patient.read",
    "sessions.programme.read",
    "sessions.session.plan",
  ])
    assert.ok(actions.includes(a), a);
});

test("décès : programme arrêté, séances à venir annulées, séance en cours laissée à l'infirmier", async () => {
  const p = await programme();
  await paid(p, 2);
  const running = await now(p, await station());
  assert.equal((await act(running, "start")).status, 200);
  const later = await single(p.id, await station(), inMinutes(3 * 24 * 60));
  assert.equal(later.status, 201, later.raw);
  const death = await call("doctor", "POST", "/api/deaths", {
    patientId: p.patientId,
    diedAt: new Date().toISOString(),
    place: "ward",
    medicoLegal: false,
  });
  assert.equal(death.status, 201, death.raw);
  assert.equal(code(await act(later.body.id, "start")), "other_day");
  await t.dispatcher.drain();
  const seen = await call("nurse", "GET", `${S}/programmes/${p.id}`);
  assert.deepEqual(
    [seen.body.status, seen.body.endReason],
    ["ended", "Décès du patient"],
    seen.raw,
  );
  assert.equal((await call("nurse", "GET", `${S}/${later.body.id}`)).body.status, "cancelled");
  assert.equal((await call("nurse", "GET", `${S}/${running}`)).body.status, "in_progress");
});
