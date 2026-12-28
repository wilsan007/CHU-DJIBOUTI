import { parseEvent, type DomainEvent, type EventType } from "@chu/events";
import type { RequestContext } from "../audit/audit.ts";
import { withTransaction, type Db, type Tx } from "../db.ts";

/**
 * Distributeur d'événements (plan, étapes 6.3 à 6.5).
 *
 * - Chaque consommateur a son curseur : un consommateur lent ou en panne ne bloque pas les autres.
 * - L'effet du consommateur, la marque « déjà traité » et l'avancement du curseur sont validés dans
 *   la même transaction : un événement n'a jamais un effet à moitié.
 * - Un événement validé en retard (transaction plus longue que la suivante) est rattrapé, jamais perdu.
 * - Idempotence : un événement déjà traité par un consommateur n'est jamais rejoué, même si le
 *   curseur est remis à zéro.
 * - En cas d'échec : nouvel essai avec des délais croissants ; après `maxAttempts`, l'événement est
 *   abandonné (file des échecs) et signalé, et les suivants continuent.
 */

export interface Consumer {
  name: string;
  types: readonly EventType[];
  handle: (event: DomainEvent, tx: Tx, ctx: RequestContext) => Promise<void>;
}

export interface DeadLetterInfo {
  consumer: string;
  eventId: string;
  attempts: number;
  error: string;
}

export interface DispatcherOptions {
  db: Db;
  consumers: readonly Consumer[];
  maxAttempts?: number;
  baseDelayMs?: number;
  now?: () => Date;
  onDead?: (info: DeadLetterInfo) => void;
  onError?: (consumer: string, error: unknown) => void;
  /** Passage terminé sans erreur de la base (supervision). */
  onPass?: () => void;
}

interface OutboxRow {
  id: string;
  event_id: string;
  type: string;
  version: number;
  occurred_at: Date;
  patient_id: string | null;
  actor: unknown;
  payload: unknown;
}

type StepResult = "processed" | "skipped" | "idle" | "blocked";

/** Contexte d'une action automatique : l'identifiant de l'événement sert de numéro de corrélation. */
export function systemContext(consumer: string, event: DomainEvent): RequestContext {
  return {
    user: { id: `system:${consumer}`, name: `système (${consumer})`, roles: [] },
    requestId: event.eventId,
  };
}

function toEvent(row: OutboxRow): DomainEvent {
  return parseEvent({
    eventId: row.event_id,
    type: row.type,
    version: row.version,
    occurredAt: row.occurred_at.toISOString(),
    patientId: row.patient_id,
    actor: row.actor,
    payload: row.payload,
  });
}

/**
 * Nombre d'identifiants relus derrière le curseur. Un identifiant est attribué avant la validation de sa transaction :
 * l'événement 41 peut donc devenir visible APRÈS le 42. Sans cette relecture, un curseur passé à 42 ignorerait le 41 à
 * jamais (une demande payée resterait sans ticket). L'idempotence est garantie par `events.processed`.
 */
const LATE_WINDOW = 1000;

/**
 * Condition SQL « cet événement `o` reste à traiter » : au-delà du curseur, ou arrivé en retard derrière lui (moins de
 * 24 heures, ni traité ni abandonné). Les arguments sont des fragments SQL fixes, jamais des données.
 */
const pendingFor = (consumer: string, lastId: string): string =>
  `(o.id > ${lastId} - ${LATE_WINDOW} and (o.id > ${lastId} or (
      o.created_at > now() - interval '24 hours'
      and not exists (select 1 from events.processed p where p.consumer = ${consumer} and p.event_id = o.event_id)
      and not exists (select 1 from events.failures d where d.consumer = ${consumer} and d.event_id = o.event_id and d.dead))))`;

export class Dispatcher {
  private readonly db: Db;
  private readonly consumers: readonly Consumer[];
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly now: () => Date;
  private readonly onDead: (info: DeadLetterInfo) => void;
  private readonly onError: (consumer: string, error: unknown) => void;
  private readonly onPass: () => void;
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(options: DispatcherOptions) {
    this.db = options.db;
    this.consumers = options.consumers;
    this.maxAttempts = options.maxAttempts ?? 5;
    this.baseDelayMs = options.baseDelayMs ?? 1000;
    this.now = options.now ?? (() => new Date());
    this.onDead = options.onDead ?? (() => {});
    this.onError = options.onError ?? (() => {});
    this.onPass = options.onPass ?? (() => {});
    const names = new Set<string>();
    for (const c of options.consumers) {
      if (names.has(c.name)) throw new Error(`Consommateur en double : ${c.name}`);
      names.add(c.name);
    }
  }

