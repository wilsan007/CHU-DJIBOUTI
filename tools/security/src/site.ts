import { connect as tcp } from "node:net";
import type { Check } from "./keycloak.ts";

/** Ce que voit une machine de l'extérieur. À lancer depuis un poste ordinaire, jamais depuis le serveur. */

/** Adresses internes : la réponse doit être un refus, jamais leur contenu ni la page du portail. */
export const HIDDEN_PATHS = [
  "/metrics",
  "/auth/admin/",
  "/auth/admin/master/console/",
  "/auth/realms/master/.well-known/openid-configuration",
  "/auth/metrics",
  "/auth/health",
  "/orthanc/system",
  "/dicom-web/studies",
] as const;

/** Ports qui ne doivent répondre qu'à l'intérieur du serveur. */
export const HIDDEN_PORTS: readonly [number, string][] = [
  [3000, "API"],
  [5432, "PostgreSQL"],
  [8042, "Orthanc"],
  [8080, "Keycloak"],
  [9000, "gestion de Keycloak"],
  [9090, "Prometheus"],
];

const isOpen = (host: string, port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = tcp({ host, port, timeout: 3000 });
    const end = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.once("connect", () => end(true));
    socket.once("timeout", () => end(false));
    socket.once("error", () => end(false));
  });

export async function checkSite(siteUrl: string): Promise<Check[]> {
  const site = new URL(siteUrl);
  const get = (path: string) =>
    fetch(new URL(path, site), { redirect: "manual", signal: AbortSignal.timeout(10_000) });
  const out: Check[] = [];
  const add = (name: string, bad: string | false) =>
    out.push(bad ? { name, ok: false, detail: bad } : { name, ok: true });

  const home = await get("/");
  add(
    "Portail joignable en https",
    site.protocol === "https:" && home.ok ? false : `${home.status}`,
  );
  const missing = [
    "strict-transport-security",
    "content-security-policy",
    "x-content-type-options",
    "x-frame-options",
  ].filter((h) => !home.headers.has(h));
  add("En-têtes de sécurité", missing.length > 0 && `absents : ${missing.join(", ")}`);
  const visible: string[] = [];
  for (const path of HIDDEN_PATHS) {
    const { status } = await get(path);
    if (status !== 404 && status !== 403) visible.push(`${path} (${status})`);
  }
  add("Adresses internes cachées", visible.join(", ") || false);
  add("API fermée sans connexion", (await get("/api/me")).status !== 401 && "/api/me répond");
  const open = await Promise.all(
    HIDDEN_PORTS.map(async ([port, name]) =>
      (await isOpen(site.hostname, port)) ? `${port} (${name})` : null,
    ),
  );
  add("Ports internes fermés", open.filter(Boolean).join(", ") || false);
  return out;
}
