import { isTestAccount, SECOND_FACTOR_FOR, SECOND_FACTOR_ROLE, TEST_CLIENT } from "./realm.ts";

/** Réglages de sécurité d'un Keycloak en marche (API d'administration). Rejouable : ne refait que ce qui manque. */

export const FLOW = "chu-connexion";
const SUBFLOW = `${FLOW} double authentification`;
const MIN_PASSWORD = 12;
const PASSWORD_POLICY = `length(${MIN_PASSWORD}) and notUsername(undefined) and passwordHistory(3)`;

export interface Keycloak {
  get: <T>(path: string) => Promise<T>;
  send: (method: "POST" | "PUT" | "DELETE", path: string, body?: unknown) => Promise<void>;
}
export interface Options {
  /** Racine de Keycloak, avec `/auth` s'il y en a un. */
  url: string;
  username: string;
  password: string;
  realm?: string;
}

/** Compte administrateur du domaine `master`. Le jeton ne dure qu'une minute : il est redemandé avant chaque appel. */
export function connect(o: Options): Keycloak {
  const root = o.url.replace(/\/$/, "");
  const token = async (): Promise<string> => {
    const res = await fetch(`${root}/realms/master/protocol/openid-connect/token`, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "password",
        client_id: "admin-cli",
        username: o.username,
        password: o.password,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Connexion à Keycloak refusée (${res.status}).`);
    return ((await res.json()) as { access_token: string }).access_token;
  };
  const call = async (method: string, path: string, body?: unknown): Promise<Response> => {
    const res = await fetch(`${root}/admin/realms/${o.realm ?? "chu"}${path}`, {
      method,
      headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Keycloak ${method} ${path} : ${res.status} ${await res.text()}`);
    return res;
  };
  return {
    get: async <T>(path: string) => (await (await call("GET", path)).json()) as T,
    send: async (method, path, body) => void (await call(method, path, body)),
  };
}

interface Execution {
  id: string;
  level: number;
  index: number;
  requirement: string;
  displayName?: string;
  providerId?: string;
  authenticationFlow?: boolean;
  authenticationConfig?: string;
}
interface RealmInfo {
  browserFlow: string;
  passwordPolicy?: string;
  bruteForceProtected: boolean;
  sslRequired: string;
  registrationAllowed: boolean;
  eventsEnabled: boolean;
  adminEventsEnabled: boolean;
}
interface User {
  id: string;
  username: string;
  enabled: boolean;
}
interface Client {
  id: string;
  clientId: string;
  enabled: boolean;
  publicClient: boolean;
  directAccessGrantsEnabled: boolean;
  redirectUris?: string[];
}

const enc = encodeURIComponent;
const executions = (kc: Keycloak) =>
  kc.get<Execution[]>(`/authentication/flows/${enc(FLOW)}/executions`);
const flows = (kc: Keycloak) => kc.get<{ id: string; alias: string }[]>("/authentication/flows");

/** Étapes d'un sous-parcours : celles qui le suivent, au niveau juste en dessous, jusqu'à la fin du bloc. */
function childrenOf(all: Execution[], parent: Execution): Execution[] {
  const out: Execution[] = [];
  for (const e of all.slice(all.indexOf(parent) + 1)) {
    if (e.level <= parent.level) break;
    if (e.level === parent.level + 1) out.push(e);
  }
  return out;
}

/** L'étape est-elle la condition « a le rôle » (ou « n'a pas le rôle ») ? */
async function limitedTo(
  kc: Keycloak,
  step: Execution | undefined,
  negate: boolean,
): Promise<boolean> {
  if (step?.requirement !== "REQUIRED" || !step.authenticationConfig) return false;
  const { config } = await kc.get<{ config: Record<string, string> }>(
    `/authentication/config/${step.authenticationConfig}`,
  );
  return config.condUserRole === SECOND_FACTOR_ROLE && (config.negate === "true") === negate;
}

/** Pourquoi le parcours n'exige pas (ou pas bien) le second facteur ; liste vide : il est complet. */
async function flowProblems(kc: Keycloak): Promise<string[]> {
  const all = await executions(kc);
  const ours = all.find((e) => e.displayName === SUBFLOW);
  if (ours?.requirement !== "CONDITIONAL")
    return ["le bloc « double authentification » manque ou n'est pas actif"];
  const steps = childrenOf(all, ours);
  const condition = steps.find((e) => e.providerId === "conditional-user-role");
  const otp = steps.find((e) => e.providerId === "auth-otp-form");
  const problems: string[] = [];
  if (otp?.requirement !== "REQUIRED") problems.push("le code n'est pas obligatoire");
  if (!(await limitedTo(kc, condition, false)))
    problems.push("la condition sur le rôle manque ou vise un autre rôle");
  // Le bloc d'origine doit laisser la place au nôtre : sinon ces rôles donnent deux codes, et le second est refusé.
  for (const other of all.filter((e) => e.authenticationFlow && e !== ours)) {
    const inside = childrenOf(all, other);
    if (!inside.some((e) => e.providerId === "auth-otp-form")) continue;
    const exempt = inside.find((e) => e.providerId === "conditional-user-role");
    if (!(await limitedTo(kc, exempt, true))) problems.push("le code serait demandé deux fois");
  }
  return problems;
}