  /**
   * Un seul aller-retour par passage : dit quels consommateurs ont du travail et avance le curseur des autres jusqu'au
   * dernier événement lu. Au repos, le distributeur ne coûte ainsi qu'une requête, quel que soit le nombre de consommateurs.
   */
  private async consumersWithWork(): Promise<Consumer[]> {
    const wanted = Object.fromEntries(this.consumers.map((c) => [c.name, c.types]));
    const res = await this.db.query<{
      consumer: string;
      last_id: string | null;
      max_id: string;
      work: boolean;
    }>(
      `with wanted as (
         select w.key as consumer, array(select jsonb_array_elements_text(w.value)) as types
           from jsonb_each($1::jsonb) w)
       select w.consumer, c.last_id, coalesce((select max(id) from events.outbox), 0) as max_id,
              exists (select 1 from events.outbox o
                       where o.type = any(w.types) and ${pendingFor("w.consumer", "coalesce(c.last_id, 0)")}) as work
         from wanted w left join events.consumer_cursor c on c.consumer = w.consumer`,
      [JSON.stringify(wanted)],
    );
    const idle = res.rows.filter((r) => !r.work && Number(r.last_id ?? 0) < Number(r.max_id));
    if (idle.length) {
      // « seen » : si le curseur a bougé entre-temps (autre exemplaire, remise en file), on n'y touche pas.
      await this.db.query(
        `insert into events.consumer_cursor as cur (consumer, last_id)
         select u.consumer, $3::bigint from unnest($1::text[], $2::bigint[]) as u(consumer, seen)
         on conflict (consumer) do update set last_id = excluded.last_id, updated_at = now()
          where cur.last_id = ($2::bigint[])[array_position($1::text[], cur.consumer)]`,
        [
          idle.map((r) => r.consumer),
          idle.map((r) => r.last_id ?? "0"),
          (idle[0] as { max_id: string }).max_id,
        ],
      );
    }
    const busy = new Set(res.rows.filter((r) => r.work).map((r) => r.consumer));
    return this.consumers.filter((c) => busy.has(c.name));
  }

  /** Traite au plus un événement pour un consommateur. */
  private async step(consumer: Consumer): Promise<StepResult> {
    const tx = await this.db.connect();
    let broken = false;
    try {
      await tx.query("begin");
      // Un seul exemplaire du distributeur travaille sur un consommateur à la fois.
      const lock = await tx.query<{ ok: boolean }>(
        "select pg_try_advisory_xact_lock(hashtext($1)) as ok",
        [`events:${consumer.name}`],
      );
      if (!lock.rows[0]?.ok) {
        await tx.query("rollback");
        return "blocked";
      }
      const next = await tx.query<
        OutboxRow & { attempts: number | null; next_attempt_at: Date | null; dead: boolean | null }
      >(
        `with cur as (
           select coalesce((select last_id from events.consumer_cursor where consumer = $1), 0) as last_id)
         select o.id, o.event_id, o.type, o.version, o.occurred_at, o.patient_id, o.actor, o.payload,
                f.attempts, f.next_attempt_at, f.dead
           from cur join events.outbox o on ${pendingFor("$1::text", "cur.last_id")}
           left join events.failures f on f.consumer = $1 and f.event_id = o.event_id
          where o.type = any($2::text[]) order by o.id limit 1`,
        [consumer.name, consumer.types],
      );
      const row = next.rows[0];
      if (!row) {
        await tx.query("rollback");
        return "idle";
      }
      // Le curseur ne recule jamais : un événement arrivé en retard se traite sans le ramener en arrière.
      const advance = () =>
        tx.query(
          `insert into events.consumer_cursor as cur (consumer, last_id) values ($1, $2)
           on conflict (consumer) do update
             set last_id = greatest(cur.last_id, excluded.last_id), updated_at = now()`,
          [consumer.name, row.id],
        );

      if (row.dead) {
        await advance();
        await tx.query("commit");
        return "skipped";
      }
      if (row.next_attempt_at && row.next_attempt_at > this.now()) {
        await tx.query("rollback");
        return "blocked"; // on attend l'heure du prochain essai ; l'ordre est conservé
      }

      await tx.query("savepoint handling");
      try {
        const marked = await tx.query(
          "insert into events.processed (consumer, event_id) values ($1, $2) on conflict do nothing",
          [consumer.name, row.event_id],
        );
        if (marked.rowCount) {
          const event = toEvent(row);
          await consumer.handle(event, tx, systemContext(consumer.name, event));
        }
        if (row.attempts !== null) {
          await tx.query("delete from events.failures where consumer = $1 and event_id = $2", [
            consumer.name,
            row.event_id,
          ]);
        }
        await advance();
        await tx.query("commit");
        return "processed";
      } catch (error) {
        await tx.query("rollback to savepoint handling");
        const attempts = (row.attempts ?? 0) + 1;
        const dead = attempts >= this.maxAttempts;
        const message = error instanceof Error ? error.message : String(error);
        const delay = this.baseDelayMs * 2 ** (attempts - 1);
        await tx.query(
          `insert into events.failures (consumer, event_id, attempts, last_error, next_attempt_at, dead)
           values ($1, $2, $3, $4, $5, $6)
           on conflict (consumer, event_id) do update
             set attempts = excluded.attempts, last_error = excluded.last_error,
                 next_attempt_at = excluded.next_attempt_at, dead = excluded.dead, updated_at = now()`,
          [
            consumer.name,
            row.event_id,
            attempts,
            message,
            new Date(this.now().getTime() + delay),
            dead,
          ],
        );
        if (dead) await advance(); // l'événement abandonné ne bloque plus les suivants
        await tx.query("commit");
        this.onError(consumer.name, error);
        if (dead)
          this.onDead({ consumer: consumer.name, eventId: row.event_id, attempts, error: message });
        return dead ? "skipped" : "blocked";
      }
    } catch (error) {
      try {
        await tx.query("rollback");
      } catch {
        broken = true; // connexion perdue : elle ne retourne pas dans le pool
      }
      throw error;
    } finally {
      tx.release(broken);
    }
  }

