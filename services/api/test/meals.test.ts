import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { ROLES, type Role } from "../src/auth/permissions.ts";
import { coverage } from "../src/modules/meals/situation.ts";
import { createWard, day, type Ward } from "./support/ward.ts";

// Régimes, textures, aliments, heures et menus FICTIFS : aucune de ces valeurs ne vient du CHU (décision D-15 non rendue).
let w: Ward;
const M = "/api/meals";
const TODAY = day(0);
const TOMORROW = day(1);
const DOCTOR2 = "sub-doctor-2";
const NURSE2 = "sub-nurse-2";

type Answer = Awaited<ReturnType<Ward["call"]>>;
const ok = (r: Answer, status = 200) => {
  assert.equal(r.status, status, r.raw);
  return r.body;
};
const refused = (r: Answer, status: number, code: string) => {
  assert.equal(r.status, status, r.raw);
  assert.equal(r.body.error.code, code, r.raw);
  return r.body.error;
};
const labels = (name: string) => ({ labelFr: `${name} fictif`, labelAr: `تجريبي ${name}` });
const service = (code: string, over: object = {}) =>
  w.call("admin", "PUT", `${M}/services/${code}`, { ...labels(code), position: 1, ...over });
let units = 0;
/** Unité neuve avec `n` patients au lit, et un repas à elle : les essais ne se gênent pas. */
async function unit(n: number, over: object = {}) {
  units += 1;
  const ward = `Unité ${units}`;
  const meal = `REPAS-${units}`;
  ok(await service(meal, over));
  const stays = [];
  for (let i = 1; i <= n; i += 1) {
    const bed = `U${units}-${i}`;
    ok(await w.call("admin", "POST", "/api/beds", { code: bed, ward, label: `Lit ${i}` }), 201);
    stays.push({ ...(await w.stay(bed)), bed });
  }
  return { ward, meal, stays };
}
type Unit = Awaited<ReturnType<typeof unit>>;
const url = (path: string, u: Unit, d = TOMORROW) =>
  `${M}/${path}?day=${d}&service=${u.meal}&ward=${encodeURIComponent(u.ward)}`;
const wardView = async (u: Unit, d = TOMORROW) =>
  ok(await w.call("nurse", "GET", url("ward", u, d)));
const sheet = async (u: Unit, d = TOMORROW) =>
  ok(await w.call("kitchen", "GET", url("kitchen", u, d)));
const lineOf = async (u: Unit, stayId: string, d = TOMORROW) =>
  (await wardView(u, d)).lines.find((l: { stayId: string }) => l.stayId === stayId);
const orderAll = (u: Unit, over: object = {}, sub?: string) =>
  w.call(
    "nurse",
    "POST",
    `${M}/ward-orders`,
    {
      ward: u.ward,
      day: TOMORROW,
      serviceCode: u.meal,
      lines: u.stays.map((s) => ({ stayId: s.id, decision: "meal" })),
      ...over,
    },
    sub,
  );
const orderOne = (u: Unit, stayId: string, over: object = {}, sub?: string) =>
  w.call(
    "nurse",
    "PUT",
    `/api/stays/${stayId}/meals`,
    { day: TOMORROW, serviceCode: u.meal, decision: "meal", version: 0, ...over },
    sub,
  );
const prepare = async (u: Unit, d = TOMORROW, print?: string) =>
  w.call("kitchen", "POST", `${M}/kitchen/prepare`, {
    day: d,
    serviceCode: u.meal,
    fingerprint: print ?? (await sheet(u, d)).fingerprint,
  });
const diet = async (stayId: string, dietCode: string | null, over: object = {}) => {
  const last = ok(await w.call("doctor", "GET", `/api/stays/${stayId}/meals`)).diets[0]?.id ?? null;
  return w.call("doctor", "POST", `/api/stays/${stayId}/diet`, {
    dietCode,
    textureCode: null,
    note: null,
    lastId: last,
    ...over,
  });
};
const fast = (stayId: string, over: object = {}) =>
  w.call("doctor", "POST", `/api/stays/${stayId}/fasts`, { reason: "Examen fictif", ...over });
const allergy = async (patientId: string, substanceClass: string, label: string) =>
  ok(
    await w.call("doctor", "POST", `/api/patients/${patientId}/allergies`, {
      substanceClass,
      label,
      severity: "severe",
    }),
    201,
  ).id as string;
