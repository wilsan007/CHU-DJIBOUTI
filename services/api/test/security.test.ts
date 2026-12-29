import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { generateKeyPair, SignJWT } from "jose";
import { createTokenVerifier, InvalidTokenError } from "../src/auth/jwt.ts";
import { ROLES } from "../src/auth/permissions.ts";
import { RateLimiter } from "../src/common/rate-limit.ts";
import { detectUnusualReading } from "../src/modules/security/alerts.ts";
import { productionProblems } from "../src/production.ts";
import { AUDIENCE, createTestApp, ISSUER, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import { makeCaller, newPatient, type Caller } from "./support/scenario.ts";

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
beforeEach(async () => {
  await db.owner.query("delete from security.alerts");
  await db.owner.query(
    "update security.settings set searches_per_minute = 60, patients_per_hour = 60, patients_per_day = 200",
  );
});

const setLimits = (searchesPerMinute: number, patientsPerHour: number, patientsPerDay: number) =>
  call("admin", "PUT", "/api/security/settings", {
    searchesPerMinute,
    patientsPerHour,
    patientsPerDay,
  });
/** Compte connu qui a ouvert `n` dossiers différents, il y a `minutes` minutes. */
const reads = async (user: string, n: number, minutes: number, action = "patient.read") => {
  await call("doctor", "GET", "/api/me", undefined, user);
  await db.app.query(
    `insert into audit.log (at, actor_id, action, entity_type, patient_id)
     select now() - make_interval(mins => $3), $1, $4, 'patient', gen_random_uuid() from generate_series(1, $2::int)`,
    [user, n, minutes, action],
  );
};
const alerts = async (state = "open") =>
  (await call("admin", "GET", `/api/security/alerts?state=${state}`)).body as {
    total: number;
    alerts: { id: string; kind: string; observed: number; userName: string; mine: boolean }[];
  };

test("limite de débit : fenêtre glissante, un refus ne prolonge pas l'attente, chacun a la sienne", () => {
  const l = new RateLimiter(60_000);
  assert.equal(l.take("a", 2, 0).allowed, true);
  assert.equal(l.take("a", 2, 10_000).allowed, true);
  assert.deepEqual(l.take("a", 2, 20_000), { allowed: false, retryAfter: 40, firstRefusal: true });
  assert.deepEqual(l.take("a", 2, 59_500), { allowed: false, retryAfter: 1, firstRefusal: false });
  assert.equal(l.take("b", 2, 59_500).allowed, true, "une autre personne n'est pas touchée");
  assert.equal(l.take("a", 2, 60_001).allowed, true);
  assert.equal(l.take("a", 2, 60_002).firstRefusal, true, "nouvel épisode");
  // Limite abaissée alors que trois demandes sont déjà dans la fenêtre : il faut en attendre deux.
  const m = new RateLimiter(60_000);
  for (const at of [0, 1000, 2000]) m.take("a", 5, at);
  assert.equal(m.take("a", 2, 3000).retryAfter, 58);
});

test("recherche de patients : au-delà de la limite, 429 avec l'attente, une alerte ; les autres agents continuent", async () => {
  assert.equal((await setLimits(10, 60, 200)).status, 200);
  const search = (sub: string) =>
    call("reception", "GET", "/api/patients?q=moussa", undefined, sub);
  for (let i = 0; i < 10; i += 1) assert.equal((await search("curieux")).status, 200);
  const refused = await search("curieux");
  assert.equal(refused.status, 429, refused.raw);
  assert.equal(refused.body.error.code, "too_many_searches");
  assert.match(refused.body.error.message, /Réessayez dans \d+ s/);
  const raw = await t.app.inject({
    method: "GET",
    url: "/api/patients?q=moussa",
    headers: { authorization: `Bearer ${await t.token(["reception"], { sub: "curieux" })}` },
  });
  assert.ok(Number(raw.headers["retry-after"]) > 0);
  assert.equal((await search("collegue")).status, 200);
  // Une ouverture directe de dossier reste possible : on freine la recherche, pas le soin.
  const p = await newPatient(call, "Libre");
  assert.equal(
    (await call("reception", "GET", `/api/patients/${p.id}`, undefined, "curieux")).status,
    200,
  );
  const open = await alerts();
  assert.deepEqual(
    open.alerts.map((a) => [a.kind, a.userName, a.observed]),
    [["search_rate", "user-reception", 1]],
    "une alerte, pas une par refus",
  );
});

test("lecture inhabituelle : par heure et par jour, une alerte ouverte par personne, jamais de blocage", async () => {
  await setLimits(60, 5, 12);
  await reads("dr-heure", 5, 10);
  await reads("dr-heure", 2, 10, "consultation.read");
  await reads("dr-jour", 4, 10);
  await reads("dr-jour", 9, 300);
  await reads("dr-normal", 4, 10);
  await reads("dr-hier", 50, 60 * 25);
  // Écrire n'est pas lire ; le patient qui lit son propre espace et les tâches du système ne sont pas des agents.
  await reads("dr-ecrit", 30, 5, "consultation.sign");
  await reads("patient:1", 30, 5, "lab.read");
  await reads("system:x", 30, 5);

  const told: string[] = [];
  assert.equal(await detectUnusualReading(db.app, (a) => told.push(`${a.kind}:${a.userId}`)), 2);
  assert.deepEqual(told.sort(), ["day_volume:dr-jour", "hour_volume:dr-heure"]);
  let open = await alerts();
  assert.deepEqual(open.alerts.map((a) => [a.kind, a.observed]).sort(), [
    ["day_volume", 13],
    ["hour_volume", 7],
  ]);

  // Le volume augmente : la même alerte grandit.
  await reads("dr-heure", 3, 1);
  assert.equal(await detectUnusualReading(db.app), 0);
  open = await alerts();
  assert.equal(open.total, 2);
  assert.equal(open.alerts.find((a) => a.kind === "hour_volume")?.observed, 10);
  assert.equal(
    (await call("doctor", "GET", "/api/me", undefined, "dr-heure")).status,
    200,
    "personne n'est bloqué",
  );

  const id = open.alerts.find((a) => a.kind === "hour_volume")?.id as string;
  const detail = await call("direction", "GET", `/api/security/alerts/${id}`);
  assert.equal(detail.status, 200, detail.raw);
  assert.deepEqual(detail.body.actions, [
    { action: "patient.read", count: 8 },
    { action: "consultation.read", count: 2 },
  ]);
  assert.ok(detail.body.hours.length >= 1);
  assert.equal(/patientId|patient_id/.test(detail.raw), false, "aucun dossier nommé");
});

test("classer une alerte : explication obligatoire, jamais la sienne, une seule fois ; le compte repart de zéro", async () => {
  // Au-dessus des lectures laissées par le test précédent (le journal ne s'efface pas).
  await setLimits(60, 20, 200);
  await reads("dr-garde", 21, 10);
  await detectUnusualReading(db.app);
  const id = (await alerts()).alerts[0]?.id as string;
  const url = `/api/security/alerts/${id}/review`;
  const ok = { outcome: "explained", note: "Remplaçait deux collègues aux urgences" };
  assert.equal((await call("admin", "POST", url, { outcome: "explained" })).status, 400);
  assert.equal((await call("admin", "POST", url, { ...ok, note: "  ok  " })).status, 400);
  assert.equal((await call("admin", "POST", url, { ...ok, outcome: "autre" })).status, 400);
  const own = await call("admin", "POST", url, ok, "dr-garde");
  assert.equal(own.body.error.code, "own_alert");
  assert.equal((await call("admin", "POST", url, ok)).status, 200);
  assert.equal((await call("direction", "POST", url, ok)).body.error.code, "alert_reviewed");
  assert.equal((await alerts()).total, 0);
  assert.equal((await alerts("reviewed")).total, 1);

  // Déjà expliqué : les mêmes lectures ne relancent pas d'alerte ; de nouvelles, oui.
  assert.equal(await detectUnusualReading(db.app), 0);
  await reads("dr-garde", 19, 0);
  assert.equal(await detectUnusualReading(db.app), 0);
  await reads("dr-garde", 1, 0);
  assert.equal(await detectUnusualReading(db.app), 1);
  assert.equal((await alerts()).alerts[0]?.observed, 20);

  const audit = await db.owner.query<{ action: string }>(
    "select action from audit.log where entity_type = 'security_alert' and entity_id = $1 order by id",
    [id],
  );
  assert.deepEqual(
    audit.rows.map((r) => r.action),
    ["security.alert", "security.alert.review"],
  );
});

test("droits : alertes à l'administration et à la direction, accès d'urgence à la direction, limites à l'administration", async () => {
  for (const role of ROLES) {
    const get = async (path: string) => (await call(role, "GET", `/api/security/${path}`)).status;
    const both = role === "admin" || role === "direction" ? 200 : 403;
    assert.equal(await get("alerts"), both, role);
    assert.equal(await get("settings"), both, role);
    assert.equal(await get("accesses"), role === "direction" ? 200 : 403, role);
    if (role !== "admin")
      assert.equal(
        (
          await call(role, "PUT", "/api/security/settings", {
            searchesPerMinute: 600,
            patientsPerHour: 1000,
            patientsPerDay: 5000,
          })
        ).status,
        403,
        role,
      );
  }
});

test("limites : bornes, jour jamais sous l'heure, ancienne et nouvelle valeur dans l'audit", async () => {
  for (const bad of [
    [5, 60, 200],
    [60, 2, 200],
    [60, 60, 59],
    [60.5, 60, 200],
  ] as [number, number, number][])
    assert.equal((await setLimits(...bad)).status, 400, String(bad));
  const saved = await setLimits(30, 40, 120);
  assert.equal(saved.status, 200, saved.raw);
  assert.equal(saved.body.patientsPerHour, 40);
  assert.equal(saved.body.updatedBy, "user-admin");
  const last = await db.owner.query<{ detail: { before: object; after: object } }>(
    "select detail from audit.log where action = 'security.settings' order by id desc limit 1",
  );
  assert.deepEqual(last.rows[0]?.detail, {
    before: { searchesPerMinute: 60, patientsPerHour: 60, patientsPerDay: 200 },
    after: { searchesPerMinute: 30, patientsPerHour: 40, patientsPerDay: 120 },
  });
});

test("accès d'urgence : la direction lit le motif sans le nom, donne un avis, le corrige sans effacer le premier", async () => {
  const p = await newPatient(call, "Secret");
  const reason = "Malaise en salle d'attente, médecin traitant absent";
  const opened = await call(
    "doctor",
    "POST",
    `/api/lab/patients/${p.id}/emergency-access`,
    { reason },
    "dr-tiers",
  );
  assert.equal(opened.status, 201, opened.raw);
  await call("doctor", "GET", `/api/lab/patients/${p.id}/results`, undefined, "dr-tiers");

  const list = await call("direction", "GET", "/api/security/accesses");
  assert.equal(list.body.total, 1, list.raw);
  assert.equal(list.raw.includes("Malaise"), false, "le motif n'est lu qu'à l'ouverture, tracée");
  const row = list.body.accesses[0];
  assert.equal(row.patient, p.identifier);
  assert.equal(row.patientName, null);

  const url = `/api/security/accesses/${row.id}`;
  const detail = await call("direction", "GET", url);
  assert.equal(detail.body.reason, reason);
  assert.equal(detail.raw.includes("Secret"), false, "pas de nom");
  assert.ok(detail.body.reads >= 1, "analyses réellement relues pendant l'accès");
  const traced = await db.owner.query(
    "select 1 from audit.log where action = 'security.access.read' and patient_id = $1",
    [p.id],
  );
  assert.equal(traced.rowCount, 1);

  const review = (body: object, sub?: string) =>
    call("direction", "POST", `${url}/review`, body, sub);
  assert.equal((await review({ outcome: "misuse" })).status, 400, "un reproche s'explique");
  assert.equal(
    (await review({ outcome: "justified" }, "dr-tiers")).body.error.code,
    "own_access",
    "jamais son propre accès",
  );
  assert.equal((await review({ outcome: "question", note: "Demander au service" })).status, 200);
  assert.equal(
    (await call("direction", "GET", "/api/security/accesses")).body.accesses[0].outcome,
    "question",
    "reste à relire",
  );
  assert.equal((await review({ outcome: "justified" })).status, 200);
  assert.equal((await call("direction", "GET", "/api/security/accesses")).body.total, 0);
  const done = await call("direction", "GET", "/api/security/accesses?state=reviewed");
  assert.equal(done.body.accesses[0].outcome, "justified");
  assert.deepEqual(
    (await call("direction", "GET", url)).body.reviews.map((r: { outcome: string }) => r.outcome),
    ["justified", "question"],
  );
  await assert.rejects(
    db.app.query("update security.access_reviews set outcome = 'justified'"),
    /permission denied/,
  );
  assert.equal((await call("direction", "GET", "/api/security/accesses/999999")).status, 404);
  assert.equal((await call("direction", "GET", "/api/security/accesses/abc")).status, 400);
});

test("supervision : le nombre d'alertes à lire est publié, sans aucun nom", async () => {
  await setLimits(60, 100, 200);
  await reads("dr-metrique", 101, 5);
  await detectUnusualReading(db.app);
  const res = await t.app.inject({ method: "GET", url: "/metrics" });
  assert.match(res.body, /^chu_security_alerts_open 1$/m);
  assert.equal(res.body.includes("dr-metrique"), false);
});

test("production : un jeton de compte d'essai ou du client de test est refusé ; ailleurs, il passe", async () => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const sign = (claims: Record<string, unknown>) =>
    new SignJWT({ realm_access: { roles: ["doctor"] }, ...claims })
      .setProtectedHeader({ alg: "RS256" })
      .setSubject("s1")
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setExpirationTime("5m")
      .sign(privateKey);
  const base = { issuer: ISSUER, audience: AUDIENCE, keys: async () => publicKey };
  const prod = createTokenVerifier({ ...base, refuseTestAccounts: true });
  const dev = createTokenVerifier(base);
  const real = await sign({ preferred_username: "a.exemple", azp: "chu-web" });
  assert.equal((await prod(real)).name, "a.exemple");
  for (const bad of [
    await sign({ preferred_username: "dev-doctor", azp: "chu-web" }),
    await sign({ preferred_username: "a.exemple", azp: "chu-dev-cli" }),
  ]) {
    await assert.rejects(prod(bad), InvalidTokenError);
    assert.equal((await dev(bad)).id, "s1");
  }
});

