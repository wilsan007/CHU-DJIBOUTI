import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { getReminderContact } from "../src/modules/identity/interface.ts";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import { makeCaller, type Caller } from "./support/scenario.ts";

let db: TestDatabase;
let t: TestApp;
let call: Caller;
before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
});
after(async () => {
  await t.close();
  await db.drop();
});

async function create(fields: Record<string, unknown>) {
  const res = await call("reception", "POST", "/api/patients", {
    sex: "female",
    confirmNotDuplicate: true,
    ...fields,
  });
  assert.equal(res.status, 201, res.raw);
  return res.body as { id: string; identifier: string };
}
const pairs = async (): Promise<string[][]> => {
  const res = await call("admin", "GET", "/api/patients/duplicates");
  assert.equal(res.status, 200, res.raw);
  return res.body.pairs.map((p: { patients: { identifier: string }[] }) =>
    p.patients.map((x) => x.identifier).sort(),
  );
};
const merge = (survivorId: string, mergedId: string) =>
  call("admin", "POST", "/api/patients/merge", { survivorId, mergedId, reason: "même personne" });

test("doublons proposés : point commun exact, noms proches ; jumeaux écartés une fois pour toutes", async () => {
  const one = await create({
    givenName: "Hodan",
    familyName: "Warsame Ali",
    birthDate: "1990-04-02",
    phone: "77 10 00 01",
  });
  const two = await create({
    givenName: "Hodane",
    familyName: "Warsame Ali",
    birthDate: "1991-01-01",
    phone: "77 10 00 01",
  });
  const twinA = await create({
    givenName: "Hasna",
    familyName: "Robleh Guedi",
    birthDate: "2015-06-06",
  });
  const twinB = await create({
    givenName: "Hasno",
    familyName: "Robleh Guedi",
    birthDate: "2015-06-06",
  });
  // Jamais proposés : autre sexe, âge trop différent, nom sans rapport.
  await create({
    givenName: "Hodan",
    familyName: "Warsame Ali",
    birthDate: "1990-04-02",
    phone: "77 10 00 01",
    sex: "male",
  });
  await create({
    givenName: "Hodan",
    familyName: "Warsame Ali",
    birthDate: "1960-04-02",
    phone: "77 10 00 01",
  });
  await create({
    givenName: "Zeinab",
    familyName: "Farah",
    birthDate: "1990-04-02",
    phone: "77 10 00 01",
  });

  const same = [one.identifier, two.identifier].sort();
  const twins = [twinA.identifier, twinB.identifier].sort();
  assert.deepEqual((await pairs()).sort(), [same, twins].sort());
  const short = await call("admin", "GET", "/api/patients/duplicates?limit=1");
  assert.equal(short.body.pairs.length, 1);
  assert.equal(short.body.more, true);

  for (const ids of [
    [twinB.id, twinA.id],
    [twinA.id, twinB.id],
  ]) {
    const res = await call("admin", "POST", "/api/patients/distinct", {
      firstId: ids[0],
      secondId: ids[1],
    });
    assert.equal(res.status, 204, res.raw);
  }
  assert.deepEqual(await pairs(), [same]);
  const audit = await db.owner.query("select 1 from audit.log where action = 'patient.distinct'");
  assert.equal(audit.rows.length, 1, "répéter la décision ne la trace pas deux fois");

  assert.equal((await merge(one.id, two.id)).status, 200);
  assert.deepEqual(await pairs(), []);
  assert.equal(
    (await call("admin", "POST", "/api/patients/distinct", { firstId: one.id, secondId: two.id }))
      .status,
    409,
    "dossier déjà fusionné",
  );
  assert.equal(
    (await call("admin", "POST", "/api/patients/distinct", { firstId: one.id, secondId: one.id }))
      .status,
    400,
  );
  assert.equal(
    (
      await call("admin", "POST", "/api/patients/distinct", {
        firstId: one.id,
        secondId: "00000000-0000-4000-8000-000000000000",
      })
    ).status,
    404,
  );
  for (const role of ["reception", "doctor"] as const) {
    assert.equal((await call(role, "GET", "/api/patients/duplicates")).status, 403);
    assert.equal((await call(role, "POST", "/api/patients/distinct", {})).status, 403);
  }
});

