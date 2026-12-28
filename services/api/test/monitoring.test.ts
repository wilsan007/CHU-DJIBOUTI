import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { buildApp } from "../src/app.ts";
import { createPool } from "../src/db.ts";
import { Metrics } from "../src/metrics.ts";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import { makeCaller, newPatient, type Caller } from "./support/scenario.ts";

/** P8-01 : supervision. */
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

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-/i;
const infra = (file: string): string =>
  readFileSync(new URL(`../../../infra/monitoring/${file}`, import.meta.url), "utf8");
const scrape = async (app = t.app): Promise<string> => {
  const res = await app.inject({ url: "/metrics" });
  assert.equal(res.statusCode, 200);
  return res.body;
};
const value = (text: string, series: string): number => {
  const line = text.split("\n").find((l) => l.startsWith(`${series} `));
  assert.ok(line, `${series} absent`);
  return Number(line.slice(series.length + 1));
};

test("requêtes : comptées par modèle de route, sans identifiant ni adresse réelle", async () => {
  const p = await newPatient(call, "Mesure");
  await call("nurse", "GET", `/api/patients/${p.id}`);
  await call("nurse", "GET", `/api/patients/${p.id}`);
  await call("nurse", "GET", "/api/patients?q=NomTresPrive");
  await call("nurse", "GET", `/api/inconnu-${randomUUID()}/NomTresPrive`);
  const text = await scrape();
  assert.doesNotMatch(text, UUID);
  assert.ok(!text.includes("NomTresPrive") && !text.includes(p.identifier));
  assert.match(
    text,
    /chu_http_requests_total\{method="GET",route="\/api\/patients\/:\w+",status="200"\} 2/,
  );
  assert.match(text, /chu_http_requests_total\{method="GET",route="inconnue",status="404"\} 1/);
});

test("format : chaque mesure est annoncée une fois, d'un seul bloc ; l'histogramme est cohérent", async () => {
  const text = await scrape();
  const seen = new Set<string>();
  let current = "";
  for (const line of text.trim().split("\n")) {
    const type = /^# TYPE (\S+) (gauge|counter|histogram)$/.exec(line);
    if (type) {
      current = type[1] as string;
      assert.ok(!seen.has(current), `${current} annoncée deux fois`);
      seen.add(current);
    } else if (!line.startsWith("# HELP ")) {
      const m =
        /^([a-z_]+)(\{[a-z]+="(?:[^"\\]|\\.)*"(?:,[a-z]+="(?:[^"\\]|\\.)*")*\})? -?[\d.e+-]+$/.exec(
          line,
        );
      assert.ok(m, `ligne invalide : ${line}`);
      assert.equal((m[1] as string).replace(/_(bucket|sum|count)$/, ""), current);
    }
  }
  const metrics = new Metrics();
  metrics.observe("GET", "/x", 200, 0.05);
  metrics.observe("GET", "/x", 200, 0.3);
  metrics.observe("GET", "/x", 200, 60);
  const h = await metrics.render(db.app);
  const bucket = (le: string) =>
    value(h, `chu_http_duration_seconds_bucket{method="GET",route="/x",le="${le}"}`);
  assert.deepEqual(["0.05", "0.25", "0.5", "10", "+Inf"].map(bucket), [1, 1, 2, 2, 3]);
  assert.equal(value(h, 'chu_http_duration_seconds_count{method="GET",route="/x"}'), 3);
});

test("une erreur 500 augmente le compteur ; un refus normal et une sonde en échec non", async () => {
  const app = await buildApp({ db: db.app, verifier: () => Promise.reject(new Error("inutile")) });
  app.get("/api/portal/panne", async () => {
    throw new Error("panne d'essai");
  });
  app.get("/health-essai", (_r, reply) => reply.status(503).send({}));
  try {
    assert.equal(
      value(await scrape(app), "chu_http_server_errors_total"),
      0,
      "présente dès le début",
    );
    assert.equal((await app.inject({ url: "/api/portal/panne" })).statusCode, 500);
    assert.equal((await app.inject({ url: "/api/me" })).statusCode, 401);
    await app.inject({ url: "/health-essai" });
    const text = await scrape(app);
    assert.equal(value(text, "chu_http_server_errors_total"), 1);
    assert.equal(
      value(text, 'chu_http_requests_total{method="GET",route="/api/portal/panne",status="500"}'),
      1,
    );
  } finally {
    await app.close();
  }
});

