// P4-06, réanimation. Toutes les valeurs, bornes et durées de ce fichier sont FICTIVES : elles ne servent qu'aux essais.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { currentDay, dayWindow } from "../src/modules/nursing/icu.ts";
import type { Role } from "../src/auth/permissions.ts";
import { at, createWard, day, type Ward } from "./support/ward.ts";

let w: Ward;
type Stay = Awaited<ReturnType<Ward["stay"]>>;
let stay: Stay;
const NURSE = "inf-rea-1";
const NURSE2 = "inf-rea-2";
const REASON = "Erreur de saisie";
const MISSING = "00000000-0000-4000-8000-000000000000";

type Answer = Awaited<ReturnType<Ward["call"]>>;
const err = (r: Answer): string | undefined => r.body.error?.code;
const post = (url: string, body: unknown, sub = NURSE, role: Role = "nurse"): Promise<Answer> =>
  w.call(role, "POST", url, body, sub);
const sheet = async (s: Stay, date?: string) => {
  const res = await w.call("nurse", "GET", `/api/stays/${s.id}/icu${date ? `?date=${date}` : ""}`);
  assert.equal(res.status, 200, res.raw);
  return res.body;
};
const fluids = (s: Stay, entries: [string, number][], observedAt?: string, sub = NURSE) =>
  post(
    `/api/stays/${s.id}/fluids`,
    {
      entries: entries.map(([code, volumeMl]) => ({ code, volumeMl })),
      ...(observedAt ? { observedAt } : {}),
    },
    sub,
  );
const bed = (code: string, level?: string) =>
  w.call("admin", "POST", "/api/beds", {
    code,
    ward: "Réanimation",
    label: `Lit ${code}`,
    ...(level ? { level } : {}),
  });
const longAgo = (s: Stay, days = 4) =>
  w.db.owner.query("update hosp.stays set admitted_at = $2 where id = $1", [
    s.id,
    at(-days, "00:00"),
  ]);
const settings = async () => (await w.call("admin", "GET", "/api/catalog/icu")).body;
const validate = async (dayStartHour: number) =>
  w.call("admin", "PUT", "/api/catalog/icu/settings", {
    version: (await settings()).settings.version,
    dayStartHour,
    validatedBy: "Médecin fictif",
    validatedOn: day(-1),
  });

before(async () => {
  w = await createWard();
  for (const n of [1, 2, 3, 4, 5, 6]) assert.equal((await bed(`REA-${n}`, "icu")).status, 201);
  stay = await w.stay("REA-1");
  await longAgo(stay);
});
after(() => w.close());

test("livraison : des noms seulement, aucune borne, aucun score, rien de validé", async () => {
  const { settings: s, items } = await settings();
  assert.deepEqual([s.validated, s.dayStartHour], [false, 0]);
  assert.equal(items.filter((i: { section: string }) => i.section === "score").length, 0);
  for (const i of items)
    assert.deepEqual(
      [i.hardMin, i.warnMin, i.warnMax, i.hardMax, i.validatedBy],
      [null, null, null, null, null],
    );
  assert.equal((await sheet(stay)).settings.validated, false);
});

test("bilan exact au changement de jour de Djibouti (UTC+3)", async () => {
  assert.equal((await fluids(stay, [["IN-IV", 100]], `${day(-2)}T23:59:59.999+03:00`)).status, 201);
  assert.equal((await fluids(stay, [["IN-IV", 30]], `${day(-1)}T00:00:00+03:00`)).status, 201);
  assert.equal((await fluids(stay, [["OUT-URINE", 50]], at(-1, "02:59"))).status, 201);
  const before = await sheet(stay, day(-2));
  assert.deepEqual(before.balances[0], { date: day(-2), in: 100, out: null, balance: 100 });
  assert.equal(before.fluids.length, 1);
  const next = await sheet(stay, day(-1));
  assert.deepEqual(next.balances[0], { date: day(-1), in: 30, out: 50, balance: -20 });
  assert.deepEqual(next.balances[1], before.balances[0], "même nombre vu du lendemain");
  assert.equal(next.balances.length, 7);
  assert.equal(next.from, new Date(at(-1, "00:00")).toISOString());
  assert.equal(next.balances[2].balance, null, "rien de noté n'est pas zéro");
});

