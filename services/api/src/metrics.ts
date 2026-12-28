import type { FastifyInstance } from "fastify";
import type { Db } from "./db.ts";
import { openAlertCount } from "./modules/security/alerts.ts";

/**
 * Mesures pour Prometheus (P8-01), au format texte. Aucun contenu patient : la route est toujours le modèle
 * (`/api/patients/:ref`), jamais l'adresse réelle, qui contient des identifiants.
 */

/** Bornes de l'histogramme des durées, en secondes. */
const BUCKETS = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
/** Attente maximale de la base : au-delà, les autres mesures partent quand même (Prometheus abandonne après 10 s). */
const DB_WAIT_MS = 3_000;

interface Duration {
  buckets: number[];
  sum: number;
  count: number;
}
interface Task {
  intervalMs: number;
  /** Dernière réussite ; au démarrage, l'heure du démarrage : une tâche qui ne réussit jamais finit ainsi par alerter. */
  lastSuccess: number;
  failures: number;
}
interface DbFacts {
  backlog: string;
  dead: string;
  /** Lectures inhabituelles sans avis (écran « Sécurité ») ; null si la base n'est pas encore migrée. */
  unusual: number | null;
  backups: { name: string; at: string; size: string }[];
}

const quote = (v: string): string =>
  `"${v.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n")}"`;
const labels = (l: Record<string, string>): string =>
  `{${Object.entries(l)
    .map(([k, v]) => `${k}=${quote(v)}`)
    .join(",")}}`;

export class Metrics {
  private readonly requests = new Map<string, number>();
  private readonly durations = new Map<string, Duration>();
  private readonly tasks = new Map<string, Task>();
  private serverErrors = 0;
  private reading: Promise<DbFacts> | undefined;
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  observe(method: string, route: string, status: number, seconds: number): void {
    const request = labels({ method, route, status: String(status) });
    this.requests.set(request, (this.requests.get(request) ?? 0) + 1);
    // Les sondes sont comptées par route, mais une base arrêtée ne doit pas compter comme des erreurs vues par les agents.
    if (status >= 500 && route.startsWith("/api/")) this.serverErrors += 1;
    const key = `method=${quote(method)},route=${quote(route)}`;
    let d = this.durations.get(key);
    if (!d) this.durations.set(key, (d = { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 }));
    BUCKETS.forEach((le, i) => {
      if (seconds <= le) d.buckets[i] = (d.buckets[i] ?? 0) + 1;
    });
    d.sum += seconds;
    d.count += 1;
  }

  /** Déclare une tâche de fond et renvoie de quoi noter ses réussites et ses échecs. */
  task(name: string, intervalMs: number): { success: () => void; failure: () => void } {
    const task: Task = { intervalMs, lastSuccess: this.now(), failures: 0 };
    this.tasks.set(name, task);
    return {
      success: () => void (task.lastSuccess = this.now()),
      failure: () => void (task.failures += 1),
    };
  }

  /** Une seule lecture de la base à la fois : si elle est bloquée, les passages suivants ne s'ajoutent pas à la file. */
  private read(db: Db): Promise<DbFacts> {
    this.reading ??= (async () => {
      const events = await db.query<{ backlog: string; dead: string }>(
        `select (select count(*) from events.outbox
                  where id > coalesce((select min(last_id) from events.consumer_cursor), 0)) as backlog,
                (select count(*) from events.failures where dead) as dead`,
      );
      // Base pas encore migrée : seule cette mesure manque, et son absence déclenche sa propre alerte.
      const backups = await db
        .query<{ name: string; at: string; size: string }>(
          `select distinct on (name) name, extract(epoch from finished_at)::bigint::text as at, size_bytes::text as size
             from ops.backups order by name, finished_at desc`,
        )
        .catch(() => ({ rows: [] }));
      const unusual = await openAlertCount(db).catch(() => null);
      const row = events.rows[0];
      return {
        backlog: row?.backlog ?? "0",
        dead: row?.dead ?? "0",
        unusual,
        backups: backups.rows,
      };
    })().finally(() => (this.reading = undefined));
    return this.reading;
  }

  async render(db: Db): Promise<string> {
    // Lu avant toute requête de la supervision elle-même.
    const pool = { waiting: db.waitingCount, total: db.totalCount, idle: db.idleCount };
    let timer: NodeJS.Timeout | undefined;
    const facts = await Promise.race([
      this.read(db).catch(() => null),
      new Promise<null>((r) => (timer = setTimeout(() => r(null), DB_WAIT_MS))),
    ]);
    clearTimeout(timer);

    const out: string[] = [];
    const family = (
      name: string,
      type: "gauge" | "counter" | "histogram",
      help: string,
      samples: readonly string[],
    ): void => {
      if (samples.length > 0)
        out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...samples);
    };
    const one = (name: string, type: "gauge" | "counter", help: string, value: string | number) =>
      family(name, type, help, [`${name} ${value}`]);