async function addStep(
  kc: Keycloak,
  subflow: string,
  provider: string,
  config?: { alias: string; config: Record<string, string> },
): Promise<void> {
  const before = new Set((await executions(kc)).map((e) => e.id));
  await kc.send("POST", `/authentication/flows/${enc(subflow)}/executions/execution`, { provider });
  const step = (await executions(kc)).find((e) => !before.has(e.id));
  if (!step) throw new Error(`Étape ${provider} non créée.`);
  await kc.send("PUT", `/authentication/flows/${enc(FLOW)}/executions`, {
    ...step,
    requirement: "REQUIRED",
  });
  if (config) await kc.send("POST", `/authentication/executions/${step.id}/config`, config);
}

/**
 * Copie du parcours de connexion d'origine, plus un bloc : « si la personne a le rôle, le code est obligatoire ». Sans
 * téléphone enregistré, Keycloak le fait enregistrer à ce moment-là. Le bloc d'origine (code demandé à qui en a déjà un)
 * reste pour les autres rôles, et ne s'ajoute pas au nôtre.
 */
async function buildFlow(kc: Keycloak): Promise<void> {
  await kc.send("POST", "/authentication/flows/browser/copy", { newName: FLOW });
  const copied = await executions(kc);
  const forms = copied.find((e) => e.authenticationFlow && e.displayName === `${FLOW} forms`);
  // Reconnu par son étape « code » : d'autres blocs conditionnels (organisations) se ressemblent.
  const original = copied.find(
    (e) =>
      e.authenticationFlow && childrenOf(copied, e).some((c) => c.providerId === "auth-otp-form"),
  );
  if (!forms?.displayName || !original?.displayName)
    throw new Error("Parcours d'origine de Keycloak inattendu : version à vérifier.");
  await addStep(kc, original.displayName, "conditional-user-role", {
    alias: `${FLOW} autres roles`,
    config: { condUserRole: SECOND_FACTOR_ROLE, negate: "true" },
  });
  await kc.send("POST", `/authentication/flows/${enc(forms.displayName)}/executions/flow`, {
    alias: SUBFLOW,
    type: "basic-flow",
    provider: "registration-page-form",
    description: "Code à usage unique obligatoire pour les rôles sensibles",
  });
  await addStep(kc, SUBFLOW, "conditional-user-role", {
    alias: `${FLOW} role`,
    config: { condUserRole: SECOND_FACTOR_ROLE, negate: "false" },
  });
  await addStep(kc, SUBFLOW, "auth-otp-form");
  const sub = (await executions(kc)).find((e) => e.displayName === SUBFLOW);
  await kc.send("PUT", `/authentication/flows/${enc(FLOW)}/executions`, {
    ...sub,
    requirement: "CONDITIONAL",
  });
}

const compositesOf = async (kc: Keycloak, role: string): Promise<string[]> =>
  (await kc.get<{ name: string }[]>(`/roles/${enc(role)}/composites`)).map((r) => r.name);

const testUsers = async (kc: Keycloak): Promise<User[]> =>
  (await kc.get<User[]>("/users?search=dev-&max=1000&briefRepresentation=true")).filter((u) =>
    isTestAccount(u.username),
  );

export async function harden(
  kc: Keycloak,
  options: { keepTestAccounts?: boolean; log?: (m: string) => void } = {},
): Promise<void> {
  const log = options.log ?? (() => {});
  const roles = await kc.get<{ id: string; name: string }[]>("/roles?max=1000");
  if (!roles.some((r) => r.name === SECOND_FACTOR_ROLE)) {
    await kc.send("POST", "/roles", {
      name: SECOND_FACTOR_ROLE,
      description: "Code à usage unique obligatoire à la connexion",
    });
    log(`rôle « ${SECOND_FACTOR_ROLE} » créé`);
  }
  const second = await kc.get<{ id: string; name: string }>(`/roles/${SECOND_FACTOR_ROLE}`);
  for (const role of SECOND_FACTOR_FOR)
    if (!(await compositesOf(kc, role)).includes(SECOND_FACTOR_ROLE)) {
      await kc.send("POST", `/roles/${role}/composites`, [second]);
      log(`double authentification exigée pour « ${role} »`);
    }

  const existing = (await flows(kc)).find((f) => f.alias === FLOW);
  if (!existing || (await flowProblems(kc)).length > 0) {
    if (existing) {
      // Un parcours en service ne se supprime pas : retour à celui d'origine le temps de le refaire.
      await kc.send("PUT", "", { browserFlow: "browser" });
      await kc.send("DELETE", `/authentication/flows/${existing.id}`);
    }
    await buildFlow(kc);
    log("parcours de connexion créé");
  }
  const before = await kc.get<RealmInfo>("");
  await kc.send("PUT", "", {
    browserFlow: FLOW,
    bruteForceProtected: true,
    registrationAllowed: false,
    sslRequired: before.sslRequired === "all" ? "all" : "external",
    passwordPolicy: passwordTooWeak(before.passwordPolicy)
      ? PASSWORD_POLICY
      : before.passwordPolicy,
    // Connexions et gestes d'administration : gardés 90 jours, consultables dans la console.
    eventsEnabled: true,
    eventsExpiration: 90 * 24 * 3600,
    adminEventsEnabled: true,
  });
  log("parcours en service, règle des mots de passe et journal des connexions réglés");

  if (options.keepTestAccounts) return;
  for (const u of await testUsers(kc)) {
    await kc.send("DELETE", `/users/${u.id}`);
    log(`compte d'essai ${u.username} supprimé`);
  }
  for (const c of await kc.get<Client[]>(`/clients?clientId=${TEST_CLIENT}`)) {
    await kc.send("DELETE", `/clients/${c.id}`);
    log(`client d'essai ${c.clientId} supprimé`);
  }
}