test("journée qui commence à une autre heure : fenêtres, jour en cours et prises", async () => {
  const s = await w.stay("REA-2");
  await longAgo(s);
  await fluids(s, [["IN-IV", 10]], `${day(-1)}T06:59:59+03:00`);
  await fluids(s, [["IN-IV", 200]], `${day(-1)}T07:00:00+03:00`);
  const order = await w.call("doctor", "POST", `/api/stays/${s.id}/treatments`, {
    kind: "care",
    label: "Soin d'essai",
    times: ["06:00", "08:00"],
    startsAt: at(-3, "00:00"),
  });
  assert.equal(order.status, 201, order.raw);
  assert.equal((await validate(7)).status, 200);
  try {
    assert.equal((await sheet(s, day(-2))).balances[0].in, 10);
    const d = await sheet(s, day(-1));
    assert.equal(d.balances[0].in, 200);
    assert.deepEqual(
      d.treatments.doses.map((x: { scheduledFor: string }) => x.scheduledFor),
      [at(-1, "08:00"), at(0, "06:00")].map((x) => new Date(x).toISOString()),
      "la prise de 6 h du lendemain appartient à cette journée",
    );
  } finally {
    assert.equal((await validate(0)).status, 200);
  }
  assert.equal(currentDay(7, new Date("2026-03-10T03:59:00Z")), "2026-03-09", "6 h 59 à Djibouti");
  assert.equal(currentDay(7, new Date("2026-03-10T04:00:00Z")), "2026-03-10");
  assert.equal(currentDay(0, new Date("2026-03-09T21:00:00Z")), "2026-03-10", "minuit à Djibouti");
  assert.equal(dayWindow("2026-03-10", 0).from.toISOString(), "2026-03-09T21:00:00.000Z");
});

test("entrées et sorties : refus, et zéro est une vraie mesure", async () => {
  const s = await w.stay("REA-3");
  assert.equal(err(await fluids(s, [["IN-IV", -5]])), "validation_error", "volume négatif");
  assert.equal(err(await fluids(s, [["IN-IV", 12.5]])), "validation_error");
  assert.equal(err(await fluids(s, [["IN-IV", 20_001]])), "validation_error");
  assert.equal(err(await fluids(s, [])), "validation_error");
  assert.equal(err(await fluids(s, [["ABSENT", 5]])), "unknown_icu_item");
  assert.equal(err(await fluids(s, [["VENT-PEEP", 5]])), "unknown_icu_item", "pas un volume");
  assert.equal(
    err(
      await fluids(s, [
        ["IN-IV", 5],
        ["IN-IV", 6],
      ]),
    ),
    "duplicate_entry",
  );
  assert.equal(err(await fluids(s, [["IN-IV", 5]], at(1, "23:59"))), "observed_in_future");
  assert.equal(err(await fluids(s, [["IN-IV", 5]], at(-2, "08:00"))), "observed_before_stay");
  assert.equal(
    (await post(`/api/stays/${MISSING}/fluids`, { entries: [{ code: "IN-IV", volumeMl: 1 }] }))
      .status,
    404,
  );
  assert.equal((await fluids(s, [["OUT-URINE", 0]])).status, 201);
  const b = (await sheet(s)).balances[0];
  assert.deepEqual([b.in, b.out, b.balance], [null, 0, 0]);
});