const outcomes = (u: Unit, items: object[], sub?: string, d = TODAY) =>
  w.call("nurse", "POST", `${M}/outcomes`, { day: d, serviceCode: u.meal, items }, sub);
const operation = async (patientId: string, from: string, to: string) =>
  w.db.owner.query(
    `insert into theatre.operations (number, patient_id, ticket_id, order_id, status, room_code, starts_at, ends_at)
     values ($1, $2, gen_random_uuid(), gen_random_uuid(), 'scheduled', 'SALLE-1', $3, $4)`,
    [`OP-T-${randomUUID().slice(0, 8)}`, patientId, from, to],
  );

before(async () => {
  w = await createWard();
});
after(() => w.close());

test("livré vide : aucun régime, aliment, repas ni menu, et le nom caché à la cuisine", async () => {
  const s = ok(await w.call("admin", "GET", `${M}/settings`));
  assert.deepEqual(s, {
    options: { kitchenSeesName: false, decidedBy: null, decidedOn: null },
    diets: [],
    allergens: [],
    services: [],
  });
});

test("droits : l'unité commande, la cuisine prépare, l'administrateur règle ; les autres rôles sont refusés", async () => {
  const id = randomUUID();
  const routes: ["GET" | "POST" | "PUT", string, readonly Role[]][] = [
    ["GET", `${M}/settings`, ["doctor", "nurse", "kitchen", "admin"]],
    ["PUT", `${M}/options`, ["admin"]],
    ["PUT", `${M}/diets/X`, ["admin"]],
    ["PUT", `${M}/allergens/X`, ["admin"]],
    ["PUT", `${M}/services/X`, ["admin"]],
    ["GET", `${M}/ward`, ["doctor", "nurse"]],
    ["POST", `${M}/ward-orders`, ["doctor", "nurse"]],
    ["POST", `${M}/outcomes`, ["doctor", "nurse"]],
    ["POST", `${M}/orders/${id}/outcome/void`, ["doctor", "nurse"]],
    ["POST", `${M}/fasts/${id}/lift`, ["doctor", "nurse"]],
    ["GET", `/api/stays/${id}/meals`, ["doctor", "nurse"]],
    ["PUT", `/api/stays/${id}/meals`, ["doctor", "nurse"]],
    ["POST", `/api/stays/${id}/diet`, ["doctor", "nurse"]],
    ["POST", `/api/stays/${id}/fasts`, ["doctor", "nurse"]],
    ["PUT", `/api/stays/${id}/meal-allergies/${id}`, ["doctor", "nurse"]],
    ["GET", `${M}/kitchen`, ["kitchen"]],
    ["POST", `${M}/kitchen/prepare`, ["kitchen"]],
    ["GET", `${M}/kitchen/print`, ["kitchen"]],
    ["PUT", `${M}/menus`, ["kitchen"]],
  ];
  for (const role of ROLES)
    for (const [method, path, allowed] of routes) {
      const r = await w.call(role, method, path, method === "GET" ? undefined : {});
      assert.equal(
        r.status === 403,
        !allowed.includes(role),
        `${role} ${method} ${path} : ${r.raw}`,
      );
      assert.notEqual(r.status, 500, r.raw);
    }
  // La cuisine n'ouvre ni les séjours, ni les patients, ni les allergies, ni le plan des lits.
  for (const path of [
    "/api/stays",
    "/api/beds",
    "/api/patients?q=Sejour",
    "/api/quality/isolations",
  ])
    assert.equal((await w.call("kitchen", "GET", path)).status, 403, path);
});