function passwordTooWeak(policy: string | undefined): boolean {
  return Number(/(?:^|\s)length\((\d+)\)/.exec(policy ?? "")?.[1] ?? 0) < MIN_PASSWORD;
}

/** Remet le parcours d'origine (essais seulement). */
export const useDefaultFlow = (kc: Keycloak): Promise<void> =>
  kc.send("PUT", "", { browserFlow: "browser" });

export interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}

/** Contrôle de Keycloak. Ne modifie rien. */
export async function checkKeycloak(kc: Keycloak): Promise<Check[]> {
  const out: Check[] = [];
  const add = (name: string, bad: string | false) =>
    out.push(bad ? { name, ok: false, detail: bad } : { name, ok: true });
  const realm = await kc.get<RealmInfo>("");

  const problems = (await flows(kc)).some((f) => f.alias === FLOW)
    ? await flowProblems(kc)
    : ["le parcours n'existe pas"];
  if (realm.browserFlow !== FLOW)
    problems.push(`le parcours en service est « ${realm.browserFlow} »`);
  add("Double authentification en service", problems.join(" ; ") || false);
  const names = (await kc.get<{ name: string }[]>("/roles?max=1000")).map((r) => r.name);
  const without: string[] = [];
  for (const role of SECOND_FACTOR_FOR)
    if (!names.includes(role) || !(await compositesOf(kc, role)).includes(SECOND_FACTOR_ROLE))
      without.push(role);
  add(
    `Exigée pour ${SECOND_FACTOR_FOR.join(", ")}`,
    without.length > 0 && `pas pour : ${without.join(", ")}`,
  );

  const users = await testUsers(kc);
  add(
    "Aucun compte d'essai dev-*",
    users.length > 0 && `${users.length} : ${users.map((u) => u.username).join(", ")}`,
  );
  const clients = await kc.get<Client[]>("/clients?max=1000");
  add(
    `Aucun client d'essai ${TEST_CLIENT}`,
    clients.some((c) => c.clientId === TEST_CLIENT) && "il existe encore",
  );
  const direct = clients
    .filter((c) => c.enabled && c.directAccessGrantsEnabled && c.clientId !== TEST_CLIENT)
    // `admin-cli`, créé par Keycloak dans chaque domaine, ne donne aucun jeton accepté par l'API du CHU.
    .filter((c) => c.clientId !== "admin-cli");
  add(
    "Aucun client n'accepte le mot de passe hors de la page de connexion",
    direct.length > 0 && direct.map((c) => c.clientId).join(", "),
  );
  const web = clients.find((c) => c.clientId === "chu-web");
  const badUris = (web?.redirectUris ?? []).filter((u) => !/^https:\/\/[^/*]+\//.test(u));
  add(
    "Adresses de retour du portail en https, sans joker de domaine",
    (!web || !web.redirectUris?.length ? "aucune adresse" : badUris.join(", ")) || false,
  );
  add("Blocage après plusieurs mots de passe faux", !realm.bruteForceProtected && "inactif");
  add("Personne ne crée son compte seul", realm.registrationAllowed && "inscription ouverte");
  add(
    `Mots de passe de ${MIN_PASSWORD} caractères au moins`,
    passwordTooWeak(realm.passwordPolicy) && (realm.passwordPolicy || "aucune règle"),
  );
  add("HTTPS exigé par Keycloak", realm.sslRequired === "none" && "sslRequired = none");
  add(
    "Journal des connexions et des gestes d'administration",
    !(realm.eventsEnabled && realm.adminEventsEnabled) && "inactif",
  );
  return out;
}