test("correction : l'ancienne valeur reste lisible, le bilan suit, une seule correction passe", async () => {
  const s = await w.stay("REA-4");
  await longAgo(s);
  const wrong = (await fluids(s, [["OUT-DRAIN", 900]], at(-1, "10:00"))).body.fluids[0];
  const url = `/api/fluids/${wrong.id}/correct`;
  assert.equal(err(await post(url, { volumeMl: 90 })), "validation_error", "motif obligatoire");
  assert.equal(err(await post(url, { reason: REASON })), "validation_error", "rien à corriger");
  assert.equal(
    err(await post(url, { reason: REASON, cancel: true, volumeMl: 1 })),
    "validation_error",
  );
  assert.equal(
    err(await post(url, { reason: REASON, volumeMl: 90, code: "DEV-CVC" })),
    "unknown_icu_item",
  );
  const race = await Promise.all([
    post(url, { reason: REASON, volumeMl: 90 }),
    post(url, { reason: REASON, volumeMl: 95 }, NURSE2),
  ]);
  assert.deepEqual(race.map((r) => r.status).sort(), [201, 409]);
  assert.equal(err(race.find((r) => r.status === 409) as Answer), "already_corrected");
  const kept = (race.find((r) => r.status === 201) as Answer).body;
  const d = await sheet(s, day(-1));
  const old = d.fluids.find((f: { id: string }) => f.id === wrong.id);
  assert.deepEqual([old.superseded, old.volumeMl], [true, 900]);
  assert.equal(d.balances[0].out, kept.volumeMl, "l'ancien volume ne compte plus");

  // Changer l'heure fait passer le volume dans l'autre journée ; l'ancienne ligne reste, barrée, dans la sienne.
  const moved = await post(`/api/fluids/${kept.id}/correct`, {
    reason: REASON,
    observedAt: at(-2, "23:00"),
  });
  assert.equal(moved.status, 201, moved.raw);
  assert.equal((await sheet(s, day(-1))).balances[0].out, null);
  assert.equal((await sheet(s, day(-1))).fluids.length, 2);
  assert.equal((await sheet(s, day(-2))).balances[0].out, kept.volumeMl);

  const cancelled = await post(`/api/fluids/${moved.body.id}/correct`, {
    reason: "Mauvais patient",
    cancel: true,
  });
  assert.equal(cancelled.body.volumeMl, null);
  assert.equal((await sheet(s, day(-2))).balances[0].out, null);
  assert.equal(
    err(await post(`/api/fluids/${cancelled.body.id}/correct`, { reason: REASON, volumeMl: 5 })),
    "already_cancelled",
  );
  assert.equal(
    (await post(`/api/fluids/${MISSING}/correct`, { reason: REASON, volumeMl: 5 })).status,
    404,
  );
});

test("deux agents à la même heure : les deux saisies restent, chacune avec son auteur", async () => {
  const s = await w.stay("REA-5");
  await longAgo(s);
  const when = at(-1, "14:00");
  const both = await Promise.all([
    fluids(s, [["IN-IV", 100]], when, NURSE),
    fluids(s, [["IN-IV", 250]], when, NURSE2),
    post(`/api/stays/${s.id}/device-settings`, {
      values: [{ code: "VENT-PEEP", value: 5 }],
      observedAt: when,
    }),
    post(
      `/api/stays/${s.id}/device-settings`,
      { values: [{ code: "VENT-PEEP", value: 6 }], observedAt: when },
      NURSE2,
    ),
  ]);
  assert.deepEqual(
    both.map((r) => r.status),
    [201, 201, 201, 201],
  );
  const d = await sheet(s, day(-1));
  assert.equal(d.balances[0].in, 350);
  assert.deepEqual(d.measures.map((m: { value: number }) => m.value).sort(), [5, 6]);
  assert.deepEqual(
    new Set(d.fluids.map((f: { recordedBy: { id: string } }) => f.recordedBy.id)),
    new Set([NURSE, NURSE2]),
  );
});

