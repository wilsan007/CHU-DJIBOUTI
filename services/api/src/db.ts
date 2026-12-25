import pg from "pg";
import { claimKey } from "./idempotency.ts";

export type Db = pg.Pool;
export type Tx = pg.PoolClient;

// DATE (oid 1082) renvoyée en texte AAAA-MM-JJ : pas de conversion de fuseau accidentelle.
pg.types.setTypeParser(1082, (value: string) => value);

export interface PoolTimeouts {
  /** Attente maximale d'une connexion libre : au-delà, la requête échoue clairement au lieu de rester suspendue. */
  connectMs?: number;
  /**
   * Durée maximale d'une requête, mesurée côté client. Volontairement pas `statement_timeout` : ce paramètre de session
   * passe mal à travers un répartiteur en mode transaction (Supabase, PgBouncer).
   */
  queryMs?: number;
}

export function createPool(connectionString: string, max = 10, timeouts: PoolTimeouts = {}): Db {
  const pool = new pg.Pool({
    connectionString,
    max,
    keepAlive: true,
    ...(timeouts.connectMs ? { connectionTimeoutMillis: timeouts.connectMs } : {}),
    ...(timeouts.queryMs ? { query_timeout: timeouts.queryMs } : {}),
  });
  // Une connexion inactive coupée par le serveur (redémarrage, arrêt) ne doit pas faire tomber le processus :
  // le pool la remplace à la requête suivante.
  pool.on("error", () => undefined);
  // Idem pour une connexion en cours d'utilisation (transaction) : l'erreur remonte par la requête en cours, pas par un
  // événement « error » sans écouteur qui ferait tomber le processus.
  pool.on("connect", (client) => client.on("error", () => undefined));
  return pool;
}

/** Exécute `fn` dans une transaction : validation si elle réussit, annulation si elle lève une erreur. */
export async function withTransaction<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const tx = await db.connect();
  let broken = false;
  try {
    await tx.query("begin");
    const result = await fn(tx);
    await claimKey(tx);
    await tx.query("commit");
    return result;
  } catch (error) {
    try {
      await tx.query("rollback");
    } catch {
      // Connexion perdue ou bloquée : elle est détruite, jamais rendue au pool avec une transaction ouverte.
      // L'erreur d'origine est plus utile que celle de l'annulation.
      broken = true;
    }
    throw error;
  } finally {
    tx.release(broken);
  }
}
