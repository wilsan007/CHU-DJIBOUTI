/** Comparaison de `.env.example` avec les variables d'environnement réellement lues. Fonctions pures, testées dans test/. */

/** Variables lues par le code mais absentes de `.env.example` : la raison est obligatoire, et une exception devenue inutile échoue. */
export const ENV_EXCEPTIONS: ReadonlyMap<string, string> = new Map([
  ["NODE_ENV", "posée par les images Docker (production), jamais à la main"],
]);

const NAME = "[A-Z][A-Z0-9_]*";

/** Retire les commentaires (une ligne ou un bloc) ; `https://` dans un texte n'en est pas un. */
const withoutComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|\s)\/\/.*$/gm, "$1");

/**
 * Noms lus dans un fichier TypeScript ou JavaScript. `unreadable` : le fichier lit `process.env[nom]` sans qu'aucun nom
 * n'apparaisse ; le contrôle le dit au lieu de laisser passer une variable inconnue.
 */
export function envNamesRead(source: string): { names: Set<string>; unreadable: boolean } {
  const code = withoutComments(source);
  const names = new Set<string>();
  const collect = (pattern: RegExp, text = code) => {
    for (const match of text.matchAll(pattern)) if (match[1]) names.add(match[1]);
  };

  // `env` et tout paramètre typé `NodeJS.ProcessEnv`, quel que soit son nom.
  const aliases = ["env", ...[...code.matchAll(/(\w+)\??: NodeJS\.ProcessEnv/g)].map((m) => m[1])];
  const env = `\\b(?:${aliases.join("|")})`;
  collect(new RegExp(`${env}(?:\\?)?\\.(${NAME})\\b`, "g"));
  collect(new RegExp(`${env}\\[\\s*["'](${NAME})["']\\s*\\]`, "g"));
  for (const match of code.matchAll(
    new RegExp(`\\{([^{}]*)\\}\\s*=\\s*(?:process\\.)?${env}\\b`, "g"),
  ))
    collect(new RegExp(`(?:^|,)\\s*(${NAME})\\b`, "g"), match[1]);

  // Schéma `z.object({ PORT: z… })` appliqué à l'environnement.
  if (/\bprocess\.env\b/.test(code)) collect(new RegExp(`\\b(${NAME})\\s*:\\s*z\\b`, "g"));

  // Fonction d'aide : `const need = (name) => process.env[name]`, puis `need("BRIDGE_API_URL")`.
  let unreadable = false;
  if (/\bprocess\.env\[\s*[A-Za-z_]/.test(code)) {
    const before = names.size;
    collect(new RegExp(`\\b\\w+\\(\\s*["'](${NAME})["']\\s*\\)`, "g"));
    unreadable = names.size === before;
  }
  return { names, unreadable };
}

/** Noms utilisés (`$NOM`, `${NOM:-…}`) par un script, un fichier Compose, un domaine Keycloak ou un modèle Nginx. */
export function envNamesMentioned(text: string): Set<string> {
  const code = text.replace(/^\s*#.*$/gm, "");
  // `${ENV:NOM}` (Keycloak, Grafana) : c'est NOM qui est lu.
  return new Set(
    [...code.matchAll(/\$(?:\{(?:[Ee][Nn][Vv][:.])?)?([A-Z][A-Z0-9_]*)\b/g)].map((m) => m[1] ?? ""),
  );
}

const SECRET_NAME = /(SECRET|PASSWORD|TOKEN|AUTHORIZATION)$/;
/** Mot de passe dans une adresse : `postgres://compte:motdepasse@hote`. */
const SECRET_VALUE = /:\/\/[^/\s]*:[^/\s]*@/;

/** `NOM=` (à remplir) et `# NOM=défaut` (facultatif). Un secret n'a jamais de valeur, même en commentaire. */
export function parseEnvExample(text: string): {
  names: Set<string>;
  problems: { line: number; message: string }[];
} {
  const names = new Set<string>();
  const problems: { line: number; message: string }[] = [];
  text.split("\n").forEach((line, index) => {
    const match = new RegExp(`^\\s*#?\\s*(${NAME})=(.*)$`).exec(line);
    const name = match?.[1];
    if (!name) return;
    if (names.has(name)) problems.push({ line: index + 1, message: `${name} est cité deux fois` });
    names.add(name);
    const value = (match[2] ?? "").replace(/(^|\s)#.*$/, "").trim();
    if ((SECRET_NAME.test(name) && value !== "") || SECRET_VALUE.test(value))
      problems.push({
        line: index + 1,
        message: `${name} contient un secret : aucune valeur, même en commentaire`,
      });
  });
  return { names, problems };
}

export function envProblems(input: {
  /** Noms présents dans `.env.example`. */
  cited: ReadonlySet<string>;
  /** Noms à documenter, avec le fichier qui les lit. */
  required: ReadonlyMap<string, string>;
  /** Noms lus n'importe où dans le dépôt (code, scripts, configuration). */
  mentioned: ReadonlySet<string>;
  exceptions: ReadonlyMap<string, string>;
}): string[] {
  const { cited, required, mentioned, exceptions } = input;
  const problems: string[] = [];
  for (const [name, path] of required)
    if (!cited.has(name) && !exceptions.has(name))
      problems.push(`.env.example : ${name} manque (lue par ${path})`);
  for (const name of cited)
    if (!mentioned.has(name))
      problems.push(`.env.example : ${name} n'est lue nulle part, à retirer`);
  for (const name of exceptions.keys())
    if (!required.has(name) || cited.has(name))
      problems.push(`tools/repo-check/src/env.ts : l'exception ${name} ne sert plus, à retirer`);
  return problems;
}