    one("chu_api_up", "gauge", "1 si l'API atteint sa base.", facts ? 1 : 0);
    if (facts) {
      one("chu_events_dead", "gauge", "Événements abandonnés après trop d'essais.", facts.dead);
      one("chu_events_backlog", "gauge", "Événements en attente.", facts.backlog);
      if (facts.unusual !== null)
        one(
          "chu_security_alerts_open",
          "gauge",
          "Lectures inhabituelles de dossiers qui attendent un avis.",
          facts.unusual,
        );
      family(
        "chu_backup_last_success_timestamp",
        "gauge",
        "Heure de la dernière sauvegarde réussie.",
        facts.backups.map(
          (b) => `chu_backup_last_success_timestamp${labels({ name: b.name })} ${b.at}`,
        ),
      );
      family(
        "chu_backup_size_bytes",
        "gauge",
        "Taille de la dernière sauvegarde réussie.",
        facts.backups.map((b) => `chu_backup_size_bytes${labels({ name: b.name })} ${b.size}`),
      );
    }
    one("chu_db_pool_waiting", "gauge", "Requêtes qui attendent une connexion.", pool.waiting);
    one("chu_db_pool_connections", "gauge", "Connexions ouvertes.", pool.total);
    one("chu_db_pool_idle", "gauge", "Connexions ouvertes et libres.", pool.idle);

    const tasks = [...this.tasks];
    const perTask = (
      name: string,
      type: "gauge" | "counter",
      help: string,
      f: (t: Task) => number,
    ) =>
      family(
        name,
        type,
        help,
        tasks.map(([task, t]) => `${name}${labels({ task })} ${f(t)}`),
      );
    perTask(
      "chu_job_last_success_timestamp",
      "gauge",
      "Heure de la dernière réussite de la tâche (ou du démarrage).",
      (t) => Math.floor(t.lastSuccess / 1000),
    );
    perTask(
      "chu_job_interval_seconds",
      "gauge",
      "Intervalle prévu entre deux passages.",
      (t) => t.intervalMs / 1000,
    );
    perTask("chu_job_failures_total", "counter", "Passages en échec.", (t) => t.failures);

    // Série présente dès le démarrage : Prometheus ne voit pas la première hausse d'une série qui vient d'apparaître.
    one(
      "chu_http_server_errors_total",
      "counter",
      "Réponses 5xx de l'API, toutes routes.",
      this.serverErrors,
    );
    family(
      "chu_http_requests_total",
      "counter",
      "Réponses par route et par état.",
      [...this.requests].map(([l, n]) => `chu_http_requests_total${l} ${n}`),
    );
    family(
      "chu_http_duration_seconds",
      "histogram",
      "Durée des réponses par route.",
      [...this.durations].flatMap(([l, d]) => [
        ...BUCKETS.map(
          (le, i) => `chu_http_duration_seconds_bucket{${l},le="${le}"} ${d.buckets[i]}`,
        ),
        `chu_http_duration_seconds_bucket{${l},le="+Inf"} ${d.count}`,
        `chu_http_duration_seconds_sum{${l}} ${Number(d.sum.toFixed(6))}`,
        `chu_http_duration_seconds_count{${l}} ${d.count}`,
      ]),
    );
    one(
      "process_start_time_seconds",
      "gauge",
      "Heure de démarrage du service.",
      Math.floor(Date.now() / 1000 - process.uptime()),
    );
    one(
      "process_resident_memory_bytes",
      "gauge",
      "Mémoire occupée par le service.",
      process.memoryUsage.rss(),
    );
    return out.join("\n") + "\n";
  }
}

/** Compte chaque réponse et ouvre `/metrics`, à n'exposer que sur le réseau interne (Nginx répond 404). */
export function registerMetrics(app: FastifyInstance, db: Db, metrics: Metrics): void {
  app.addHook("onResponse", async (request, reply) => {
    // Adresse sans route : elle n'est jamais recopiée, elle peut contenir n'importe quoi.
    const route = request.routeOptions.url ?? "inconnue";
    metrics.observe(request.method, route, reply.statusCode, reply.elapsedTime / 1000);
  });
  app.get("/metrics", async (_request, reply) =>
    reply.header("content-type", "text/plain; version=0.0.4").send(await metrics.render(db)),
  );
}