test("ventilation et scores : saisis, jamais calculés ; bornes validées appliquées", async () => {
  const url = `/api/stays/${stay.id}/device-settings`;
  const one = (code: string, value: unknown, more: object = {}) =>
    post(url, { values: [{ code, value }], observedAt: at(-1, "09:00"), ...more });
  const mode = await post(url, {
    values: [
      { code: "VENT-MODE", value: "Mode d'essai" },
      { code: "VENT-PEEP", value: 4.5 },
    ],
    observedAt: at(-1, "09:00"),
  });
  assert.equal(mode.status, 201, mode.raw);
  assert.deepEqual(
    mode.body.measures.map((m: { value: unknown; unit: unknown }) => [m.value, m.unit]),
    [
      ["Mode d'essai", null],
      [4.5, "cmH₂O"],
    ],
  );
  assert.equal(err(await one("VENT-PEEP", "cinq")), "wrong_value_type");
  assert.equal(err(await one("VENT-MODE", 5)), "wrong_value_type");
  assert.equal(err(await one("IN-IV", 5)), "unknown_icu_item");
  assert.equal(err(await one("VENT-PEEP", null)), "validation_error");
  assert.equal(
    err(await post(url, { values: [{ code: "VENT-PEEP", value: 1 }], observedAt: at(1, "23:59") })),
    "observed_in_future",
  );

  // Score FICTIF ajouté par l'administrateur, avec des bornes FICTIVES.
  const created = await w.call("admin", "POST", "/api/catalog/icu/items", {
    code: "SCORE-X",
    section: "score",
    labelFr: "Score d'essai",
    labelAr: "درجة تجريبية",
    hardMin: 0,
    warnMin: 5,
    warnMax: 8,
    hardMax: 10,
    validatedBy: "Médecin fictif",
    validatedOn: day(-1),
  });
  assert.equal(created.status, 201, created.raw);
  assert.equal(err(await one("SCORE-X", 11)), "value_impossible");
  const odd = await one("SCORE-X", 3);
  assert.equal(odd.status, 409);
  assert.equal(err(odd), "value_needs_confirmation");
  assert.deepEqual(odd.body.error.details.codes, ["SCORE-X"]);
  const ok = await one("SCORE-X", 3, { confirm: true });
  assert.equal(ok.body.measures[0].unusual, true);

  const fix = `/api/device-settings/${ok.body.measures[0].id}/correct`;
  assert.equal(err(await post(fix, { reason: REASON, value: 11 })), "value_impossible");
  assert.equal(err(await post(fix, { reason: REASON, value: 4 })), "value_needs_confirmation");
  const fixed = await post(fix, { reason: REASON, value: 6 });
  assert.equal(fixed.status, 201, fixed.raw);
  assert.equal(fixed.body.unusual, false);
  assert.equal(err(await post(fix, { reason: REASON, value: 7 })), "already_corrected");
  const again = `/api/device-settings/${fixed.body.id}/correct`;
  const gone = await post(again, { reason: "Mauvais patient", cancel: true });
  assert.equal(gone.body.value, null);
  assert.equal(
    err(await post(`/api/device-settings/${gone.body.id}/correct`, { reason: REASON, value: 7 })),
    "already_cancelled",
  );
  assert.equal(
    (await post(`/api/device-settings/${MISSING}/correct`, { reason: REASON, value: 7 })).status,
    404,
  );
  const seen = (await sheet(stay, day(-1))).measures.filter(
    (m: { code: string }) => m.code === "SCORE-X",
  );
  assert.deepEqual(
    seen.map((m: { value: number | null; superseded: boolean }) => [m.value, m.superseded]),
    [
      [3, true],
      [6, true],
      [null, false],
    ],
  );
});