test("réglages : validation par une personne nommée, codes protégés, heures cohérentes", async () => {
  const put = (path: string, body: object) => w.call("admin", "PUT", `${M}/${path}`, body);
  const d = ok(await put("diets/ESSAI-A", { kind: "diet", ...labels("Régime A") }));
  assert.equal(d.validatedBy, null);
  ok(await put("diets/ESSAI-B", { kind: "diet", ...labels("Régime B") }));
  ok(await put("diets/ESSAI-MIXE", { kind: "texture", ...labels("Texture") }));
  refused(await put("diets/ESSAI-A", { kind: "texture", ...labels("A") }), 409, "code_taken");
  refused(
    await put("diets/ESSAI-A", { kind: "diet", ...labels("A"), validatedBy: "Personne fictive" }),
    400,
    "validation_error",
  );
  ok(
    await put("diets/ESSAI-A", {
      kind: "diet",
      ...labels("Régime A"),
      validatedBy: "Personne fictive",
      validatedOn: TODAY,
    }),
  );
  ok(await put("allergens/Arachide", labels("Arachide")));
  const s = ok(await w.call("kitchen", "GET", `${M}/settings`));
  assert.equal(s.allergens[0].code, "arachide");
  assert.equal(s.diets.find((x: { code: string }) => x.code === "ESSAI-A").validatedOn, TODAY);
  for (const bad of [
    { orderBefore: "25:00" },
    { orderDayBefore: true },
    { orderBefore: "12:00", servedAt: "11:00" },
    { position: 0 },
  ])
    refused(await service("ESSAI-X", bad), 400, "validation_error");
  refused(await put("options", { kitchenSeesName: true }), 400, "validation_error");
});

