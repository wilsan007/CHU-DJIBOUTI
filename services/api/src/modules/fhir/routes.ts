import {
  RESOURCE_TYPES,
  type IssueCode,
  type OperationOutcome,
  type ResourceType,
} from "@chu/fhir-types";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Db } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { databaseFailure, requestFailure } from "../../failures.ts";
import { contextOf, requirePermission } from "../../http.ts";
import { FHIR_PATH, type FhirConfig } from "./config.ts";
import {
  capabilities,
  decodeCursor,
  readResource,
  searchByPatient,
  searchPatient,
} from "./service.ts";

const PAGE = 50;
const PAGE_MAX = 200;

const invalid = (message: string): DomainError => new DomainError("validation_error", message, 400);

const Format = z.enum(["json", "application/json", "application/fhir+json"]).optional();
const paging = {
  _format: Format,
  // Au-delà du maximum, la norme permet d'en rendre moins : le lien « next » donne la suite.
  _count: z
    .string()
    .regex(/^[1-9]\d{0,8}$/)
    .transform((v) => Math.min(Number(v), PAGE_MAX))
    .optional(),
  _cursor: z.string().max(400).optional(),
};
/** Un critère inconnu est refusé : l'ignorer rendrait une réponse plus large que la demande. */
const ByPatient = z.strictObject({
  patient: z
    .string()
    .transform((v) => v.replace(/^Patient\//, "").toLowerCase())
    .pipe(z.uuid()),
  ...paging,
});
const ForPatient = z
  .strictObject({
    _id: z.string().toLowerCase().max(64).optional(),
    identifier: z.string().trim().min(1).max(120).optional(),
    ...paging,
  })
  .refine((q) => (q._id === undefined) !== (q.identifier === undefined));

function query<T>(schema: z.ZodType<T>, data: unknown, expected: string): T {
  const result = schema.safeParse(data);
  if (!result.success) throw invalid(`Recherche refusée. ${expected}`);
  return result.data;
}
function searchOf(q: { _count?: number | undefined; _cursor?: string | undefined }) {
  const cursor = q._cursor === undefined ? undefined : decodeCursor(q._cursor);
  if (cursor === null) throw invalid("Repère de page illisible : suivez le lien « next ».");
  return { count: q._count ?? PAGE, cursor };
}

const ISSUES: Record<number, IssueCode> = {
  400: "invalid",
  401: "login",
  403: "forbidden",
  404: "not-found",
  405: "not-supported",
  409: "conflict",
  429: "throttled",
  503: "transient",
};
const send = (reply: FastifyReply, body: object, status = 200): FastifyReply =>
  reply
    .status(status)
    .header("content-type", "application/fhir+json; charset=utf-8")
    // Données de santé : aucune copie chez un intermédiaire.
    .header("cache-control", "no-store")
    .send(JSON.stringify(body));
const refuse = (reply: FastifyReply, status: number, diagnostics: string): FastifyReply =>
  send(
    reply,
    {
      resourceType: "OperationOutcome",
      issue: [
        {
          severity: "error",
          code: ISSUES[status] ?? (status < 500 ? "invalid" : "exception"),
          diagnostics,
        },
      ],
    } satisfies OperationOutcome,
    status,
  );

/** Compte dédié : `fhir:read` et rien d'autre. Un agent à qui on donnerait ce rôle en plus du sien n'ouvre pas la porte. */
async function dedicatedAccount(request: FastifyRequest): Promise<void> {
  if (request.user?.roles.some((r) => r !== "fhir"))
    throw new DomainError("forbidden", "L'export est réservé à un compte de service dédié.", 403);
}

/** Export FHIR R4 en lecture seule. Appelée seulement si l'export est allumé (`config.ts`). */
export async function registerFhirRoutes(
  parent: FastifyInstance,
  db: Db,
  cfg: FhirConfig,
): Promise<void> {
  await parent.register(
    async (app) => {
      app.setErrorHandler((error, request, reply) => {
        if (error instanceof DomainError) {
          const wait = (error.details as { retryAfter?: number } | undefined)?.retryAfter;
          if (wait) void reply.header("retry-after", String(wait));
          return refuse(reply, error.status, error.message);
        }
        const status = (error as { statusCode?: number }).statusCode;
        if (status && status >= 400 && status < 500)
          return refuse(reply, status, requestFailure(status));
        const known = databaseFailure(error);
        if (known) {
          request.log.error({ err: error }, "refus de la base");
          if (known.status === 503) void reply.header("retry-after", "2");
          return refuse(reply, known.status, known.message);
        }
        request.log.error(error);
        return refuse(
          reply,
          500,
          `Une erreur s'est produite. Référence à donner au support : ${request.requestId}`,
        );
      });
      app.setNotFoundHandler((request, reply) =>
        request.method === "GET" || request.method === "HEAD"
          ? refuse(reply, 404, "Adresse inconnue.")
          : refuse(reply, 405, "Cet export est en lecture seule."),
      );

      const guard = { preHandler: [requirePermission("fhir:read"), dedicatedAccount] };
      const typeOf = (request: FastifyRequest): ResourceType => {
        const { type } = request.params as { type: string };
        const known = RESOURCE_TYPES.find((t) => t === type);
        if (!known) throw notFound("Type de ressource");
        return known;
      };

      app.get("/metadata", guard, async (request, reply) => {
        query(
          z.strictObject({ _format: Format }),
          request.query,
          "Seul le format JSON est offert.",
        );
        return send(reply, capabilities(cfg));
      });

      app.get("/:type/:id", guard, async (request, reply) => {
        const type = typeOf(request);
        query(
          z.strictObject({ _format: Format }),
          request.query,
          "Seul le format JSON est offert.",
        );
        const { id } = request.params as { id: string };
        return send(reply, await readResource(db, contextOf(request), cfg, type, id));
      });

      app.get("/:type", guard, async (request, reply) => {
        const type = typeOf(request);
        const ctx = contextOf(request);
        if (type === "Patient") {
          const q = query(
            ForPatient,
            request.query,
            "Donnez soit « _id », soit « identifier » (numéro de dossier exact) ; _count et _cursor sont permis.",
          );
          const criteria =
            q._id !== undefined ? { _id: q._id } : { identifier: q.identifier as string };
          return send(reply, await searchPatient(db, ctx, cfg, criteria, searchOf(q)));
        }
        const q = query(
          ByPatient,
          request.query,
          "« patient » est obligatoire (identifiant du dossier) ; seuls _count et _cursor sont permis en plus.",
        );
        return send(reply, await searchByPatient(db, ctx, cfg, type, q.patient, searchOf(q)));
      });
    },
    { prefix: FHIR_PATH },
  );
}