test("comparer deux dossiers : des nombres, jamais de contenu médical ; suit une fusion", async () => {
  const a = await create({ givenName: "Compare", familyName: "Premier", birthDate: "1980-01-01" });
  const b = await create({ givenName: "Compare", familyName: "Second", birthDate: "1980-01-01" });
  const url = `/api/patients/compare?a=${a.identifier}&b=${b.id}`;
  const res = await call("admin", "GET", url);
  assert.equal(res.status, 200, res.raw);
  assert.deepEqual(
    res.body.patients.map((p: { identifier: string }) => p.identifier),
    [a.identifier, b.identifier],
  );
  assert.equal(res.body.patients[0].consultations, 0);
  assert.equal(res.body.patients[0].inBed, false);
  assert.equal(res.body.patients[0].lastActivity, null);
  assert.equal((await call("reception", "GET", url)).status, 403);
  assert.equal((await call("admin", "GET", `/api/patients/compare?a=${a.id}`)).status, 400);
  assert.equal(
    (await call("admin", "GET", `/api/patients/compare?a=${a.id}&b=999999`)).status,
    404,
  );
  await merge(a.id, b.id);
  const after = await call("admin", "GET", url);
  assert.equal(after.body.patients[1].id, a.id);
  assert.equal(after.body.patients[1].redirectedFrom, b.identifier);
});

test("fusion : le refus des rappels et le téléphone suivent le dossier conservé", async () => {
  const keep = await create({ givenName: "Garde", familyName: "Rappel", birthDate: "1970-01-01" });
  const old = await create({
    givenName: "Ancien",
    familyName: "Rappel",
    birthDate: "1970-01-01",
    phone: "77 20 00 01",
  });
  await call("reception", "PUT", `/api/patients/${old.id}/preferences`, { reminderOptOut: true });
  const res = await merge(keep.id, old.id);
  assert.equal(res.body.reminderOptOut, true);
  assert.equal(res.body.phone, "77 20 00 01");
  const seen = await call("reception", "GET", `/api/patients/${old.identifier}`);
  assert.equal(seen.body.reminderOptOut, true);

  // Refus donné APRÈS la fusion : un rendez-vous pris avec l'ancien dossier le respecte aussi.
  const keep2 = await create({
    givenName: "Garde",
    familyName: "Suivant",
    birthDate: "1970-01-01",
    phone: "77 20 00 02",
  });
  const old2 = await create({
    givenName: "Ancien",
    familyName: "Suivant",
    birthDate: "1970-01-01",
    phone: "77 20 00 03",
  });
  await merge(keep2.id, old2.id);
  assert.deepEqual(await getReminderContact(db.app, old2.id), {
    phone: "77 20 00 02",
    optOut: false,
    deceased: false,
  });
  await call("reception", "PUT", `/api/patients/${keep2.id}/preferences`, { reminderOptOut: true });
  assert.equal((await getReminderContact(db.app, old2.id))?.optOut, true);
});

test("une mère et son enfant ne se fusionnent pas, même par un ancien dossier", async () => {
  const mother = await create({ givenName: "Maman", familyName: "Lien", birthDate: "1990-01-01" });
  const child = await create({ givenName: "Enfant", familyName: "Lien", birthDate: "2020-01-01" });
  const other = await create({ givenName: "Maman", familyName: "Lien", birthDate: "1990-01-01" });
  await db.owner.query(
    "insert into identity.relations (patient_id, related_id, kind, created_by) values ($1, $2, 'mother', 'test')",
    [child.id, mother.id],
  );
  const refused = await merge(mother.id, child.id);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.code, "mother_and_child");
  assert.equal((await merge(other.id, mother.id)).status, 200);
  assert.equal((await merge(child.id, other.id)).body.error.code, "mother_and_child");
});

