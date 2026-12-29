/**
 * Garde de production (`CHU_ENV=prod`) : le service refuse de démarrer avec un réglage d'essai. Une liste complète est rendue,
 * pour tout corriger en une fois. Aucune valeur secrète n'est écrite dans les messages.
 */
export const isProduction = (env: NodeJS.ProcessEnv): boolean => env.CHU_ENV === "prod";

const MIN_SECRET = 16;

function databasePassword(url: string | undefined): string | null {
  try {
    return decodeURIComponent(new URL(url ?? "").password);
  } catch {
    return null;
  }
}

export function productionProblems(env: NodeJS.ProcessEnv): string[] {
  if (!isProduction(env)) return [];
  const problems: string[] = [];
  const check = (bad: boolean, message: string) => {
    if (bad) problems.push(message);
  };
  check(
    !env.AUTH_ISSUER?.startsWith("https://"),
    "AUTH_ISSUER : l'adresse de connexion doit être en https.",
  );
  check(
    (databasePassword(env.DATABASE_URL)?.length ?? 0) < MIN_SECRET,
    `DATABASE_URL : mot de passe de ${MIN_SECRET} caractères au moins.`,
  );
  check(
    env.KEYCLOAK_ADMIN_CLIENT_SECRET !== undefined &&
      env.KEYCLOAK_ADMIN_CLIENT_SECRET.length < MIN_SECRET,
    `KEYCLOAK_ADMIN_CLIENT_SECRET : ${MIN_SECRET} caractères au moins.`,
  );
  check(
    Boolean(env.SMS_LOG_CONTENT),
    "SMS_LOG_CONTENT : les codes de connexion des patients seraient écrits dans le journal.",
  );
  check(
    Boolean(env.CHU_DEBUG_ERRORS),
    "CHU_DEBUG_ERRORS : le détail des erreurs peut contenir des données de santé.",
  );
  check(
    Boolean(env.PORTAL_JWT_SECRET) && !env.TRUST_PROXY,
    "TRUST_PROXY : sans lui, tous les patients partagent l'adresse de Nginx et la même limite de demandes de code.",
  );
  check(
    Boolean(env.FHIR_BASE_URL?.trim()) && !env.FHIR_BASE_URL?.trim().startsWith("https://"),
    "FHIR_BASE_URL : l'export de données de santé doit passer par https.",
  );
  return problems;
}
