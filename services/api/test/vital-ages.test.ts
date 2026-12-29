import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { addDays, localDate } from "../src/common/time.ts";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import { admitPatient, importCatalogs, makeCaller, type Caller } from "./support/scenario.ts";

// Seuils des constantes selon l'âge (P2-09). Toutes les valeurs et tous les âges sont fictifs : aucun n'est une référence médicale.
process.env.CONSULTATION_PAYMENT_REQUIRED = "false";

let db: TestDatabase;
let t: TestApp;
let call: Caller;
const DR = "dr-ages";
const URL = "/api/catalog/vital-limits";
const signed = { validatedBy: "Comité fictif", validatedOn: "2026-11-02" };
/** Pouls : 150 est habituel avec les seuils généraux (40 à 180), pas dans cette tranche. */
const range = { hardMin: 10, hardMax: 300, warnMin: 60, warnMax: 100 };
const infant = { ...range, ageMinDays: 0, ageMaxDays: 100, ...signed };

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
URG-T,Accueil des urgences,استقبال الطوارئ,3000,URG,consultation,Responsable test,2026-11-01
`,
  );
  assert.equal(acts.body.rejected.length, 0, acts.raw);
});
after(async () => {
  await t.close();
  await db.drop();
});

const today = () => localDate(new Date());
let count = 0;
async function person(age: { birthDate: string } | { estimatedAge: number }): Promise<string> {
  count += 1;
  const res = await call("reception", "POST", "/api/patients", {
    givenName: "Age",
    familyName: `Fictif${count}`,
    sex: "male",
    confirmNotDuplicate: true,
    ...age,
  });
  assert.equal(res.status, 201, res.raw);
  return res.body.id;
}
const bornDaysAgo = (days: number) => person({ birthDate: addDays(today(), -days) });

/** Mesure en consultation : 201 si habituelle, 409 à confirmer, 400 impossible. */
async function consult(patientId: string) {
  const adm = await admitPatient(call, patientId);
  const c = await call(
    "doctor",
    "POST",
    "/api/consultations",
    { patientId, encounterId: adm.encounter.id },
    DR,
  );
  assert.equal(c.status, 201, c.raw);
  return (value: number, kind = "pulse") =>
    call("doctor", "POST", `/api/consultations/${c.body.id}/vitals`, { kind, value }, DR);
}
const add = (body: object, kind = "pulse") => call("admin", "POST", `${URL}/${kind}/ages`, body);
const ages = async () => (await call("doctor", "GET", URL)).body.ages;
const clear = async () => {
  for (const r of await ages())
    assert.equal((await call("admin", "DELETE", `${URL}/${r.kind}/ages/${r.id}`)).status, 200);
};

test("livré sans aucune tranche : tous les âges suivent les seuils généraux", async () => {
  assert.deepEqual(await ages(), []);
  const measure = await consult(await bornDaysAgo(20));
  assert.equal((await measure(150)).status, 201);
});

test("même valeur, nourrisson et adulte : réponses différentes, seuils appliqués montrés", async () => {
  assert.equal((await add(infant)).status, 201);
  const baby = await consult(await bornDaysAgo(20));
  const adult = await consult(await person({ birthDate: "1985-04-12" }));
  const odd = await baby(150);
  assert.equal(odd.body.error.code, "value_needs_confirmation");
  assert.deepEqual(odd.body.error.details.limits.age, { minDays: 0, maxDays: 100 });
  assert.equal(odd.body.error.details.limits.warnMax, 100);
  assert.equal((await adult(150)).status, 201);
  // Bornes « impossibles » de la tranche, dans les deux sens : 15 est refusé à l'adulte (20 à 250), 280 aussi.
  assert.equal((await adult(280)).body.error.code, "vital_impossible");
  assert.equal((await baby(280)).body.error.code, "value_needs_confirmation");
  assert.equal((await baby(301)).body.error.code, "vital_impossible");
  // Une autre constante sans tranche garde ses seuils généraux.
  assert.equal((await baby(37, "temperature")).status, 201);
  const general = (await adult(200)).body.error.details.limits;
  assert.equal(general.age, null);
  await clear();
  assert.equal((await baby(150)).status, 201, "tranche retirée : seuils généraux");
});

test("bornes : début compris, fin non comprise ; âge estimé ou inconnu : seuils généraux", async () => {
  assert.equal((await add({ ...infant, ageMinDays: 10, ageMaxDays: 20 })).status, 201);
  for (const [days, status] of [
    [9, 201],
    [10, 409],
    [19, 409],
    [20, 201],
  ] as const)
    assert.equal((await (await consult(await bornDaysAgo(days)))(150)).status, status, `${days} j`);
  await clear();
  assert.equal((await add(infant)).status, 201);
  assert.equal((await (await consult(await bornDaysAgo(0)))(150)).status, 409, "jour de naissance");
  const guessed = await consult(await person({ estimatedAge: 0 }));
  assert.equal((await guessed(150)).status, 201, "âge estimé");
  await clear();
});

test("brouillon ignoré, puis appliqué une fois validé ; nom et date vont ensemble", async () => {
  const { validatedBy, validatedOn, ...draft } = infant;
  const baby = await consult(await bornDaysAgo(20));
  const made = await add(draft);
  assert.equal(made.status, 201, made.raw);
  assert.equal(made.body.validated, false);
  assert.equal((await baby(150)).status, 201, "brouillon sans effet");
  assert.equal((await add({ ...draft, validatedBy }, "spo2")).status, 400);
  assert.equal((await add({ ...draft, validatedOn }, "spo2")).status, 400);
  const url = `${URL}/pulse/ages/${made.body.id}`;
  assert.equal((await call("admin", "PUT", url, infant)).status, 200);
  assert.equal((await baby(150)).status, 409);
  assert.equal((await call("admin", "PUT", url, draft)).status, 200);
  assert.equal((await baby(150)).status, 201, "validation retirée : redevient un brouillon");
  await clear();
});

test("recouvrement refusé, tranches qui se suivent acceptées, même en même temps", async () => {
  assert.equal((await add({ ...infant, ageMinDays: 100, ageMaxDays: 200 })).status, 201);
  for (const [ageMinDays, ageMaxDays] of [
    [0, 101],
    [199, 300],
    [120, 130],
    [50, 400],
    [100, 200],
  ]) {
    const r = await add({ ...infant, ageMinDays, ageMaxDays });
    assert.equal(r.status, 409, `${ageMinDays}-${ageMaxDays}`);
    assert.equal(r.body.error.code, "age_range_overlap");
  }
  assert.equal((await add(infant, "spo2")).status, 201, "autre constante");
  const next = await add(infant);
  assert.equal(next.status, 201, "touche la suivante sans la recouvrir");
  const moved = { ...infant, ageMaxDays: 150 };
  const put = await call("admin", "PUT", `${URL}/pulse/ages/${next.body.id}`, moved);
  assert.equal(put.body.error.code, "age_range_overlap");
  await clear();
  const both = await Promise.all([add(infant), add({ ...infant, ageMaxDays: 50 })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  // La base refuse aussi une écriture qui ne passerait pas par l'API.
  await assert.rejects(
    db.app.query(
      `insert into catalog.vital_limits_by_age (kind, age_min_days, age_max_days, hard_min, hard_max, warn_min, warn_max)
       values ('pulse', 10, 20, 1, 4, 2, 3)`,
    ),
    { code: "23P01" },
  );
  await clear();
});

test("saisies refusées, droits et journal", async () => {
  for (const [wrong, code] of [
    [{ ageMinDays: 100 }, "invalid_age_range"],
    [{ warnMin: 100 }, "invalid_limits"],
    [{ hardMin: 61 }, "invalid_limits"],
  ] as const) {
    const r = await add({ ...infant, ...wrong });
    assert.deepEqual([r.status, r.body.error.code], [400, code]);
  }
  for (const wrong of [{ ageMinDays: -1 }, { ageMaxDays: 54_788 }, { ageMaxDays: 1.5 }])
    assert.equal((await add({ ...infant, ...wrong })).status, 400, JSON.stringify(wrong));
  assert.equal((await add({ ...infant, validatedOn: "2999-01-01" })).status, 400);
  assert.equal((await add(infant, "autre")).status, 404);
  const made = await add(infant);
  const url = `${URL}/pulse/ages/${made.body.id}`;
  for (const role of ["doctor", "nurse", "pharmacy", "reception", "direction"] as const) {
    assert.equal((await call(role, "POST", `${URL}/pulse/ages`, infant)).status, 403, role);
    assert.equal((await call(role, "PUT", url, infant)).status, 403, role);
    assert.equal((await call(role, "DELETE", url)).status, 403, role);
  }
  const other = `${URL}/spo2/ages/${made.body.id}`;
  assert.equal((await call("admin", "PUT", other, infant)).status, 404, "autre constante");
  assert.equal((await call("admin", "DELETE", other)).status, 404);
  assert.equal((await call("admin", "DELETE", url)).status, 200);
  assert.equal((await call("admin", "DELETE", url)).status, 404);
  const log = await db.owner.query<{ detail: { before: object | null; after: object | null } }>(
    "select detail from audit.log where action = 'catalog.vital-limits-age' order by id desc limit 2",
  );
  assert.equal(log.rows[0]?.detail.after, null);
  assert.equal((log.rows[0]?.detail.before as { warnMax: number }).warnMax, 100);
  assert.equal(log.rows[1]?.detail.before, null);
});

test("urgences : l'âge compte au moment de la mesure, même écrite le lendemain", async () => {
  assert.equal((await add({ ...infant, ageMaxDays: 10 })).status, 201);
  const patientId = await bornDaysAgo(10);
  const res = await call("nurse", "POST", "/api/emergency/arrivals", {
    payerCode: "DIRECT",
    actCode: "URG-T",
    patientId,
    arrivalMode: "walk",
  });
  assert.equal(res.status, 201, res.raw);
  const encounterId = res.body.encounter?.id ?? res.body.encounterId;
  const observe = (observedAt?: Date) =>
    call("nurse", "POST", `/api/emergency/visits/${encounterId}/observations`, {
      vitals: [{ kind: "pulse", value: 150 }],
      ...(observedAt ? { observedAt: observedAt.toISOString() } : {}),
    });
  assert.equal((await observe()).status, 201, "dix jours aujourd'hui : hors de la tranche");
  const before = await observe(new Date(Date.now() - 86_400_000));
  assert.equal(before.body.error.code, "value_needs_confirmation", before.raw);
  assert.deepEqual(before.body.error.details.kinds, ["pulse"]);
  assert.deepEqual(before.body.error.details.limits[0].age, { minDays: 0, maxDays: 10 });
  await clear();
});
