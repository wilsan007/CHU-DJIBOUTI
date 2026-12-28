import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { newPatient } from "./support/scenario.ts";
import { at, createWard, day, type Ward } from "./support/ward.ts";

let w: Ward;
let dr: string;
let nurse: string;
const DR = "dr-plan";
const NURSE = "inf-plan";

before(async () => {
  w = await createWard();
  dr = await w.staff(DR, "physician");
  nurse = await w.staff(NURSE, "nurse");
  await w.call("admin", "PUT", `/api/schedule/practitioners/${DR}`, {
    displayName: "Dr Plan",
    departmentCode: "CONS",
  });
  const rules = await w.call("admin", "PUT", `/api/schedule/practitioners/${DR}/availability`, {
    rules: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
      weekday,
      start: "08:00",
      end: "12:00",
      slotMinutes: 30,
    })),
  });
  assert.equal(rules.status, 200, rules.raw);
});
after(() => w.close());

const book = async (n: number, time: string) =>
  w.call("reception", "POST", "/api/appointments", {
    patientId: (await newPatient(w.call, "Rdv")).id,
    practitionerId: DR,
    startsAt: at(n, time),
  });
const round = (n: number, from: string, to: string, over: Record<string, unknown> = {}) =>
  w.call("doctor", "POST", "/api/rounds", {
    ward: "Médecine",
    doctorId: DR,
    startsAt: at(n, from),
    endsAt: at(n, to),
    ...over,
  });
const slot = async (n: number, time: string): Promise<string> =>
  (
    await w.call("reception", "GET", `/api/schedule/practitioners/${DR}/slots?date=${day(n)}`)
  ).body.slots.find(
    (s: { startsAt: string }) => new Date(s.startsAt).getTime() === new Date(at(n, time)).getTime(),
  )?.status;

test("un médecin en tournée n'a pas de rendez-vous, et l'inverse", async () => {
  const planned = await round(2, "08:00", "09:00", { nurseId: NURSE });
  assert.equal(planned.status, 201, planned.raw);
  assert.equal(await slot(2, "08:00"), "busy");
  assert.equal(await slot(2, "09:00"), "free");
  const refused = await book(2, "08:30");
  assert.deepEqual([refused.status, refused.body.error.code], [409, "staff_busy"]);
  assert.match(refused.body.error.message, /tournée/);

  const appointment = await book(2, "10:00");
  assert.equal(appointment.status, 201, appointment.raw);
  const clash = await round(2, "09:30", "10:30");
  assert.deepEqual([clash.status, clash.body.error.code], [409, "staff_busy"]);
  assert.match(clash.body.error.message, /rendez-vous/);

  // Rendez-vous annulé, tournée annulée : la personne redevient disponible.
  await w.call("reception", "POST", `/api/appointments/${appointment.body.id}/cancel`, {
    reason: "essai d'annulation",
  });
  assert.equal((await round(2, "09:30", "10:30")).status, 201);
  const cancelled = await w.call("doctor", "POST", `/api/rounds/${planned.body.id}/cancel`, {
    reason: "médecin absent",
  });
  assert.equal(cancelled.status, 200, cancelled.raw);
  assert.equal(await slot(2, "08:00"), "free");
});

