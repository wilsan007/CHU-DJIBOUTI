/** Domaine Keycloak de production, tiré de `infra/keycloak/realm-chu.json`. Fonctions pures, testées dans test/realm.test.ts. */

/** Rôle qui exige un code à usage unique. Les rôles ci-dessous le contiennent : en donner un suffit. */
export const SECOND_FACTOR_ROLE = "double-authentification";
export const SECOND_FACTOR_FOR = ["admin", "direction", "hr", "pharmacy"] as const;
export const TEST_CLIENT = "chu-dev-cli";
export const isTestAccount = (username: string): boolean => /^dev-/i.test(username);

interface Role {
  name: string;
  composite?: boolean;
  composites?: { realm?: string[] };
}
interface Client {
  clientId: string;
  redirectUris?: string[];
  webOrigins?: string[];
}
export interface Realm {
  roles: { realm: Role[] };
  clients: Client[];
  users: { username: string }[];
  scopeMappings?: { client?: string; clientScope?: string }[];
  passwordPolicy?: string;
  [key: string]: unknown;
}

/** Sans compte ni client d'essai, avec l'adresse publique du portail. L'original n'est pas modifié. */
export function productionRealm(source: Realm, publicUrl: string): Realm {
  const url = new URL(publicUrl);
  if (url.protocol !== "https:") throw new Error("L'adresse publique doit être en https.");
  if (url.origin !== publicUrl.replace(/\/$/, ""))
    throw new Error("Donnez l'adresse du portail seule, sans chemin (https://nom.du.chu).");
  const realm = structuredClone(source);
  realm.users = realm.users.filter((u) => !isTestAccount(u.username));
  realm.clients = realm.clients.filter((c) => c.clientId !== TEST_CLIENT);
  if (realm.scopeMappings)
    realm.scopeMappings = realm.scopeMappings.filter((m) => m.client !== TEST_CLIENT);
  const web = realm.clients.find((c) => c.clientId === "chu-web");
  if (!web) throw new Error("Client chu-web absent du domaine.");
  web.redirectUris = [`${url.origin}/*`];
  web.webOrigins = [url.origin];
  return realm;
}
