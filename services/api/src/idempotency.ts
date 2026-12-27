import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Db, Tx } from "./db.ts";
import { DomainError } from "./errors.ts";

declare module "fastify" {
  interface FastifyContextConfig {
    /** Route qui ne doit garder aucune trace de son auteur. */
    anonymous?: boolean;
  }
}

/**
 * Idempotence des écritures. Le portail envoie un en-tête `Idempotency-Key` (UUID) ; s'il renvoie la même action après une
 * coupure, la première réponse lui est rendue et rien n'est refait. La clé est posée dans la transaction métier elle-même.
 */
interface Claim {
  userId: string;
  key: string;
  fingerprint: string;
  claimed: boolean;
}

const current = new AsyncLocalStorage<Claim>();
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const WRITES = new Set(["POST", "PUT", "DELETE"]);
export const RETENTION_HOURS = 48;

const alreadyDone = (): DomainError =>
  new DomainError(
    "already_done",
    "Cette action est déjà enregistrée. Actualisez l'écran pour voir le résultat.",
    409,
  );

/** Appelée par `withTransaction` juste avant la validation : pose la clé de la requête en cours, une seule fois. */
export async function claimKey(tx: Tx): Promise<void> {
  const claim = current.getStore();
  if (!claim || claim.claimed) return;
  const res = await tx.query(
    `insert into requests.idempotency_keys (user_id, key, fingerprint) values ($1, $2, $3)
     on conflict do nothing`,
    [claim.userId, claim.key, claim.fingerprint],
  );
  // Une requête identique vient d'aboutir : lever une erreur ici annule toute la transaction.
  if (!res.rowCount) throw alreadyDone();
  claim.claimed = true;
}

export function registerIdempotency(app: FastifyInstance, db: Db): void {
  const claims = new WeakMap<object, Claim>();

  // `preHandler` : le contenu est lu et la personne identifiée.
  app.addHook("preHandler", async (request, reply) => {
    const key = request.headers["idempotency-key"];
    if (key === undefined || !request.user || !WRITES.has(request.method)) return;
    // Déclaration anonyme : une clé porterait l'identité de la personne. L'en-tête est ignoré, même si un poste l'envoie.
    if (request.routeOptions.config.anonymous) return;
    if (typeof key !== "string" || !UUID.test(key))
      throw new DomainError("invalid_idempotency_key", "Clé d'idempotence invalide.", 400);
    const fingerprint = createHash("sha256")
      .update(`${request.method} ${request.url} ${JSON.stringify(request.body ?? null)}`)
      .digest("hex");
    const claim = { userId: request.user.id, key: key.toLowerCase(), fingerprint, claimed: false };
    const found = await db.query<{
      fingerprint: string;
      status: number | null;
      response: string | null;
    }>(
      "select fingerprint, status, response from requests.idempotency_keys where user_id = $1 and key = $2",
      [claim.userId, claim.key],
    );
    const row = found.rows[0];
    if (!row) {
      claims.set(request, claim);
      return;
    }
    if (row.fingerprint !== fingerprint)
      throw new DomainError(
        "idempotency_key_reused",
        "Cette clé a déjà servi pour une autre action.",
        422,
      );
    if (row.status === null) throw alreadyDone();
    void reply.header("idempotency-replayed", "true");
    if (row.response) void reply.type("application/json; charset=utf-8");
    return reply.status(row.status).send(row.response ?? "");
  });

  // Forme à rappel obligatoire : `run(…, done)` transmet le contexte au reste de la requête.
  app.addHook("preHandler", (request, _reply, done) => {
    const claim = claims.get(request);
    if (claim) current.run(claim, done);
    else done();
  });

  app.addHook("onSend", async (request, reply, payload) => {
    const claim = claims.get(request);
    if (!claim?.claimed) return payload;
    try {
      await db.query(
        "update requests.idempotency_keys set status = $3, response = $4 where user_id = $1 and key = $2",
        [claim.userId, claim.key, reply.statusCode, typeof payload === "string" ? payload : null],
      );
    } catch (error) {
      // L'action est faite : la réponse part quand même. Un renvoi recevra « already_done ».
      request.log.error({ err: error }, "réponse d'idempotence non conservée");
    }
    return payload;
  });
}

/** Purge périodique : au-delà de 48 heures, aucun poste ne renvoie plus la même action. */
export async function purgeIdempotencyKeys(db: Db): Promise<number> {
  const res = await db.query(
    `delete from requests.idempotency_keys where created_at < now() - interval '${RETENTION_HOURS} hours'`,
  );
  return res.rowCount ?? 0;
}