test("un infirmier n'est pas prévu dans deux tournées, même demandées au même instant", async () => {
  await w.staff("dr-b", "physician");
  const both = await Promise.all([
    round(3, "08:00", "09:00", { nurseId: NURSE }),
    round(3, "08:30", "09:30", { nurseId: NURSE, doctorId: "dr-b" }),
  ]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  const left = await w.db.owner.query(
    "select count(*)::int n from inpatient.rounds where starts_at::date = $1::date",
    [day(3)],
  );
  assert.equal(left.rows[0].n, 1, "la tournée refusée n'est pas enregistrée à moitié");
});

test("garde : permise pour une tournée du même service, refusée pour un rendez-vous ou un autre service", async () => {
  assert.equal((await w.shift(dr, 5, "08:00", "16:00", "HOSP")).status, 201);
  assert.equal((await round(5, "08:00", "09:00")).status, 201);
  const appointment = await book(5, "10:00");
  assert.equal(appointment.body.error.code, "staff_on_shift");
  assert.equal((await w.shift(nurse, 5, "08:00", "16:00", "CONS")).status, 201);
  const other = await round(5, "10:00", "11:00", { nurseId: NURSE });
  assert.equal(other.body.error.code, "staff_on_shift");

  // Dans l'autre sens : une garde ne se pose pas sur un rendez-vous déjà pris.
  assert.equal((await book(8, "09:00")).status, 201);
  const shift = await w.shift(dr, 8, "08:00", "16:00", "HOSP");
  assert.deepEqual([shift.status, shift.body.error.code], [409, "staff_busy"]);
});

test("congé approuvé : rien ne se planifie dessus, et il ne s'approuve pas sur une activité prévue", async () => {
  const ask = async (n: number) => {
    const res = await w.call(
      "doctor",
      "POST",
      "/api/staff/me/leaves",
      { kind: "annual", startsOn: day(n), endsOn: day(n) },
      DR,
    );
    assert.equal(res.status, 201, res.raw);
    return w.call("hr", "POST", `/api/staff/leaves/${res.body.id}/decide`, {
      approve: true,
      note: "accord du service",
    });
  };
  assert.equal((await book(11, "08:00")).status, 201);
  const refused = await ask(11);
  assert.deepEqual([refused.status, refused.body.error.code], [409, "engagements_in_period"]);
  const approved = await ask(12);
  assert.equal(approved.status, 200, approved.raw);
  // L'agenda dit « absent », comme pour une absence saisie à la main ; les autres activités donnent la raison exacte.
  assert.equal(await slot(12, "08:00"), "absent");
  assert.equal((await book(12, "08:00")).body.error.code, "practitioner_absent");
  assert.equal((await round(12, "08:00", "09:00")).body.error.code, "staff_on_leave");
});

test("report d'un rendez-vous : l'ancien créneau est rendu, le nouveau est réservé", async () => {
  const a = await book(14, "08:00");
  const moved = await w.call("reception", "POST", `/api/appointments/${a.body.id}/reschedule`, {
    startsAt: at(14, "08:30"),
  });
  assert.ok(moved.status < 300, moved.raw);
  assert.equal(await slot(14, "08:00"), "free");
  assert.equal(await slot(14, "08:30"), "booked");
  assert.equal((await round(14, "08:00", "08:30")).status, 201);
});

test("disponibilités et planning : qui est pris, par quoi ; droits par rôle", async () => {
  const q = `kind=round&department=HOSP&from=${encodeURIComponent(at(14, "08:00"))}&to=${encodeURIComponent(at(14, "09:00"))}`;
  const res = await w.call("nurse", "GET", `/api/staff/availability?${q}`);
  assert.equal(res.status, 200, res.raw);
  const find = (id: string) => res.body.staff.find((s: { userId: string }) => s.userId === id);
  assert.match(find(DR).busy, /déjà prévue/);
  assert.equal(find(NURSE).busy, null);
  assert.equal((await w.call("cashier", "GET", `/api/staff/availability?${q}`)).status, 403);
  assert.equal((await w.call("nurse", "GET", "/api/staff/availability")).status, 400);

  const range = `from=${encodeURIComponent(at(14, "00:00"))}&to=${encodeURIComponent(at(15, "00:00"))}`;
  const plan = await w.call("nurse", "GET", `/api/staff/planning?${range}`);
  assert.deepEqual(
    plan.body.items.map((i: { kind: string }) => i.kind),
    ["round", "appointment"],
  );
  assert.ok(!plan.raw.includes("Rdv"), "aucun nom de patient dans le planning");
  const mine = await w.call(
    "nurse",
    "GET",
    `/api/staff/planning?${range}&mine=true`,
    undefined,
    NURSE,
  );
  assert.equal(mine.body.items.length, 0);
  assert.equal((await w.call("direction", "GET", `/api/staff/planning?${range}`)).status, 403);
});

test("tournée : refus clairs (unité, fonction, dates, fiche d'agent)", async () => {
  const code = async (over: Record<string, unknown>) =>
    (await round(20, "08:00", "09:00", over)).body.error?.code;
  assert.equal(await code({ ward: "Inconnue" }), "unknown_ward");
  assert.equal(await code({ doctorId: NURSE }), "wrong_category");
  assert.equal(await code({ doctorId: "personne" }), "no_staff_record");
  assert.equal(await code({ endsAt: at(20, "07:00") }), "bad_dates");
  assert.equal(await code({ startsAt: at(-2, "08:00"), endsAt: at(-2, "09:00") }), "in_the_past");
  assert.equal((await w.call("reception", "POST", "/api/rounds", {})).status, 403);
});
