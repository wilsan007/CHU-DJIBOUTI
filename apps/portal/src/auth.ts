import { ErrorResponse, UserManager, WebStorageStateStore, type User } from "oidc-client-ts";

const configured =
  (import.meta.env.VITE_OIDC_AUTHORITY as string | undefined) || "http://localhost:8081/realms/chu";
/** Une adresse commençant par « / » est relative à l'origine du portail (Keycloak servi sous /auth du même nom). */
const authority = configured.startsWith("/")
  ? `${window.location.origin}${configured}`
  : configured;
const clientId = import.meta.env.VITE_OIDC_CLIENT_ID ?? "chu-web";

/** Connexion unique par Keycloak (code d'autorisation avec PKCE). Le jeton reste en mémoire de la session du navigateur. */
export const manager = new UserManager({
  authority,
  client_id: clientId,
  redirect_uri: `${window.location.origin}/`,
  post_logout_redirect_uri: `${window.location.origin}/`,
  response_type: "code",
  scope: "openid",
  userStore: new WebStorageStateStore({ store: window.sessionStorage }),
  automaticSilentRenew: false,
});

let subject: string | null = null;

/** Termine la connexion au retour de Keycloak, ou renvoie la session en cours, ou lance la connexion. */
export async function ensureSignedIn(): Promise<User | null> {
  const url = new URL(window.location.href);
  let user: User | null | undefined;
  if (url.searchParams.has("code") && url.searchParams.has("state")) {
    // Dans la petite fenêtre de reconnexion, signinCallback prévient la page d'origine, ferme la fenêtre et ne renvoie rien.
    user = await manager.signinCallback();
    if (!user) return null;
    // L'écran d'appel se rouvre tel quel après la connexion ; toute autre adresse revient à l'accueil.
    const wanted = typeof user.state === "string" ? user.state : "";
    window.history.replaceState(
      {},
      document.title,
      wanted.startsWith("?affichage=") ? `/${wanted}` : "/",
    );
  } else user = await manager.getUser();
  if (user && !user.expired) {
    subject = user.profile.sub;
    return user;
  }
  await manager.signinRedirect({ state: url.search });
  return null;
}

/* Session expirée : on ne quitte JAMAIS la page tout seul, les saisies en cours restent à l'écran. */
let lost = false;
const lostListeners = new Set<() => void>();
let waiters: (() => void)[] = [];
const setLost = (v: boolean): void => {
  lost = v;
  lostListeners.forEach((l) => l());
  if (!v) {
    waiters.forEach((w) => w());
    waiters = [];
  }
};
export const subscribeSession = (cb: () => void): (() => void) => {
  lostListeners.add(cb);
  return () => lostListeners.delete(cb);
};
export const isSessionLost = (): boolean => lost;

let renewing: Promise<User | null> | null = null;
/** Nouveau jeton par le jeton de rafraîchissement, une seule fois à la fois. `null` : Keycloak refuse, il faut se reconnecter. */
function renew(): Promise<User | null> {
  renewing ??= manager
    .signinSilent()
    .catch((e: unknown) => {
      if (e instanceof ErrorResponse) return null;
      throw e; // réseau coupé : ce n'est pas une fin de session
    })
    .finally(() => {
      renewing = null;
    });
  return renewing;
}

/**
 * Jeton à jour. Session terminée : une lecture attend la reconnexion ; une action (`write`) échoue tout de suite, pour
 * qu'un paiement ou une prescription ne parte jamais tout seul plus tard.
 */
export async function accessToken(write = false): Promise<string | null> {
  const user = await manager.getUser();
  if (user && (user.expires_in ?? 0) > 20) return user.access_token;
  if (user?.refresh_token) {
    try {
      const fresh = await renew();
      if (fresh) return fresh.access_token;
    } catch (e) {
      if (user.expired) throw e;
    }
  }
  if (user && !user.expired) return user.access_token;
  if (!lost) setLost(true);
  if (write) return null;
  await new Promise<void>((resolve) => waiters.push(resolve));
  return accessToken();
}

/** Reconnexion dans une petite fenêtre (à appeler directement depuis un clic). Une autre personne se connecte : tout est effacé. */
export async function signInAgain(): Promise<void> {
  const user = await manager.signinPopup({ popupWindowFeatures: { width: 520, height: 700 } });
  if (user.profile.sub !== subject) {
    window.location.reload();
    return;
  }
  setLost(false);
}
