const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Faut-il refuser cette base (migration ou démarrage de l'API) ? Un `.env` oublié peut viser la base en ligne : depuis un poste, une base distante
 * exige un accord explicite. L'image de production (NODE_ENV=production) migre sa propre base sans question.
 */
export function refuseTarget(url: string, env: NodeJS.ProcessEnv): string | null {
  const host = new URL(url).hostname;
  if (LOCAL.has(host) || env.NODE_ENV === "production" || env.CHU_ALLOW_REMOTE_DB === "oui")
    return null;
  return `Base distante (${host}) : accès refusé depuis un poste. Si c'est voulu, relancez avec CHU_ALLOW_REMOTE_DB=oui.`;
}