test("tâches de fond : un échec ne rajeunit pas la dernière réussite", async () => {
  let now = 1_000_000;
  const metrics = new Metrics(() => now);
  const task = metrics.task("rappels", 60_000);
  const last = 'chu_job_last_success_timestamp{task="rappels"}';
  assert.equal(value(await metrics.render(db.app), last), 1000, "heure du démarrage");
  now = 1_060_000;
  task.success();
  now = 9_000_000;
  task.failure();
  const text = await metrics.render(db.app);
  assert.equal(value(text, last), 1060);
  assert.equal(value(text, 'chu_job_failures_total{task="rappels"}'), 1);
  assert.equal(value(text, 'chu_job_interval_seconds{task="rappels"}'), 60);
});

test("base saturée : les mesures partent quand même, et la file d'attente se voit", async () => {
  const pool = createPool(db.appUrl, 1);
  const metrics = new Metrics();
  const busy = await pool.connect();
  const waiting = pool.query("select 1");
  try {
    const start = Date.now();
    const [a, b] = await Promise.all([metrics.render(pool), metrics.render(pool)]);
    assert.ok(Date.now() - start < 6_000, "réponse avant l'abandon de Prometheus");
    assert.equal(value(a, "chu_api_up"), 0);
    assert.ok(value(a, "chu_db_pool_waiting") >= 1);
    assert.equal(value(b, "chu_api_up"), 0);
    assert.equal(pool.waitingCount, 2, "la supervision n'ajoute qu'une requête à la file");
  } finally {
    busy.release();
    await waiting;
  }
  assert.equal(value(await metrics.render(pool), "chu_api_up"), 1, "reprise");
  await pool.end();
  assert.equal(value(await metrics.render(pool), "chu_api_up"), 0, "base perdue");
});

test("sauvegardes : absente tant qu'aucune n'est notée, puis la plus récente de chaque base", async () => {
  assert.ok(!(await scrape()).includes("chu_backup_last_success_timestamp"));
  await db.owner.query(
    `insert into ops.backups (name, size_bytes, finished_at) values
       ('chu', 10, '2026-01-01T00:00:00Z'), ('chu', 20, '2026-01-02T00:00:00Z'), ('keycloak', 5, '2026-01-01T00:00:00Z')`,
  );
  const text = await scrape();
  assert.equal(value(text, 'chu_backup_last_success_timestamp{name="chu"}'), 1767312000);
  assert.equal(value(text, 'chu_backup_size_bytes{name="chu"}'), 20);
  assert.equal(value(text, 'chu_backup_last_success_timestamp{name="keycloak"}'), 1767225600);
  await assert.rejects(
    db.app.query("insert into ops.backups (name, size_bytes) values ('chu', 1)"),
    /permission denied/,
  );
});

test("alertes et tableau de bord : seulement des mesures qui existent, et une conduite à tenir par alerte", async () => {
  const metrics = new Metrics();
  metrics.task("rappels", 60_000);
  metrics.observe("GET", "/x", 200, 1);
  const exposed = new Set(
    [...(await metrics.render(db.app)).matchAll(/^([a-z_]+)[{ ]/gm)].map((m) => m[1] as string),
  );
  const alerts = infra("alerts.yml");
  const board = infra("grafana/dashboards/chu.json");
  for (const [file, text] of [
    ["alertes", alerts],
    ["tableau de bord", board],
  ] as const) {
    const used = new Set(text.match(/\b(chu|process)_[a-z_]+\b/g));
    assert.ok(used.size >= 8, file);
    assert.deepEqual(
      [...used].filter((n) => !exposed.has(n)),
      [],
      file,
    );
  }
  JSON.parse(board);
  const guide = readFileSync(
    new URL("../../../docs/runbooks/supervision.md", import.meta.url),
    "utf8",
  );
  const names = [...alerts.matchAll(/- alert: (\w+)/g)].map((m) => m[1] as string);
  assert.ok(names.length >= 9);
  for (const name of names) {
    assert.ok(guide.includes(`### ${name}`), `${name} : conduite à tenir absente`);
    assert.ok(
      infra("alerts.test.yml").includes(`alertname: ${name}`),
      `${name} : alerte sans essai`,
    );
  }
});
