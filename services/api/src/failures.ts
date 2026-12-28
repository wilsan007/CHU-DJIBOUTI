/**
 * Traduction des erreurs techniques prévisibles en réponses utiles. Les modules vérifient les cas courants avec leurs
 * propres messages ; ce filet attrape ce qui reste (course entre deux personnes, identifiant mal formé dans l'adresse,
 * date impossible, base momentanément indisponible) pour ne pas répondre « erreur 500 » à tort.
 */
export interface FailureResponse {
  status: number;
  code: string;
  message: string;
}

const INVALID: FailureResponse = {
  status: 400,
  code: "invalid_value",
  message: "Une valeur envoyée est invalide (identifiant, date ou nombre hors limites).",
};
const RULE: FailureResponse = {
  status: 400,
  code: "rule_violation",
  message:
    "Ces données ne respectent pas une règle d'enregistrement : vérifiez les dates et montants.",
};
const CONFLICT: FailureResponse = {
  status: 409,
  code: "conflict",
  message:
    "Cette information vient d'être enregistrée ou modifiée par une autre personne. Actualisez, puis réessayez.",
};
const BUSY: FailureResponse = {
  status: 503,
  code: "temporarily_unavailable",
  message: "Le service est momentanément surchargé ou indisponible. Réessayez dans un instant.",
};

const BY_SQLSTATE: Record<string, FailureResponse> = {
  "22P02": INVALID, // texte non convertible (UUID mal formé dans l'adresse…)
  "22P05": INVALID,
  "22007": INVALID, // date illisible
  "22008": INVALID, // date impossible (31 février)
  "22003": INVALID, // nombre hors limites
  "22021": INVALID, // caractère nul ou encodage invalide
  "23502": RULE,
  "23514": RULE,
  "23503": CONFLICT,
  "23505": CONFLICT,
  "23P01": CONFLICT,
  "40001": BUSY, // sérialisation
  "40P01": BUSY, // interblocage : PostgreSQL a annulé l'une des deux opérations
  "55P03": BUSY,
  "57014": BUSY, // requête interrompue (délai dépassé)
  "57P01": BUSY, // arrêt ou redémarrage du serveur
  "57P02": BUSY,
  "57P03": BUSY,
  "53300": BUSY, // trop de connexions
  "08000": BUSY,
  "08003": BUSY,
  "08006": BUSY,
  ECONNREFUSED: BUSY,
  ECONNRESET: BUSY,
  EPIPE: BUSY,
  ETIMEDOUT: BUSY,
  ENOTFOUND: BUSY,
  EAI_AGAIN: BUSY,
};

const POOL_FAILURE =
  /timeout exceeded when trying to connect|query read timeout|connection terminated|timeout expired/i;

/** Réponse adaptée à une erreur de la base, ou `null` si l'erreur est inattendue (elle reste une erreur 500). */
export function databaseFailure(error: unknown): FailureResponse | null {
  const e = error as { code?: unknown; message?: unknown; detail?: unknown };
  // Règle métier gardée par la base (une personne à deux endroits, migration 0074) : son message est écrit pour l'agent.
  if (e.code === "CH409" && typeof e.message === "string")
    return { status: 409, code: String(e.detail ?? "conflict"), message: e.message };
  if (typeof e.code === "string") {
    const known = BY_SQLSTATE[e.code];
    if (known) return known;
  }
  return typeof e.message === "string" && POOL_FAILURE.test(e.message) ? BUSY : null;
}

/** Message utile pour une requête refusée par le serveur HTTP avant d'atteindre un module. */
export function requestFailure(status: number): string {
  if (status === 413) return "Le fichier ou le message envoyé est trop volumineux.";
  if (status === 415) return "Le type du contenu envoyé n'est pas accepté.";
  return "Requête invalide.";
}