test("corriger une identité : motif, ancienne valeur gardée, recherche à jour", async () => {
  const p = await create({
    givenName: "Fatuma",
    familyName: "Erreur",
    birthDate: "1988-08-08",
    phone: "77 30 00 01",
  });
  const url = `/api/patients/${p.identifier}`;
  const good = {
    givenName: "Fatouma",
    familyName: "Corrigée",
    sex: "female",
    birthDate: "1988-08-09",
    phone: null,
    reason: "erreur de saisie",
  };
  assert.equal((await call("doctor", "PUT", url, good)).status, 403);
  assert.equal((await call("reception", "PUT", url, { ...good, reason: "" })).status, 400);
  assert.equal(
    (await call("reception", "PUT", url, { ...good, birthDate: "2999-01-01" })).status,
    400,
  );
  assert.equal((await call("reception", "PUT", url, { ...good, phone: "abc" })).status, 400);
  assert.equal((await call("reception", "PUT", "/api/patients/999999", good)).status, 404);
  const res = await call("reception", "PUT", url, good);
  assert.equal(res.status, 200, res.raw);
  assert.equal(res.body.givenName, "Fatouma");
  assert.equal(res.body.phone, null);
  assert.equal((await call("reception", "PUT", url, good)).body.error.code, "nothing_changed");

  const found = await call("reception", "GET", "/api/patients?q=Corrigee");
  assert.equal(found.body.results[0].identifier, p.identifier);
  const past = await call("reception", "GET", `${url}/corrections`);
  assert.deepEqual(past.body.corrections[0].before, {
    given_name: "Fatuma",
    family_name: "Erreur",
    birth_date: "1988-08-08",
    phone: "77 30 00 01",
  });
  assert.equal(past.body.corrections[0].reason, "erreur de saisie");
  assert.equal((await call("doctor", "GET", `${url}/corrections`)).status, 403);
  assert.equal((await call("reception", "GET", "/api/patients/999999/corrections")).status, 404);
  const audit = await db.owner.query(
    "select detail from audit.log where action = 'patient.correct' and patient_id = $1",
    [p.id],
  );
  assert.deepEqual(audit.rows[0].detail, {
    fields: ["given_name", "family_name", "birth_date", "phone"],
  });
  await assert.rejects(db.owner.query("delete from identity.corrections"), /ne se modifie/);

  const estimated = await call("reception", "PUT", url, {
    ...good,
    ageEstimated: true,
  });
  assert.equal(estimated.body.ageEstimated, true);

  const unknown = await call("nurse", "POST", "/api/patients/provisional", { sex: "female" });
  assert.equal(
    (await call("reception", "PUT", `/api/patients/${unknown.body.id}`, good)).body.error.code,
    "provisional_patient",
  );
  const other = await create({
    givenName: "Autre",
    familyName: "Dossier",
    birthDate: "1988-08-08",
  });
  await merge(other.id, p.id);
  assert.equal((await call("reception", "PUT", url, good)).body.error.code, "patient_merged");
});

test("reprise : fichier d'un tableur français (points-virgules, JJ/MM/AAAA) ; colonnes en cause nommées", async () => {
  const csv =
    "\ufeffid_externe;prenom;nom;sexe;date_naissance;age_estime;telephone\r\n" +
    "F-1;Kadra;Tableur;F;02/03/1981;;77 40 00 01\r\n" +
    "F-2;Kadra;Tableur;F;02/03/1981;;\r\n" +
    "F-3;Idriss;Tableur;X;31/02/1981;;\r\n";
  const dry = await call("admin", "POST", "/api/patients/import", csv);
  assert.equal(dry.status, 200, dry.raw);
  assert.equal(dry.body.created, 1);
  assert.deepEqual(dry.body.invalid[0].columns.sort(), ["date_naissance", "sexe"]);
  assert.equal(dry.body.duplicates[0].candidates[0].line, 2, "ressemble à la ligne 2 du fichier");
  await call("admin", "POST", "/api/patients/import?apply=true", csv);
  const found = await call("reception", "GET", "/api/patients?q=77400001");
  assert.equal(found.body.results[0].birthDate, "1981-03-02");
});