test("production : un réglage d'essai empêche le démarrage, sans écrire aucune valeur", () => {
  const good = {
    CHU_ENV: "prod",
    AUTH_ISSUER: "https://chu.example/auth/realms/chu",
    DATABASE_URL: "postgres://chu_app:motdepasse-long-de-test@base/chu",
    KEYCLOAK_ADMIN_CLIENT_SECRET: "secret-long-de-test-1",
    PORTAL_JWT_SECRET: "x".repeat(40),
    TRUST_PROXY: "true",
  };
  assert.deepEqual(productionProblems(good), []);
  const bad = {
    CHU_ENV: "prod",
    AUTH_ISSUER: "http://localhost:8081/realms/chu",
    DATABASE_URL: "postgres://chu_app:court@base/chu",
    KEYCLOAK_ADMIN_CLIENT_SECRET: "essai",
    PORTAL_JWT_SECRET: "x".repeat(40),
    SMS_LOG_CONTENT: "oui",
    CHU_DEBUG_ERRORS: "1",
  };
  const problems = productionProblems(bad);
  assert.equal(problems.length, 6);
  assert.equal(/court|essai/.test(problems.join(" ")), false);
  assert.deepEqual(productionProblems({ ...bad, CHU_ENV: "dev" }), []);
  assert.equal(productionProblems({ CHU_ENV: "prod" }).length, 2, "réglages absents");
});

test("lecture inhabituelle : parcourir des patients par le journal d'audit alerte aussi", async () => {
  await setLimits(60, 25, 200);
  await reads("adm-journal", 26, 5, "audit.read");
  const told: string[] = [];
  await detectUnusualReading(db.app, (a) => told.push(a.userId));
  assert.ok(told.includes("adm-journal"));
});