  /** Traite tout ce qui est disponible pour un consommateur ; renvoie le nombre d'événements traités. */
  private async runConsumer(consumer: Consumer): Promise<number> {
    let processed = 0;
    for (;;) {
      const result = await this.step(consumer);
      if (result === "processed") processed += 1;
      else if (result !== "skipped") return processed;
    }
  }

  /** Un passage : chaque consommateur qui a du travail avance de son côté, en parallèle. */
  async runOnce(): Promise<number> {
    const busy = await this.consumersWithWork();
    const counts = await Promise.all(busy.map((c) => this.runConsumer(c)));
    return counts.reduce((a, b) => a + b, 0);
  }

  /** Répète les passages jusqu'à ce que plus rien ne bouge (utile aux tests et à l'arrêt propre). */
  async drain(): Promise<number> {
    let total = 0;
    for (;;) {
      const n = await this.runOnce();
      if (n === 0) return total;
      total += n;
    }
  }

  start(intervalMs = 500): void {
    if (this.timer) return;
    const tick = async () => {
      if (this.running) return;
      this.running = true;
      try {
        await this.runOnce();
        this.onPass();
      } catch (error) {
        this.onError("dispatcher", error);
      } finally {
        this.running = false;
      }
    };
    this.timer = setInterval(() => void tick(), intervalMs);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    while (this.running) await new Promise((r) => setTimeout(r, 10));
  }
}

/** Événements abandonnés après trop d'essais, à traiter par l'équipe technique (alerte). */
export async function listDeadLetters(db: Db): Promise<DeadLetterInfo[]> {
  const res = await db.query<{
    consumer: string;
    event_id: string;
    attempts: number;
    last_error: string;
  }>(
    "select consumer, event_id, attempts, last_error from events.failures where dead order by updated_at",
  );
  return res.rows.map((r) => ({
    consumer: r.consumer,
    eventId: r.event_id,
    attempts: r.attempts,
    error: r.last_error,
  }));
}

/** Remet un événement abandonné en file pour un nouvel essai, après correction de la cause. */
export async function retryDeadLetter(db: Db, consumer: string, eventId: string): Promise<boolean> {
  return withTransaction(db, async (tx) => {
    const res = await tx.query(
      `update events.failures set dead = false, attempts = 0, next_attempt_at = now(), updated_at = now()
        where consumer = $1 and event_id = $2 and dead`,
      [consumer, eventId],
    );
    if (!res.rowCount) return false;
    // Le curseur avait dépassé l'événement : on le ramène juste avant pour qu'il soit relu.
    await tx.query(
      `update events.consumer_cursor set last_id = least(last_id, (select id - 1 from events.outbox where event_id = $2))
        where consumer = $1`,
      [consumer, eventId],
    );
    return true;
  });
}