test("dispositifs : durée, double pose refusée, retrait en même temps, correction et annulation lisibles", async () => {
  const url = `/api/stays/${stay.id}/devices`;
  // Posé avant l'entrée : un patient arrive parfois déjà équipé.
  const tube = await post(url, { code: "DEV-TUBE", placedAt: at(-5, "08:00") });
  assert.equal(tube.status, 201, tube.raw);
  assert.equal(err(await post(url, { code: "DEV-TUBE" })), "device_already_placed");
  const lines = await Promise.all([
    post(url, { code: "DEV-PIV", site: "Bras droit" }),
    post(url, { code: "DEV-PIV", site: " bras DROIT " }, NURSE2),
  ]);
  assert.deepEqual(lines.map((r) => r.status).sort(), [201, 409], "une même pose, une seule ligne");
  assert.equal((await post(url, { code: "DEV-PIV", site: "Bras gauche" })).status, 201);
  assert.equal(err(await post(url, { code: "IN-IV" })), "unknown_icu_item");
  assert.equal(
    err(await post(url, { code: "DEV-CVC", placedAt: at(1, "23:59") })),
    "observed_in_future",
  );
  assert.equal(
    err(await post(url, { code: "DEV-CVC", placedAt: at(-400, "08:00") })),
    "placed_too_early",
  );

  const act = (id: string, what: string, body: object, sub = NURSE) =>
    post(`/api/devices/${id}/${what}`, body, sub);
  const id = tube.body.id as string;
  assert.equal(
    err(await act(id, "remove", { seq: 1, removedAt: at(-6, "08:00") })),
    "removed_before_placed",
  );
  assert.equal(
    err(await act(id, "remove", { seq: 1, removedAt: at(1, "23:59") })),
    "observed_in_future",
  );
  const race = await Promise.all([
    act(id, "remove", { seq: 1, removedAt: at(-2, "10:30") }),
    act(id, "remove", { seq: 1, removedAt: at(-2, "10:30") }, NURSE2),
  ]);
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
  assert.equal(err(race.find((r) => r.status === 409) as Answer), "device_changed");
  const removed = (race.find((r) => r.status === 200) as Answer).body;
  assert.equal(removed.minutes, 3 * 1440 + 150, "3 jours, 2 h 30");
  assert.equal(err(await act(id, "remove", { seq: 2 })), "already_removed");

  assert.equal(err(await act(id, "correct", { seq: 2, reason: REASON })), "validation_error");
  assert.equal(
    err(await act(id, "correct", { seq: 2, reason: REASON, code: "IN-IV" })),
    "unknown_icu_item",
  );
  const fixed = await act(id, "correct", {
    seq: 2,
    reason: REASON,
    placedAt: at(-4, "08:00"),
    site: "Bouche",
  });
  assert.equal(fixed.status, 200, fixed.raw);
  assert.equal(fixed.body.minutes, 2 * 1440 + 150);
  assert.deepEqual(
    fixed.body.events.map((e: { action: string; superseded: boolean }) => [e.action, e.superseded]),
    [
      ["placed", true],
      ["removed", true],
      ["corrected", false],
    ],
  );
  const back = await act(id, "correct", { seq: 3, reason: "Toujours en place", removedAt: null });
  assert.equal(back.body.removedAt, null);
  assert.equal(err(await act(id, "void", { seq: 3, reason: REASON })), "device_changed");
  const voided = await act(id, "void", { seq: 4, reason: "Mauvais patient" });
  assert.equal(voided.body.voided, true);
  assert.equal(err(await act(id, "remove", { seq: 5 })), "device_voided");
  assert.equal((await act(MISSING, "remove", { seq: 1 })).status, 404);
  assert.equal((await post(url, { code: "DEV-TUBE" })).status, 201, "l'annulée ne bloque plus");
  assert.ok((await sheet(stay)).devices.some((d: { id: string }) => d.id === id));
});

