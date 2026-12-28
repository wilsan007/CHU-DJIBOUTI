import { accessToken } from "./auth.ts";
import { t } from "./i18n.ts";
import { doubt, netFetch, onReturn } from "./net.ts";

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
    return await connected(options.method ?? "GET", () => rawCall<T>(path, options));
  } finally {
    bump(-1);
  }
}

/** Aucune réponse du serveur (réseau coupé, serveur arrêté), à distinguer d'un refus de l'API. */
const NO_ANSWER = "no_answer";
export const noAnswer = (error: unknown): boolean =>
  error instanceof ApiError && error.code === NO_ANSWER;

/** Un appel sans réponse devient une erreur claire : une lecture n'a rien montré ; pour une action, l'issue est inconnue. */
export async function connected<T>(method: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ApiError && !noAnswer(error)) throw error;
    // La page de connexion peut manquer aussi (jeton à renouveler) : le contrôle du serveur tranchera.
    doubt();
    console.warn(error);
    const text = t(method === "GET" ? "net.unread" : "error.unavailable");
    throw new ApiError(503, NO_ANSWER, text, undefined);
  }
}

/**
 * Lecture unique d'un écran (listes, fiche ouverte), à rendre comme nettoyage d'un `useEffect` : si le serveur n'a pas
 * répondu, elle est refaite à son retour, une fois réussie jamais. `onError` reçoit `null` quand la reprise réussit.
 */
export function untilLoaded(
  load: () => Promise<unknown>,
  onError?: (error: unknown) => void,
): () => void {
  let over = false;
  let forget: (() => void) | undefined;
  const run = (): void => {
    load().then(
      () => {
        if (!over && forget) onError?.(null);
        forget?.();
      },
      (error: unknown) => {
        if (over) return;
        onError?.(error);
        forget?.();
        forget = onReturn((wasDown) => {
          if (wasDown || noAnswer(error)) run();
        });
      },
    );
  };
  run();
  return () => {
    over = true;
    forget?.();
  };
}

/**
 * Dernières lectures, en mémoire seulement, avec l'empreinte donnée par l'API : « sans changement » (304) évite de renvoyer
 * toute la liste. L'API refait chaque lecture avec les droits de la personne : une réponse gardée ne sert que si elle est
 * identique à celle qu'elle aurait envoyée.
 */
const seen = new Map<string, { etag: string; text: string }>();
const SEEN_MAX = 40;
const SEEN_CHARS = 1_000_000;
function remember(path: string, etag: string | null, text: string): void {
  seen.delete(path);
  if (!etag || text.length > SEEN_CHARS) return;
  seen.set(path, { etag, text });
  if (seen.size > SEEN_MAX) seen.delete(seen.keys().next().value as string);
}

async function rawCall<T>(
  path: string,
  options: { method?: string; body?: unknown; csv?: string; idempotencyKey?: string },
): Promise<T> {
  const write = (options.method ?? "GET") !== "GET";
  const token = await accessToken(write);
  if (write && !token) throw new ApiError(401, "session_expired", t("session.retry"), undefined);
  const known = write ? undefined : seen.get(path);
  const res = await netFetch(path, {
    method: options.method ?? "GET",
    headers: {
      authorization: `Bearer ${token ?? ""}`,
      ...(known ? { "if-none-match": known.etag } : {}),
      ...(options.idempotencyKey ? { "idempotency-key": options.idempotencyKey } : {}),
      ...(options.csv !== undefined ? { "content-type": "text/csv" } : {}),
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    ...(options.csv !== undefined ? { body: options.csv } : {}),
  });
  if (known && res.status === 304) {
    remember(path, known.etag, known.text);
    return JSON.parse(known.text) as T;
  }
  if (write || !res.ok) return readAnswer<T>(res);
  const text = await res.text();
  const data = parseAnswer<T>(res, text);
  remember(path, res.headers.get("etag"), text);
  return data;
}

/**
 * Réponse de l'API. En cas de refus, le message en français de l'API est affiché tel quel ; si la réponse vient d'ailleurs
 * (serveur web, relais : page HTML), un message utile selon le code remplace le texte technique.
 */
export const readAnswer = async <T>(res: Response): Promise<T> =>
  parseAnswer<T>(res, await res.text());

function parseAnswer<T>(res: Response, text: string): T {
  let data: unknown = null;
  let foreign = false;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    foreign = true;
  }
  const e = (data as { error?: { code?: string; message?: string; details?: unknown } } | null)
    ?.error;
  // L'API explique toujours ses refus en JSON : une panne sans explication vient d'un relais, qui n'a pas pu la joindre.
  if ((res.ok && foreign) || (res.status >= 500 && !e))
    throw new ApiError(502, NO_ANSWER, t("error.unavailable"), undefined);
  if (!res.ok) {
    const fallback = t(res.status === 413 ? "error.tooLarge" : "error.generic");
    throw new ApiError(res.status, e?.code ?? "error", e?.message ?? fallback, e?.details);
  }
  return data as T;
}

/** Fichier protégé (pièce jointe) : le navigateur ne peut pas envoyer la connexion avec une simple adresse. */
export async function apiFile(path: string): Promise<Blob> {
  return connected("GET", async () => {
    const res = await netFetch(path, {
      headers: { authorization: `Bearer ${(await accessToken()) ?? ""}` },
    });
    if (!res.ok) await readAnswer(res);
    return res.blob();
  });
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
  if (currentMe?.id !== me?.id) seen.clear();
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
