import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { ROLES } from "../src/auth/permissions.ts";
import { localToUtc } from "../src/common/time.ts";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import { importCatalogs, makeCaller, newPatient, type Caller } from "./support/scenario.ts";

let db: TestDatabase;
let t: TestApp;
let call: Caller;
const DR = "dr-revoir";
const OTHER = "dr-ailleurs";
const day = (n: number) =>
  new Date(Date.now() + 3 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const slot = (n: number, time: string) => localToUtc(day(n), time).toISOString();

before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
  await importCatalogs(call);
  for (const [id, department] of [
    [DR, "CONS"],
    [OTHER, "MAT"],
  ] as const) {
    await call("admin", "PUT", `/api/schedule/practitioners/${id}`, {
      displayName: id,
      departmentCode: department,
    });
    const rules = await call("admin", "PUT", `/api/schedule/practitioners/${id}/availability`, {
      rules: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
        weekday,
        start: "08:00",
        end: "12:00",
        slotMinutes: 30,
      })),
    });
    assert.equal(rules.status, 200, rules.raw);
  }
});
after(async () => {
  await t.close();
  await db.drop();
});

const ask = (patientId: string, over: Record<string, unknown> = {}, sub = DR) =>
  call(
    "doctor",
    "POST",
    "/api/follow-ups",
    { patientId, departmentCode: "CONS", earliest: day(1), latest: day(20), ...over },
    sub,
  );
const book = (id: string, startsAt: string, practitionerId = DR) =>
  call("reception", "POST", `/api/follow-ups/${id}/book`, { practitionerId, startsAt });
const mine = async (patientId: string, sub = DR) =>
  (await call("doctor", "GET", "/api/follow-ups?mine=true", undefined, sub)).body.followUps.filter(
    (f: { patientId: string }) => f.patientId === patientId,
  );
const toPlan = async (patientId: string) =>
  (await call("reception", "GET", "/api/follow-ups?department=CONS")).body.followUps.filter(
    (f: { patientId: string }) => f.patientId === patientId,
  );
const code = (r: { body: { error: { code: string } } }) => r.body.error.code;

test("le médecin demande, la réception planifie, le médecin voit la date", async () => {
  const p = await newPatient(call, "Revoir");
  const req = await ask(p.id, { practitionerId: DR, note: "Venir à jeun" });
  assert.equal(req.status, 201, req.raw);
  assert.deepEqual(
    [req.body.status, req.body.overdue, req.body.appointment],
    ["open", false, null],
  );
  const [seen] = await toPlan(p.id);
  assert.equal(seen.note, "Venir à jeun");
  assert.equal(seen.patient.identifier, p.identifier);

  const at = slot(3, "08:00");
  const done = await book(req.body.id, at);
  assert.equal(done.status, 201, done.raw);
  assert.equal(done.body.status, "booked");
  assert.equal((await toPlan(p.id)).length, 0);
  const [view] = await mine(p.id);
  assert.deepEqual([view.status, view.appointment.startsAt], ["booked", at]);
  assert.equal((await mine(p.id, OTHER)).length, 0, "chacun ne suit que ses demandes");
  const appts = (await call("reception", "GET", `/api/appointments?patientId=${p.id}`)).body
    .appointments;
  assert.deepEqual([appts.length, appts[0].reason], [1, "Venir à jeun"]);
  assert.equal(code(await book(req.body.id, slot(3, "09:00"))), "follow_up_closed");
  const audit = await db.owner.query<{ action: string; detail: unknown }>(
    "select action, detail from audit.log where entity_type = 'follow_up' and patient_id = $1 order by id",
    [p.id],
  );
  assert.deepEqual(
    audit.rows.map((r) => r.action),
    ["follow-up.request", "follow-up.book"],
  );
  assert.equal(
    JSON.stringify(audit.rows).includes("jeun"),
    false,
    "pas de texte libre dans l'audit",
  );
});

test("rendez-vous reporté : la demande suit ; annulé : elle redevient à planifier", async () => {
  const p = await newPatient(call, "Reporte");
  const { id } = (await ask(p.id)).body;
  await book(id, slot(4, "08:00"));
  const first = (await call("reception", "GET", `/api/appointments?patientId=${p.id}`)).body
    .appointments[0];
  const moved = await call("reception", "POST", `/api/appointments/${first.id}/reschedule`, {
    startsAt: slot(5, "08:30"),
  });
  assert.equal(moved.status, 200, moved.raw);
  const [after] = await mine(p.id);
  assert.deepEqual([after.status, after.appointment.startsAt], ["booked", slot(5, "08:30")]);

  const cancelled = await call(
    "reception",
    "POST",
    `/api/appointments/${moved.body.appointment.id}/cancel`,
    { reason: "Patient empêché" },
  );
  assert.equal(cancelled.status, 200, cancelled.raw);
  assert.deepEqual([(await mine(p.id))[0].status, (await toPlan(p.id)).length], ["open", 1]);
  assert.equal((await book(id, slot(6, "08:00"))).status, 201, "replanifiée");
});

