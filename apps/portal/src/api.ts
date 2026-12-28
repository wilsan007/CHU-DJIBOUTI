import { accessToken } from "./auth.ts";
import { t } from "./i18n.ts";

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: unknown;
  constructor(status: number, code: string, message: string, details: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/* Attente : le nombre d'appels en cours alimente la barre de progression (affichée si l'attente dépasse un instant). */
let pendingCount = 0;
const pendingListeners = new Set<() => void>();
const bump = (delta: number): void => {
  pendingCount += delta;
  pendingListeners.forEach((l) => l());
};
export const subscribePending = (cb: () => void): (() => void) => {
  pendingListeners.add(cb);
  return () => pendingListeners.delete(cb);
};
export const getPending = (): number => pendingCount;

/** Actions en cours : un second clic identique (double clic, doigt qui insiste) rejoint la même requête au lieu d'en créer une deuxième. */
const inflight = new Map<string, Promise<unknown>>();

/**
 * Clés des actions dont l'issue est inconnue (réseau coupé, serveur injoignable). Si la personne recommence la même action,
 * la même clé repart : le serveur reconnaît l'action et ne la fait pas deux fois. Rien n'est renvoyé tout seul.
 */
const uncertain = new Map<string, string>();

/** Appel de l'API avec le jeton Keycloak. Les erreurs de l'API gardent leur code (ex. possible_duplicates). */
export function api<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    csv?: string;
    /** Envoi sans clé : une clé rattacherait l'action à la personne connectée. */
    unsigned?: boolean;
  } = {},
): Promise<T> {
  const method = options.method ?? "GET";
  if (method === "GET" || options.unsigned) return call<T>(path, options);
  const key = `${method} ${path} ${JSON.stringify(options.body ?? options.csv ?? "")}`;
  const running = inflight.get(key);
  if (running) return running as Promise<T>;
  const idempotencyKey = uncertain.get(key) ?? crypto.randomUUID();
  const p = call<T>(path, { ...options, idempotencyKey })
    .then(
      (answer) => {
        uncertain.delete(key);
        return answer;
      },
      (error: unknown) => {
        // Refus clair de l'API (4xx) : l'action n'a pas eu lieu. Sinon on ne sait pas : on garde la clé.
        if (error instanceof ApiError && error.status < 500) uncertain.delete(key);
        else uncertain.set(key, idempotencyKey);
        throw error;
      },
    )
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function call<T>(
  path: string,
  options: { method?: string; body?: unknown; csv?: string; idempotencyKey?: string },
): Promise<T> {
  bump(1);
  try {
    return await rawCall<T>(path, options);
  } finally {
    bump(-1);
  }
}

async function rawCall<T>(
  path: string,
  options: { method?: string; body?: unknown; csv?: string; idempotencyKey?: string },
): Promise<T> {
  const write = (options.method ?? "GET") !== "GET";
  const token = await accessToken(write);
  if (write && !token) throw new ApiError(401, "session_expired", t("session.retry"), undefined);
  const res = await fetch(path, {
    method: options.method ?? "GET",
    headers: {
      authorization: `Bearer ${token ?? ""}`,
      ...(options.idempotencyKey ? { "idempotency-key": options.idempotencyKey } : {}),
      ...(options.csv !== undefined ? { "content-type": "text/csv" } : {}),
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    ...(options.csv !== undefined ? { body: options.csv } : {}),
  });
  return readAnswer<T>(res);
}

/**
 * Réponse de l'API. En cas de refus, le message en français de l'API est affiché tel quel ; si la réponse vient d'ailleurs
 * (serveur web, relais : page HTML), un message utile selon le code remplace le texte technique.
 */
export async function readAnswer<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    if (res.ok) throw new ApiError(502, "error", t("error.unavailable"), undefined);
  }
  if (!res.ok) {
    const e = (data as { error?: { code?: string; message?: string; details?: unknown } } | null)
      ?.error;
    const fallback =
      res.status === 413
        ? t("error.tooLarge")
        : [502, 503, 504].includes(res.status)
          ? t("error.unavailable")
          : t("error.generic");
    throw new ApiError(res.status, e?.code ?? "error", e?.message ?? fallback, e?.details);
  }
  return data as T;
}

/** Fichier protégé (pièce jointe) : le navigateur ne peut pas envoyer la connexion avec une simple adresse. */
export async function apiFile(path: string): Promise<Blob> {
  const res = await fetch(path, {
    headers: { authorization: `Bearer ${(await accessToken()) ?? ""}` },
  });
  if (!res.ok) await readAnswer(res);
  return res.blob();
}

/** Enregistre un tableau du serveur. La marque en tête fait lire les accents et l'arabe correctement par les tableurs. */
export async function saveCsv(path: string, name: string): Promise<void> {
  const file = await apiFile(path);
  const url = URL.createObjectURL(new Blob(["\ufeff", file], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Champs refusés par l'API (`validation_error`) : chemin du champ → message à afficher près de lui. */
export function invalidFields(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError) || error.code !== "validation_error") return {};
  const issues = (error.details as { issues?: { path: string }[] } | undefined)?.issues ?? [];
  return Object.fromEntries(issues.map((i) => [i.path, t("error.field")]));
}

let currentMe: Me | null = null;
/** Mémorise le profil connecté (appelé une fois par l'application) : les écrans masquent ce que le rôle ne peut pas faire. */
export const rememberMe = (me: Me | null): void => {
  currentMe = me;
};
/** Le profil connecté a-t-il cette permission ? Évite d'afficher un bouton ou un bloc qui répondrait « interdit ». */
export const can = (permission: string): boolean =>
  currentMe?.permissions.includes(permission) ?? false;

/** Est-ce le compte connecté ? (ex. : seul le prescripteur révise son ordonnance.) */
export const isMe = (id: string): boolean => currentMe?.id === id;

export interface Me {
  id: string;
  name: string;
  roles: string[];
  permissions: string[];
}