test("réanimation : entrée et sortie déduites du changement de lit ; un lit occupé ne change pas de niveau", async () => {
  const s = await w.stay("MED-01");
  assert.equal((await sheet(s)).passages[0].level, "ward");
  const move = (bedCode: string, reason: string) =>
    post(`/api/stays/${s.id}/move`, { bedCode, reason });
  assert.equal((await bed("SC-1", "intermediate")).body.level, "intermediate");
  assert.equal((await move("REA-6", "Aggravation")).status, 200);
  assert.equal((await bed("REA-7", "icu")).status, 201);
  assert.equal((await move("REA-7", "Panne du lit")).status, 200);
  assert.equal((await move("SC-1", "Amélioration")).status, 200);
  const { passages } = await sheet(s);
  assert.deepEqual(
    passages.map((p: { level: string; beds: string[]; reason: string | null }) => [
      p.level,
      p.beds,
      p.reason,
    ]),
    [
      ["ward", ["MED-01"], null],
      ["icu", ["REA-6", "REA-7"], "Aggravation"],
      ["intermediate", ["SC-1"], "Amélioration"],
    ],
  );
  assert.equal(passages[1].to, passages[2].from);
  assert.equal(passages[2].to, null);

  const level = (code: string, value: string) =>
    w.call("admin", "PUT", `/api/beds/${code}`, { level: value });
  assert.equal(err(await level("SC-1", "icu")), "bed_level_occupied");
  assert.equal((await w.call("admin", "PUT", "/api/beds/SC-1", { label: "Lit 1" })).status, 200);
  assert.equal(err(await level("REA-6", "autre")), "validation_error");
  // Le lit quitté est reclassé : le passage déjà fait ne change pas.
  assert.equal((await level("REA-6", "ward")).body.level, "ward");
  assert.equal((await sheet(s)).passages[1].level, "icu");
  const read = await w.call("nurse", "GET", `/api/stays/${s.id}`);
  assert.deepEqual([read.body.moves[0].fromLevel, read.body.moves[0].toLevel], ["ward", "icu"]);
});

test("relève : reçue une seule fois, par une autre personne ; corrigée, elle est à recevoir de nouveau", async () => {
  const url = `/api/stays/${stay.id}/handovers`;
  assert.equal(err(await post(url, { situation: " " })), "validation_error");
  const first = await post(url, { situation: "Situation d'essai", todo: "Bilan à midi" });
  assert.equal(first.status, 201, first.raw);
  assert.equal(first.body.received, null);
  const receive = (id: string, sub: string) => post(`/api/handovers/${id}/receive`, {}, sub);
  assert.equal(err(await receive(first.body.id, NURSE)), "same_person");
  const race = await Promise.all([
    receive(first.body.id, NURSE2),
    receive(first.body.id, "inf-rea-3"),
  ]);
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
  assert.equal(err(race.find((r) => r.status === 409) as Answer), "already_received");

  const fix = { situation: "Situation corrigée", corrects: first.body.id };
  assert.equal(err(await post(url, fix)), "validation_error", "motif obligatoire");
  const second = await post(url, { ...fix, correctionReason: REASON });
  assert.equal(second.status, 201, second.raw);
  assert.equal(second.body.received, null);
  assert.equal(err(await post(url, { ...fix, correctionReason: REASON })), "already_corrected");
  assert.equal(err(await receive(first.body.id, NURSE2)), "handover_replaced");
  assert.equal((await receive(MISSING, NURSE2)).status, 404);
  assert.equal(
    (await post(url, { ...fix, corrects: MISSING, correctionReason: REASON })).status,
    404,
  );
  const list = (await w.call("doctor", "GET", url)).body.handovers;
  const old = list.find((h: { id: string }) => h.id === first.body.id);
  assert.deepEqual([old.superseded, old.situation], [true, "Situation d'essai"]);
});

