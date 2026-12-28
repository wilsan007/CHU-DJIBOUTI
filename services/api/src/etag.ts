import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";

/**
 * Les écrans relisent leurs listes toutes les quelques secondes, et presque toujours rien n'a changé. Chaque lecture porte donc
 * l'empreinte de son contenu ; si le poste renvoie la même, la réponse est « 304, sans changement », vide. Les droits et les
 * traces d'audit ne changent pas : la lecture est faite entièrement, seul l'envoi est évité.
 * `no-store` : rien de tout cela ne reste sur le disque d'un poste partagé. Le portail ne garde la réponse qu'en mémoire.
 */
export function registerEtag(app: FastifyInstance): void {
  app.addHook("onSend", async (request, reply, payload) => {
    if (!request.url.startsWith("/api/")) return payload;
    if (!reply.hasHeader("cache-control")) void reply.header("cache-control", "no-store");
    if (request.method !== "GET" || reply.statusCode !== 200 || typeof payload !== "string")
      return payload;
    if (!String(reply.getHeader("content-type")).startsWith("application/json")) return payload;
    const etag = `W/"${createHash("sha256").update(payload).digest("base64url").slice(0, 27)}"`;
    void reply.header("etag", etag);
    if (request.headers["if-none-match"] !== etag) return payload;
    void reply.code(304).removeHeader("content-type").removeHeader("content-length");
    return "";
  });
}