test("créneau pris ou autre service : refusé, la demande reste à planifier", async () => {
  const [a, b] = [await newPatient(call, "Un"), await newPatient(call, "Deux")];
  const first = (await ask(a.id)).body.id;
  const second = (await ask(b.id)).body.id;
  const at = slot(7, "10:00");
  const both = await Promise.all([book(first, at), book(second, at)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  assert.equal(code(both.find((r) => r.status === 409) as never), "slot_taken");
  assert.equal((await toPlan(a.id)).length + (await toPlan(b.id)).length, 1);

  const c = await newPatient(call, "Trois");
  const third = (await ask(c.id)).body.id;
  assert.equal(code(await book(third, slot(7, "11:00"), OTHER)), "wrong_department");
  assert.equal((await toPlan(c.id)).length, 1);
  const twice = await Promise.all([book(third, slot(8, "08:00")), book(third, slot(8, "09:00"))]);
  assert.deepEqual(twice.map((r) => r.status).sort(), [201, 409], "deux agents, un rendez-vous");
});

test("clôture sans rendez-vous : le motif revient au médecin", async () => {
  const p = await newPatient(call, "Refus");
  const { id } = (await ask(p.id)).body;
  const cancel = (reason: string) =>
    call("reception", "POST", `/api/follow-ups/${id}/cancel`, { reason });
  assert.equal((await cancel(" ")).status, 400);
  assert.equal((await cancel("Patient injoignable")).status, 200);
  const [seen] = await mine(p.id);
  assert.deepEqual([seen.status, seen.closeReason], ["cancelled", "Patient injoignable"]);
  assert.equal(code(await cancel("encore")), "follow_up_closed");
});

test("demandes refusées : dates, doublon, service, praticien ; retard signalé", async () => {
  const p = await newPatient(call, "Bornes");
  assert.equal(code(await ask(p.id, { earliest: day(9), latest: day(2) })), "bad_dates");
  assert.equal(code(await ask(p.id, { earliest: day(-9), latest: day(-2) })), "past_dates");
  assert.equal(code(await ask(p.id, { practitionerId: OTHER })), "wrong_department");
  assert.equal((await ask(p.id, { departmentCode: "NOPE" })).status, 404);
  assert.equal((await ask(p.id, { practitionerId: "inconnu" })).status, 404);
  assert.equal((await ask("00000000-0000-4000-8000-000000000000")).status, 404);
  assert.equal((await ask(p.id, { note: "x".repeat(301) })).status, 400);
  const pair = await Promise.all([ask(p.id), ask(p.id)]);
  assert.deepEqual(pair.map((r) => r.status).sort(), [201, 409]);
  assert.equal(code(pair.find((r) => r.status === 409) as never), "follow_up_exists");
  assert.equal((await ask(p.id, { departmentCode: "MAT" })).status, 201, "autre service");
  await db.owner.query(
    "update appointments.follow_ups set earliest = $2, latest = $2 where patient_id = $1",
    [p.id, day(-1)],
  );
  assert.equal((await toPlan(p.id))[0].overdue, true);
  const nowhere = "/api/follow-ups/00000000-0000-4000-8000-000000000000";
  assert.equal(
    (await call("reception", "POST", `${nowhere}/cancel`, { reason: "essai" })).status,
    404,
  );
});

test("droits : seul le médecin demande ; réception et médecin planifient", async () => {
  const p = await newPatient(call, "Droits");
  const nowhere = "/api/follow-ups/00000000-0000-4000-8000-000000000000";
  for (const role of ROLES) {
    const body = { patientId: p.id, departmentCode: "CONS", earliest: day(1), latest: day(9) };
    const asked = await call(role, "POST", "/api/follow-ups", body);
    assert.equal(asked.status, role === "doctor" ? 201 : 403, `${role} demande`);
    const plans = role === "doctor" || role === "reception";
    for (const [path, payload] of [
      ["book", { practitionerId: DR, startsAt: slot(9, "08:00") }],
      ["cancel", { reason: "essai" }],
    ] as const)
      assert.equal(
        (await call(role, "POST", `${nowhere}/${path}`, payload)).status,
        plans ? 404 : 403,
        `${role} ${path}`,
      );
  }
  for (const role of ["cashier", "nurse", "lab", "pharmacy", "direction"] as const)
    assert.equal((await call(role, "GET", "/api/follow-ups")).status, 403, role);
});

test("dossiers fusionnés après la demande : le rendez-vous est pris sur le dossier conservé", async () => {
  const [kept, merged] = [await newPatient(call, "Garde"), await newPatient(call, "Doublon")];
  const { id } = (await ask(merged.id)).body;
  const fusion = await call("admin", "POST", "/api/patients/merge", {
    survivorId: kept.id,
    mergedId: merged.id,
    reason: "Doublon de test",
  });
  assert.equal(fusion.status, 200, fusion.raw);
  const seen = await call("doctor", "GET", `/api/follow-ups?patientId=${kept.id}`);
  assert.equal(seen.body.followUps.length, 1, "la demande se voit depuis le dossier conservé");
  assert.equal(code(await ask(kept.id)), "follow_up_exists");
  assert.equal((await book(id, slot(10, "08:00"))).status, 201);
  const appts = await call("reception", "GET", `/api/appointments?patientId=${kept.id}`);
  assert.equal(appts.body.appointments[0].patientId, kept.id);
});