test("liste de surveillance : bornes signées, ordre, doublon ; toute modification retire la validation", async () => {
  const add = (over: object) =>
    w.call("admin", "POST", "/api/catalog/icu/items", {
      code: "TEST-1",
      section: "monitoring",
      labelFr: "Mesure d'essai",
      labelAr: "قياس تجريبي",
      unit: "u",
      ...over,
    });
  const signed = { validatedBy: "Médecin fictif", validatedOn: day(-1) };
  assert.equal(err(await add({ warnMin: 1 })), "bounds_need_validation");
  assert.equal(err(await add({ warnMin: 3, warnMax: 2, ...signed })), "invalid_limits");
  assert.equal(err(await add({ validatedBy: "Médecin fictif" })), "validation_incomplete");
  assert.equal(err(await add({ valueType: "text", warnMin: 1, ...signed })), "bounds_not_allowed");
  assert.equal(err(await add({ section: "device" })), "unit_not_allowed");
  assert.equal(err(await add({ code: "minuscule" })), "validation_error");
  assert.equal((await validate(0)).body.validated, true);
  const { version } = (await settings()).settings;
  assert.equal((await add({})).status, 201);
  assert.equal(err(await add({})), "icu_item_exists");
  assert.equal((await settings()).settings.validated, false, "la liste a changé");
  const stale = await w.call("admin", "PUT", "/api/catalog/icu/settings", {
    version,
    dayStartHour: 0,
    ...signed,
  });
  assert.equal(err(stale), "icu_list_changed");
  const put = (code: string, body: object) =>
    w.call("admin", "PUT", `/api/catalog/icu/items/${code}`, {
      labelFr: "Mesure d'essai",
      labelAr: "قياس تجريبي",
      ...body,
    });
  assert.equal(err(await put("ABSENT", {})), "not_found");
  assert.equal(err(await put("IN-IV", { hardMax: 5, ...signed })), "bounds_not_allowed");
  assert.equal((await put("TEST-1", { active: false })).body.active, false);
  assert.equal(
    err(
      await post(`/api/stays/${stay.id}/device-settings`, {
        values: [{ code: "TEST-1", value: 1 }],
      }),
    ),
    "unknown_icu_item",
    "une ligne retirée ne se saisit plus",
  );
});

