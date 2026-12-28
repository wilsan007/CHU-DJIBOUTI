/** Export FHIR en lecture. Éteint tant que `FHIR_BASE_URL` n'est pas renseignée : ses routes n'existent alors pas. */
export interface FhirConfig {
  /** Adresse publique de l'export, sans barre finale ; elle sert à écrire les liens des réponses. */
  baseUrl: string;
  /** Résultats d'analyses validés : fermés tant que le CHU n'a pas étendu la règle d'accès D-18 au partenaire (Q53). */
  labResults: boolean;
}

export const FHIR_PATH = "/api/fhir";

export function fhirConfigFromEnv(env: NodeJS.ProcessEnv): FhirConfig | null {
  const raw = env.FHIR_BASE_URL?.trim();
  if (!raw) return null;
  const url = URL.canParse(raw) ? new URL(raw) : null;
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.search ||
    url.hash ||
    url.pathname.replace(/\/$/, "") !== FHIR_PATH
  )
    throw new Error(`FHIR_BASE_URL : adresse complète attendue, terminée par ${FHIR_PATH}.`);
  const lab = env.FHIR_LAB_RESULTS?.trim() || "false";
  if (lab !== "true" && lab !== "false")
    throw new Error("FHIR_LAB_RESULTS : « true » ou « false » attendu.");
  return { baseUrl: `${url.origin}${FHIR_PATH}`, labResults: lab === "true" };
}
