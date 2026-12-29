/**
 * État du lien avec le serveur (P6-07). `navigator.onLine` reste vrai quand seul le serveur est arrêté : après un appel resté
 * sans réponse, on interroge donc `/health`. Deux échecs de suite, et le portail le dit ; il réessaie ensuite tout seul.
 */
export type Link = "ok" | "offline" | "unreachable";
interface Net {
  link: Link;
  /** Dernier échange réussi avant la coupure (ms) : ce qui est affiché date au plus de ce moment. */
  last: number | null;
  /** Nombre de retours du serveur depuis l'ouverture de la page. */
  returns: number;
}

const DELAYS = [5_000, 10_000, 20_000, 30_000];
/** Attente avant l'essai suivant : 5, 10, 20, puis 30 secondes. */
export const backoff = (failures: number): number =>
  DELAYS[Math.min(Math.max(failures, 1), DELAYS.length) - 1] as number;
/** Des dizaines de postes perdent le serveur ensemble : ils ne doivent pas revenir tous à la même seconde. */
const spread = (ms: number): number => ms * (0.8 + Math.random() * 0.4);

const FIRST_CHECK_MS = 1_000;
const HEALTH_MS = 8_000;
/** Appel sans aucune réponse depuis ce délai (Wi-Fi accroché mais muet) : on vérifie sans attendre qu'il échoue. */
const SILENT_MS = 10_000;
const CALM_MS = 60_000;

let net: Net = { link: "ok", last: null, returns: 0 };
let last: number | null = null;
const listeners = new Set<() => void>();
const set = (patch: Partial<Net>): void => {
  net = { ...net, ...patch };
  listeners.forEach((l) => l());
};
export const getNet = (): Net => net;
export const subscribeNet = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

/** `wasDown` : vraie coupure ; sinon un appel isolé a échoué alors que le serveur va bien. */
type OnReturn = (wasDown: boolean) => void;
const waiting = new Set<OnReturn>();
/** Prévient quand le serveur répond de nouveau : de quoi refaire une LECTURE. Une action n'est jamais rejouée toute seule. */
export const onReturn = (cb: OnReturn): (() => void) => {
  waiting.add(cb);
  return () => waiting.delete(cb);
};

let timer: ReturnType<typeof setTimeout> | undefined;
let checking = false;
let failures = 0;
let alarms = 0;
let lastAlarm = 0;
/** Lectures parties et sans réponse : abandonnées à la coupure, pour être refaites au retour au lieu de rester pendues. */
const reads = new Set<AbortController>();

const schedule = (ms: number): void => {
  clearTimeout(timer);
  timer = setTimeout(() => void checkServer(), ms);
};

function down(link: Link): void {
  if (net.link !== link) set({ link, last });
  [...reads].forEach((r) => r.abort());
}

async function healthy(): Promise<boolean> {
  try {
    const res = await fetch("/health", {
      cache: "no-store",
      signal: AbortSignal.timeout(HEALTH_MS),
    });
    // Une page HTML « 200 » (borne Wi-Fi, relais) n'est pas une réponse du serveur.
    return res.ok && ((await res.json()) as { status?: string }).status === "ok";
  } catch {
    return false;
  }
}

/** Contrôle immédiat du serveur (aussi derrière « Réessayer maintenant »). */
export async function checkServer(): Promise<void> {
  clearTimeout(timer);
  timer = undefined;
  if (checking) return;
  checking = true;
  const started = Date.now();
  const ok = await healthy();
  checking = false;
  if (ok) {
    last = Date.now();
    failures = 0;
    const wasDown = net.link !== "ok";
    if (wasDown) set({ link: "ok", returns: net.returns + 1 });
    [...waiting].forEach((w) => w(wasDown));
    return;
  }
  // Une vraie réponse est arrivée pendant le contrôle : pas de fausse alerte.
  if (net.link === "ok" && last !== null && last >= started) return;
  failures += 1;
  down(navigator.onLine ? "unreachable" : "offline");
  schedule(spread(backoff(failures)));
}

/** Un appel vient d'échouer sans réponse claire : contrôle dans la seconde, puis de plus en plus espacé si le serveur va bien. */
export function doubt(): void {
  if (net.link !== "ok" || timer !== undefined || checking) return;
  const now = Date.now();
  if (now - lastAlarm > CALM_MS) alarms = 0;
  lastAlarm = now;
  schedule(alarms === 0 ? FIRST_CHECK_MS : backoff(alarms));
  alarms += 1;
}

/** `fetch` vers l'API, qui tient à jour l'état du lien. Une action (`read` faux) n'est jamais abandonnée en route. */
export async function netFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const read = (init.method ?? "GET") === "GET";
  const control = new AbortController();
  if (read) reads.add(control);
  const silent = setTimeout(doubt, SILENT_MS);
  try {
    const res = await fetch(path, read ? { ...init, signal: control.signal } : init);
    const page = res.headers.get("content-type")?.includes("text/html") ?? false;
    if (res.status >= 500 || page) doubt();
    else {
      last = Date.now();
      if (net.link !== "ok") void checkServer();
    }
    return res;
  } catch (e) {
    doubt();
    throw e;
  } finally {
    clearTimeout(silent);
    reads.delete(control);
  }
}

window.addEventListener("offline", () => {
  down("offline");
  if (!checking) schedule(spread(backoff(1)));
});
window.addEventListener("online", () => {
  if (net.link !== "ok") void checkServer();
});
if (!navigator.onLine) {
  down("offline");
  schedule(spread(backoff(1)));
}