test("droits : chaque route, refus par rôle ; audit sans contenu médical ; ajout seul garanti par la base", async () => {
  const s = `/api/stays/${stay.id}`;
  const care: ["GET" | "POST", string][] = [
    ["GET", `${s}/icu`],
    ["POST", `${s}/fluids`],
    ["POST", `/api/fluids/${MISSING}/correct`],
    ["POST", `${s}/device-settings`],
    ["POST", `/api/device-settings/${MISSING}/correct`],
    ["POST", `${s}/devices`],
    ["POST", `/api/devices/${MISSING}/remove`],
    ["POST", `/api/devices/${MISSING}/correct`],
    ["POST", `/api/devices/${MISSING}/void`],
    ["GET", `${s}/handovers`],
    ["POST", `${s}/handovers`],
    ["POST", `/api/handovers/${MISSING}/receive`],
  ];
  for (const role of ["cashier", "reception", "direction", "lab", "pharmacy", "admin"] as const)
    for (const [method, url] of care)
      assert.equal(
        (await w.call(role, method, url, method === "POST" ? {} : undefined)).status,
        403,
        `${role} ${url}`,
      );
  for (const role of ["nurse", "doctor", "direction"] as const)
    for (const [method, url] of [
      ["POST", "/api/catalog/icu/items"],
      ["PUT", "/api/catalog/icu/items/IN-IV"],
      ["PUT", "/api/catalog/icu/settings"],
    ] as const)
      assert.equal((await w.call(role, method, url, {})).status, 403, `${role} ${url}`);
  assert.equal((await w.call("direction", "GET", "/api/catalog/icu")).status, 403);
  assert.equal((await w.call("nurse", "GET", `${s}/icu?date=2026-02-31`)).status, 400);
  assert.equal((await w.call("nurse", "GET", `/api/stays/${MISSING}/icu`)).status, 404);
  assert.equal((await w.call("nurse", "GET", `/api/stays/${MISSING}/handovers`)).status, 404);

  const audit = await w.db.owner.query<{ action: string; detail: object }>(
    "select action, detail from audit.log where action like 'nursing.%' and patient_id = $1",
    [stay.patientId],
  );
  const actions = new Set(audit.rows.map((r) => r.action));
  for (const a of [
    "nursing.icu-read",
    "nursing.fluid",
    "nursing.device-setting",
    "nursing.device-setting-correct",
    "nursing.device-placed",
    "nursing.device-removed",
    "nursing.device-corrected",
    "nursing.device-voided",
    "nursing.handover-give",
    "nursing.handover-correct",
    "nursing.handover-receive",
  ])
    assert.ok(actions.has(a), a);
  assert.doesNotMatch(JSON.stringify(audit.rows), /Situation|Mode d'essai|Bras droit|volume/);
  for (const table of [
    "fluid_balance",
    "device_settings",
    "device_events",
    "handovers",
    "handover_receipts",
  ]) {
    await assert.rejects(w.db.app.query(`delete from nursing.${table}`), /permission denied/);
    await assert.rejects(
      w.db.app.query(`update nursing.${table} set recorded_by_name = 'x'`),
      /permission denied|does not exist/,
    );
  }
});

test("patient sorti : plus aucune saisie, la durée des dispositifs s'arrête à la sortie", async () => {
  const s = await w.stay("MED-02");
  const f = (await fluids(s, [["IN-IV", 10]])).body.fluids[0];
  const d = (await post(`/api/stays/${s.id}/devices`, { code: "DEV-URINE" })).body;
  await w.db.owner.query(
    `update hosp.stays set status = 'discharged', admitted_at = now() - interval '3 hours', exited_at = now() + interval '90 minutes' where id = $1`,
    [s.id],
  );
  for (const r of [
    await fluids(s, [["IN-IV", 10]]),
    await post(`/api/fluids/${f.id}/correct`, { reason: REASON, volumeMl: 5 }),
    await post(`/api/stays/${s.id}/device-settings`, {
      values: [{ code: "VENT-PEEP", value: 1 }],
    }),
    await post(`/api/stays/${s.id}/devices`, { code: "DEV-CVC" }),
    await post(`/api/devices/${d.id}/remove`, { seq: 1 }),
    await post(`/api/stays/${s.id}/handovers`, { situation: "Essai" }),
  ])
    assert.equal(err(r), "stay_not_admitted");
  const seen = await sheet(s);
  assert.ok([89, 90].includes(seen.devices[0].minutes), String(seen.devices[0].minutes));
  assert.notEqual(seen.passages.at(-1).to, null);
});

test("charge : la feuille pleine se lit avec le même petit nombre de requêtes", async () => {
  const count = async (): Promise<number> => {
    // Compte les requêtes envoyées à la base pendant UN chargement de la feuille.
    const proto = Object.getPrototypeOf(await w.db.app.connect().then((c) => (c.release(), c)));
    const real = proto.query as (...args: unknown[]) => unknown;
    let n = 0;
    proto.query = function (this: unknown, ...args: unknown[]) {
      n += 1;
      return real.apply(this, args);
    };
    try {
      await sheet(stay, day(-1));
    } finally {
      proto.query = real;
    }
    return n;
  };
  const light = await count();
  await w.db.owner.query(
    `insert into nursing.fluid_balance (stay_id, patient_id, direction, item_code, volume_ml, observed_at, recorded_by)
     select $1, $2, 'in', 'IN-IV', 1, $3::timestamptz + n * interval '1 minute', 'essai' from generate_series(0, 1439) n`,
    [stay.id, stay.patientId, at(-1, "00:00")],
  );
  await w.db.owner.query(
    `insert into nursing.device_settings (stay_id, patient_id, device, item_code, value_number, observed_at, recorded_by)
     select $1, $2, 'ventilation', 'VENT-PEEP', 1, $3::timestamptz + n * interval '1 minute', 'essai' from generate_series(0, 1439) n`,
    [stay.id, stay.patientId, at(-1, "00:00")],
  );
  const heavy = await count();
  assert.equal(heavy, light);
  assert.ok(heavy <= 25, `${heavy} requêtes`);
  console.log(`feuille de 24 h : ${heavy} requêtes SQL, connexion et audit compris`);
  assert.equal((await sheet(stay, day(-1))).balances[0].in, 1440 + 30);
});