test("régime : historique conservé, deux médecins en même temps, régime inconnu ou inactif refusé", async () => {
  const u = await unit(1);
  const s = u.stays[0]!;
  ok(await diet(s.id, "ESSAI-A", { textureCode: "ESSAI-MIXE", note: "Couper en morceaux" }), 201);
  refused(await diet(s.id, "INCONNU"), 400, "unknown_diet");
  refused(await diet(s.id, "ESSAI-MIXE"), 400, "unknown_diet");
  refused(
    await diet(s.id, "ESSAI-A", { textureCode: "ESSAI-MIXE", note: "Couper en morceaux" }),
    409,
    "nothing_changed",
  );
  const lastId = ok(await w.call("doctor", "GET", `/api/stays/${s.id}/meals`)).diets[0].id;
  const body = (dietCode: string | null) => ({ dietCode, textureCode: null, note: null, lastId });
  const both = await Promise.all([
    w.call("doctor", "POST", `/api/stays/${s.id}/diet`, body("ESSAI-B")),
    w.call("doctor", "POST", `/api/stays/${s.id}/diet`, body(null), DOCTOR2),
  ]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  refused(
    both.find((r) => r.status === 409)!,
    409,
    "diet_changed",
  );
  const file = ok(await w.call("nurse", "GET", `/api/stays/${s.id}/meals`));
  assert.equal(file.diets.length, 2);
  assert.equal(file.diets[1].dietCode, "ESSAI-A");
  await assert.rejects(
    w.db.app.query("update meals.stay_diets set diet_code = null"),
    /permission denied/,
  );
  refused(
    await w.call("doctor", "POST", `/api/stays/${randomUUID()}/diet`, body(null)),
    404,
    "not_found",
  );
  assert.equal((await w.call("doctor", "GET", `/api/stays/${randomUUID()}/meals`)).status, 404);
});

test("commande de l'unité : une seule validation, même à deux ; la liste affichée doit être complète", async () => {
  const u = await unit(2);
  const [a, b] = [u.stays[0]!, u.stays[1]!];
  const line = (stayId: string, over = {}) => ({ stayId, decision: "meal", ...over });
  refused(await orderAll(u, { lines: [line(a.id)] }), 409, "ward_changed");
  refused(await orderAll(u, { lines: [line(a.id), line(randomUUID())] }), 409, "ward_changed");
  refused(
    await orderAll(u, { lines: [line(a.id), line(b.id, { decision: "none" })] }),
    400,
    "validation_error",
  );
  refused(await orderAll(u, { ward: "Nulle part" }), 400, "unknown_ward");
  refused(await orderAll(u, { serviceCode: "NON" }), 400, "unknown_meal");
  refused(await orderAll(u, { day: day(-1) }), 400, "past_day");
  refused(await orderAll(u, { day: day(8) }), 400, "too_far");
  const both = await Promise.all([orderAll(u), orderAll(u, {}, NURSE2)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  assert.match(
    refused(
      both.find((r) => r.status === 409)!,
      409,
      "already_validated",
    ).message,
    /validée par/,
  );
  const n = await w.db.owner.query(
    "select count(*)::int n from meals.orders where service_code = $1",
    [u.meal],
  );
  assert.equal(n.rows[0].n, 2);
  const audit = await w.db.owner.query(
    "select count(*)::int n from audit.log where action = 'meals.ward-order' and entity_id = $1",
    [`${TOMORROW}/${u.meal}`],
  );
  assert.equal(audit.rows[0].n, 1);
  const empty = await unit(0);
  ok(
    await w.call("admin", "POST", "/api/beds", {
      code: `${empty.meal}-L`,
      ward: empty.ward,
      label: "Vide",
    }),
    201,
  );
  refused(await orderAll(empty), 409, "ward_empty");
  ok(await service(u.meal, { active: false }));
  refused(await orderOne(u, a.id, { version: 1 }), 409, "meal_inactive");
});

test("commande d'un patient : deux fois la même n'en fait qu'une ; une version ancienne est refusée", async () => {
  const u = await unit(1);
  const s = u.stays[0]!;
  const both = await Promise.all([orderOne(u, s.id), orderOne(u, s.id, {}, NURSE2)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  refused(
    both.find((r) => r.status === 409)!,
    409,
    "order_changed",
  );
  refused(await orderOne(u, s.id, { version: 1, decision: "none" }), 400, "validation_error");
  assert.equal(
    ok(await orderOne(u, s.id, { version: 1, decision: "none", reason: "Repas de la famille" }))
      .version,
    2,
  );
  // La cuisine sait qu'il n'y a pas de plateau, pas pourquoi.
  const seen = await sheet(u);
  assert.equal(seen.lines[0].state, "none");
  assert.equal(JSON.stringify(seen).includes("famille"), false);
  // Le reste de l'unité peut encore être validé : il n'y a plus personne à commander.
  ok(await orderAll(u, { lines: [] }), 201);
});

test("jeûne : le repas est refusé, puis retiré s'il était déjà commandé ; levé une seule fois", async () => {
  const u = await unit(2);
  const [a, b] = [u.stays[0]!, u.stays[1]!];
  ok(await orderOne(u, b.id));
  ok(await prepare(u));
  const both = await Promise.all([fast(a.id), fast(a.id)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  refused(
    both.find((r) => r.status === 409)!,
    409,
    "already_fasting",
  );
  refused(await orderOne(u, a.id, { confirmLate: true }), 409, "patient_fasting");
  ok(await orderOne(u, a.id, { decision: "fasting" }));
  const late = ok(await fast(b.id), 201);
  assert.equal(late.toCall[0].serviceCode, u.meal, "la cuisine a déjà préparé : il faut l'appeler");
  let line = (await sheet(u)).lines.find((l: { bedCode: string }) => l.bedCode === b.bed);
  assert.equal(line.state, "fasting");
  assert.deepEqual(line.changes, ["stop"]);
  assert.equal(JSON.stringify(await sheet(u)).includes("Examen fictif"), false, "motif caché");
  const lift = () => w.call("doctor", "POST", `${M}/fasts/${late.id}/lift`);
  const lifts = await Promise.all([lift(), lift()]);
  assert.deepEqual(lifts.map((r) => r.status).sort(), [200, 409]);
  refused(
    lifts.find((r) => r.status === 409)!,
    409,
    "already_lifted",
  );
  line = (await sheet(u)).lines.find((l: { bedCode: string }) => l.bedCode === b.bed);
  assert.deepEqual([line.state, line.changes], ["tray", []]);
  refused(await w.call("doctor", "POST", `${M}/fasts/${randomUUID()}/lift`), 404, "not_found");
  refused(
    await fast(b.id, {
      startsAt: `${TOMORROW}T10:00:00+03:00`,
      endsAt: `${TOMORROW}T09:00:00+03:00`,
    }),
    400,
    "bad_dates",
  );
});

test("jeûne sans heure de service réglée : dans le doute, un soignant confirme", async () => {
  const at = (h: string, d = "2030-01-10") => new Date(`${d}T${h}:00+03:00`);
  const cover = (from: Date, to: Date | null, servedAt: string | null, now = at("06:00")) =>
    coverage({ starts_at: from, ends_at: to }, { servedAt }, "2030-01-10", now);
  assert.equal(cover(at("00:00"), at("12:00"), "08:00"), "certain");
  assert.equal(cover(at("00:00"), at("12:00"), "13:00"), "none");
  assert.equal(cover(at("00:00"), at("12:00"), null), "possible");
  assert.equal(cover(at("00:00"), null, null), "certain");
  assert.equal(cover(at("10:00"), null, null), "possible");
  assert.equal(cover(at("10:00"), null, "08:00"), "none");
  assert.equal(cover(at("09:00"), null, "08:00", at("09:30")), "certain", "repas en retard");
  assert.equal(cover(at("00:00"), at("05:00"), null), "none");

  const u = await unit(1);
  const s = u.stays[0]!;
  const f = ok(
    await fast(s.id, {
      startsAt: `${TOMORROW}T06:00:00+03:00`,
      endsAt: `${TOMORROW}T10:00:00+03:00`,
    }),
    201,
  );
  const asked = refused(await orderOne(u, s.id), 409, "confirm_needed");
  assert.deepEqual(asked.details.concerns, [`fast:${f.id}`]);
  ok(await orderOne(u, s.id, { confirmed: asked.details.concerns }));
  assert.equal((await sheet(u)).lines[0].state, "tray");
});

test("opération le jour même, programmée après la commande : le plateau attend une confirmation", async () => {
  const u = await unit(1);
  const s = u.stays[0]!;
  ok(await orderOne(u, s.id));
  await operation(s.patientId, `${TOMORROW}T09:00:00+03:00`, `${TOMORROW}T10:00:00+03:00`);
  assert.equal((await sheet(u)).lines[0].state, "to_confirm");
  const line = await lineOf(u, s.id);
  assert.equal(line.operations[0].sameDay, true);
  refused(await orderOne(u, s.id, { version: 1 }), 409, "confirm_needed");
  ok(await orderOne(u, s.id, { version: 1, confirmed: line.concerns }));
  const seen = await sheet(u);
  assert.equal(seen.lines[0].state, "tray");
  assert.equal(
    JSON.stringify(seen).includes("operation"),
    false,
    "la cuisine ne sait rien de l'opération",
  );
  // Opération déplacée : l'ancienne confirmation ne vaut plus.
  await w.db.owner.query(
    "update theatre.operations set starts_at = starts_at + interval '2 hours', ends_at = ends_at + interval '2 hours' where patient_id = $1",
    [s.patientId],
  );
  assert.equal((await sheet(u)).lines[0].state, "to_confirm");
});

test("allergies : l'aliment connu part seul, l'inconnue est à trier, le médicament reste caché", async () => {
  const u = await unit(1);
  const s = u.stays[0]!;
  ok(await orderOne(u, s.id));
  await allergy(s.patientId, "Arachide", "Choc en 2020, dossier fictif");
  await allergy(s.patientId, "penicillin", "Pénicilline fictive");
  const unknown = await allergy(s.patientId, "Mangue", "Texte libre confidentiel");
  let line = (await sheet(u)).lines[0];
  assert.deepEqual(
    line.allergies.map((a: { code: string }) => a.code),
    ["arachide"],
  );
  assert.equal(line.allergyToCheck, true);
  const raw = JSON.stringify(await sheet(u));
  for (const hidden of ["Choc", "penicillin", "Pénicilline", "Mangue", "confidentiel"])
    assert.equal(raw.includes(hidden), false, hidden);
  const states = (await lineOf(u, s.id)).allergies.map((a: { state: string }) => a.state);
  assert.deepEqual(states, ["sent", "drug", "to_sort"]);
  const sort = (id: string, body: object) =>
    w.call("nurse", "PUT", `/api/stays/${s.id}/meal-allergies/${id}`, body);
  refused(await sort(unknown, { isFood: true }), 400, "validation_error");
  refused(await sort(randomUUID(), { isFood: false }), 404, "not_found");
  ok(await sort(unknown, { isFood: true, kitchenLabel: "Mangue" }));
  line = (await sheet(u)).lines[0];
  assert.equal(line.allergyToCheck, false);
  assert.equal(line.allergies[1].labelFr, "Mangue");
  ok(await sort(unknown, { isFood: false }));
  assert.equal((await sheet(u)).lines[0].allergies.length, 1);
});

test("cuisine : lit et régime sans nom ; le nom seulement après la décision du CHU", async () => {
  const u = await unit(1);
  const s = u.stays[0]!;
  ok(await diet(s.id, "ESSAI-A"), 201);
  ok(await orderOne(u, s.id));
  const person = (await lineOf(u, s.id)).patient as { name: string; identifier: string };
  const seen = await w.call("kitchen", "GET", url("kitchen", u));
  assert.equal(
    seen.raw.includes(person.name) || seen.raw.includes(`"${person.identifier}"`),
    false,
  );
  assert.equal(seen.raw.includes(s.patientId), false);
  assert.equal(seen.body.lines[0].bedCode, s.bed);
  assert.equal(seen.body.lines[0].diet.code, "ESSAI-A");
  assert.deepEqual([seen.body.trays, seen.body.counts[0].count], [1, 1]);
  const print = async (kind: string) =>
    ok(await w.call("kitchen", "GET", `${url("kitchen/print", u)}&kind=${kind}`)).html as string;
  for (const kind of ["sheet", "labels"]) {
    const html = await print(kind);
    assert.ok(html.includes(s.bed) && html.includes("Régime A fictif"), kind);
    assert.equal(html.includes(person.name), false, kind);
  }
  const options = (kitchenSeesName: boolean) =>
    w.call("admin", "PUT", `${M}/options`, {
      kitchenSeesName,
      decidedBy: "Personne fictive",
      decidedOn: TODAY,
    });
  ok(await options(true));
  assert.equal((await sheet(u)).lines[0].patientName, person.name);
  assert.ok((await print("labels")).includes(person.name));
  ok(await options(false));
  assert.equal("patientName" in (await sheet(u)).lines[0], false);
  refused(
    await w.call("kitchen", "GET", `${url("kitchen/print", u)}&kind=x`),
    400,
    "validation_error",
  );
});

test("impression : un texte saisi ne devient jamais du code dans la page", async () => {
  const u = await unit(1);
  ok(await diet(u.stays[0]!.id, null, { note: "<script>alert(1)</script>" }), 201);
  ok(await orderOne(u, u.stays[0]!.id));
  for (const kind of ["sheet", "labels"]) {
    const r = ok(await w.call("kitchen", "GET", `${url("kitchen/print", u)}&kind=${kind}`));
    assert.equal(r.html.includes("<script"), false);
  }
});

test("préparation : seul ce qui a été lu est accepté ; deux cuisiniers, une seule préparation", async () => {
  const u = await unit(2);
  const [a, b] = [u.stays[0]!, u.stays[1]!];
  refused(await prepare(u), 409, "nothing_ordered");
  ok(await orderOne(u, a.id));
  assert.equal((await sheet(u)).changes, 0, "rien n'a changé tant que rien n'est préparé");
  const old = (await sheet(u)).fingerprint;
  ok(await orderOne(u, b.id));
  refused(await prepare(u, TOMORROW, old), 409, "sheet_changed");
  const print = (await sheet(u)).fingerprint;
  const both = await Promise.all([prepare(u, TOMORROW, print), prepare(u, TOMORROW, print)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  refused(
    both.find((r) => r.status === 409)!,
    409,
    "sheet_changed",
  );
  refused(await prepare(u), 409, "nothing_new");
  refused(await prepare(u, day(-1), print), 400, "past_day");
  assert.equal((await sheet(u)).sheet.version, 1);
});

test("après la préparation : lit, régime, allergie et sortie sont signalés, puis pris en compte", async () => {
  const u = await unit(3);
  const [a, b, c] = [u.stays[0]!, u.stays[1]!, u.stays[2]!];
  ok(await orderAll(u), 201);
  ok(await prepare(u));
  const spare = `${u.meal}-LIBRE`;
  ok(
    await w.call("admin", "POST", "/api/beds", {
      code: spare,
      ward: "Autre unité",
      label: "Libre",
    }),
    201,
  );
  ok(await w.call("nurse", "POST", `/api/stays/${a.id}/move`, { bedCode: spare, reason: "Essai" }));
  const changed = ok(await diet(b.id, "ESSAI-B"), 201);
  assert.equal(changed.toCall.length, 1);
  await allergy(b.patientId, "arachide", "Essai");
  await w.db.owner.query(
    "update hosp.stays set status = 'discharged', exited_at = now() where id = $1",
    [c.id],
  );
  const seen = await sheet(u);
  const changes = Object.fromEntries(
    seen.lines.map((l: { stayNumber: string; changes: string[] }) => [l.stayNumber, l.changes]),
  );
  assert.deepEqual(changes[a.number], ["bed"]);
  assert.deepEqual(changes[b.number], ["diet", "allergy"]);
  assert.deepEqual(changes[c.number], ["stop"]);
  assert.equal(
    seen.lines.find((l: { stayNumber: string }) => l.stayNumber === a.number).before.bedCode,
    a.bed,
  );
  // L'ancienne unité voit encore le plateau qu'elle attendait, pour ne pas le donner au nouvel occupant du lit.
  const gone = (await wardView(u)).lines.filter((l: { here: boolean }) => !l.here);
  assert.equal(gone.length, 2);
  const html = ok(await w.call("kitchen", "GET", `${url("kitchen/print", u)}&kind=changes`)).html;
  assert.ok(html.includes(spare) && html.includes(b.bed) && !html.includes(c.bed));
  assert.equal(ok(await prepare(u)).updated, 3);
  const next = await sheet(u);
  assert.deepEqual([next.sheet.version, next.changes, next.trays], [2, 0, 2]);
  refused(await orderOne(u, c.id, { version: 1 }), 409, "stay_not_admitted");
});

test("décès signé au compte rendu : plus aucun plateau, même si le lit n'est pas encore libéré", async () => {
  const u = await unit(1);
  const s = u.stays[0]!;
  ok(await orderOne(u, s.id));
  await w.db.owner.query(
    `insert into inpatient.discharge_summaries (stay_id, patient_id, diagnosis_codes, outcome, status, updated_by, signed_by, signed_at)
     values ($1, $2, '{X}', 'death', 'signed', 'test', 'test', now())`,
    [s.id, s.patientId],
  );
  const seen = await sheet(u);
  assert.equal(seen.lines.length, 0);
  assert.equal(JSON.stringify(seen).includes("death"), false);
  refused(await orderOne(u, s.id, { version: 1 }), 409, "stay_not_admitted");
  refused(await diet(s.id, null, { note: "Essai" }), 409, "stay_not_admitted");
});

test("heure limite : la commande tardive se confirme, retirer un plateau reste libre", async () => {
  const u = await unit(2, { orderBefore: "00:00" });
  const [a, b] = [u.stays[0]!, u.stays[1]!];
  const d = { day: TODAY };
  refused(await orderAll(u, d), 409, "late_order");
  refused(await orderOne(u, a.id, d), 409, "late_order");
  assert.equal(ok(await orderOne(u, a.id, { ...d, confirmLate: true })).late, true);
  ok(await orderOne(u, a.id, { ...d, version: 1, decision: "fasting" }));
  ok(await orderOne(u, b.id, { ...d, decision: "none", reason: "Repas de la famille" }));
  const late = await unit(1, { orderBefore: "23:59", orderDayBefore: true });
  refused(await orderOne(late, late.stays[0]!.id, d), 409, "late_order");
  // Régime changé après l'heure limite : enregistré tout de suite, signalé à la cuisine et à l'agent.
  ok(await orderOne(late, late.stays[0]!.id, { ...d, confirmLate: true }));
  const r = ok(await diet(late.stays[0]!.id, "ESSAI-A"), 201);
  assert.equal(r.toCall[0].serviceCode, late.meal);
  assert.equal((await sheet(late, TODAY)).lines[0].late, true);
});

test("distribution : servi, refusé ou non remis ; deux agents ; correction avec un motif", async () => {
  const u = await unit(3);
  const d = { day: TODAY };
  ok(await orderAll(u, d), 201);
  const rows = (await wardView(u, TODAY)).lines as {
    stayId: string;
    order: { id: string; version: number };
  }[];
  const item = (i: number, outcome: string, reason?: string) => ({
    orderId: rows[i]!.order.id,
    version: rows[i]!.order.version,
    outcome,
    ...(reason ? { reason } : {}),
  });
  refused(await outcomes(u, [item(0, "served")]), 409, "not_prepared");
  ok(await prepare(u, TODAY));
  refused(await outcomes(u, [item(0, "refused")]), 400, "validation_error");
  refused(await outcomes(u, [item(0, "served"), item(0, "served")]), 400, "validation_error");
  refused(await outcomes(u, [item(0, "served")], undefined, TOMORROW), 400, "too_early");
  refused(await outcomes(u, [{ ...item(0, "served"), version: 9 }]), 409, "order_changed");
  refused(await outcomes(u, [{ ...item(0, "served"), orderId: randomUUID() }]), 404, "not_found");
  const both = await Promise.all([
    outcomes(u, [item(0, "served"), item(1, "refused", "N'a pas faim")]),
    outcomes(u, [item(1, "served"), item(0, "served")], NURSE2),
  ]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  refused(
    both.find((r) => r.status === 409)!,
    409,
    "already_recorded",
  );
  refused(await orderOne(u, rows[0]!.stayId, { ...d, version: 1 }), 409, "already_recorded");
  // La cuisine voit le résultat, pas le motif.
  const seen = await sheet(u, TODAY);
  assert.equal(JSON.stringify(seen).includes("faim"), false);
  const undo = (id: string, reason = "Erreur de ligne") =>
    w.call("nurse", "POST", `${M}/orders/${id}/outcome/void`, { reason });
  ok(await undo(rows[0]!.order.id));
  refused(await undo(rows[0]!.order.id), 409, "no_outcome");
  refused(await undo(rows[0]!.order.id, "x"), 400, "validation_error");
  refused(await undo(randomUUID()), 404, "not_found");
  ok(await outcomes(u, [item(2, "not_served", "Plateau jamais arrivé")]));
});

test("plateau dépassé : allergie signalée après la préparation, il n'est pas noté distribué sans explication", async () => {
  const u = await unit(1);
  const s = u.stays[0]!;
  ok(await orderOne(u, s.id, { day: TODAY }));
  ok(await prepare(u, TODAY));
  await allergy(s.patientId, "arachide", "Essai");
  const o = (await lineOf(u, s.id, TODAY)).order as { id: string; version: number };
  const item = { orderId: o.id, version: o.version, outcome: "served" };
  refused(await outcomes(u, [item]), 409, "tray_outdated");
  ok(await prepare(u, TODAY));
  ok(await outcomes(u, [item]));
  // Un plateau distribué ne change plus : la suite du séjour ne réécrit pas ce qui a été servi.
  ok(await diet(s.id, "ESSAI-B"), 201);
  assert.deepEqual((await sheet(u, TODAY)).lines[0].changes, []);
});

test("menus : les deux langues, par régime, modifiables et effaçables", async () => {
  const u = await unit(1);
  const put = (over: object) =>
    w.call("kitchen", "PUT", `${M}/menus`, {
      day: TOMORROW,
      serviceCode: u.meal,
      dietCode: null,
      textFr: "Menu fictif",
      textAr: "قائمة تجريبية",
      ...over,
    });
  assert.equal(ok(await put({})).menus.length, 1);
  assert.equal(ok(await put({ dietCode: "ESSAI-A", textFr: "Autre menu fictif" })).menus.length, 2);
  refused(await put({ textAr: "" }), 400, "validation_error");
  refused(await put({ dietCode: "NON" }), 400, "unknown_diet");
  refused(await put({ day: day(-1) }), 400, "past_day");
  assert.equal((await wardView(u)).menus.length, 2);
  assert.equal(ok(await put({ textFr: "", textAr: "" })).menus.length, 1);
});

test("jour passé : la feuille reste celle qui a été préparée", async () => {
  const u = await unit(1);
  const s = u.stays[0]!;
  ok(await orderOne(u, s.id, { day: TODAY }));
  ok(await prepare(u, TODAY));
  for (const table of ["orders", "sheets"])
    await w.db.owner.query(`update meals.${table} set day = $1 where service_code = $2`, [
      day(-1),
      u.meal,
    ]);
  await w.db.owner.query(
    "update hosp.stays set status = 'discharged', exited_at = now() where id = $1",
    [s.id],
  );
  const seen = await sheet(u, day(-1));
  assert.deepEqual([seen.open, seen.trays, seen.changes], [false, 1, 0]);
  assert.equal(seen.lines[0].bedCode, s.bed);
  const row = (await wardView(u, day(-1))).lines[0];
  ok(
    await outcomes(
      u,
      [{ orderId: row.order.id, version: row.order.version, outcome: "served" }],
      undefined,
      day(-1),
    ),
  );
});

test("dossier fusionné pendant le séjour : l'allergie de l'autre dossier arrive en cuisine", async () => {
  const u = await unit(1);
  const s = u.stays[0]!;
  ok(await orderOne(u, s.id));
  const other = await w.db.owner.query<{ id: string }>(
    `insert into identity.patients select (jsonb_populate_record(p, jsonb_build_object('id', gen_random_uuid(), 'identifier', 'T-FUSION'))).*
       from identity.patients p where id = $1 returning id`,
    [s.patientId],
  );
  await allergy(other.rows[0]!.id, "arachide", "Essai");
  await w.db.owner.query(
    "update identity.patients set status = 'merged', merged_into = $2 where id = $1",
    [s.patientId, other.rows[0]!.id],
  );
  assert.equal((await sheet(u)).lines[0].allergies.length, 1);
});
