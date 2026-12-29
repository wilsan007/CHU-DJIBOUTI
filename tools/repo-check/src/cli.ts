import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import {
  ENV_EXCEPTIONS,
  envNamesMentioned,
  envNamesRead,
  envProblems,
  parseEnvExample,
} from "./env.ts";
import { deadLinks } from "./links.ts";
import { envExampleValueLines, findSecret, isForbiddenPath } from "./rules.ts";

const MAX_SCANNED_BYTES = 1_000_000;

// Fichiers suivis par Git, plus ceux qui seraient ajoutés (non ignorés) : on contrôle ce qui partirait.
const listed = execFileSync(
  "git",
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
  {
    encoding: "utf8",
  },
)
  .split("\0")
  .filter((p) => p !== "" && existsSync(p)); // un fichier supprimé peut être encore indexé

const problems: string[] = [];

/** Code qui doit être documenté dans `.env.example` : services, outils, portail et pile Compose. */
const DOCUMENTED_CODE = /^(services|tools|apps)\/[^/]+\/src\/.*\.(ts|tsx|mjs)$/;
const COMPOSE = /^infra\/compose\/.*\.ya?ml$/;
const SCRIPT_CODE = /\.(ts|tsx|mjs|js)$/;
const TEST_CODE = /(^|\/)test\//;
const SHELL_OR_CONFIG = /(\.(sh|ya?ml|json|toml|template)|Dockerfile|(^|\/)Makefile)$/;
const required = new Map<string, string>();
const mentioned = new Set<string>();

for (const path of listed) {
  if (isForbiddenPath(path)) {
    problems.push(`${path} : fichier interdit dans le dépôt (secret, clé ou sauvegarde)`);
    continue;
  }
  if (statSync(path).size > MAX_SCANNED_BYTES) continue;
  const text = readFileSync(path, "utf8");
  const secret = findSecret(text);
  if (secret) problems.push(`${path} : contient un secret probable (${secret})`);
  if (/(^|\/)\.env\.example$/.test(path)) {
    for (const line of envExampleValueLines(text)) {
      problems.push(`${path}:${line} : .env.example ne doit contenir aucune valeur`);
    }
  }
  if (path.endsWith(".md")) {
    for (const { line, target } of deadLinks(path, text, listed))
      problems.push(`${path}:${line} : lien mort (${target})`);
  }
  if (SCRIPT_CODE.test(path) && !TEST_CODE.test(path)) {
    const { names, unreadable } = envNamesRead(text);
    for (const name of names) mentioned.add(name);
    if (DOCUMENTED_CODE.test(path)) {
      for (const name of names) if (!required.has(name)) required.set(name, path);
      if (unreadable)
        problems.push(`${path} : lit une variable d'environnement dont le nom est introuvable`);
    }
  } else if (SHELL_OR_CONFIG.test(path)) {
    for (const name of envNamesMentioned(text)) {
      mentioned.add(name);
      if (COMPOSE.test(path) && !required.has(name)) required.set(name, path);
    }
  }
}

if (existsSync(".env.example")) {
  const example = parseEnvExample(readFileSync(".env.example", "utf8"));
  for (const { line, message } of example.problems)
    problems.push(`.env.example:${line} : ${message}`);
  problems.push(
    ...envProblems({ cited: example.names, required, mentioned, exceptions: ENV_EXCEPTIONS }),
  );
} else {
  problems.push(".env.example : fichier absent");
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(
  `Contrôle du dépôt : ${listed.length} fichiers, aucun secret détecté, .env.example à jour, aucun lien mort.`,
);
