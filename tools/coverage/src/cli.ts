/**
 * Rapport de couverture de TOUT le projet : tests Node, services de la pile d'essai et portail dans le navigateur.
 *   node tools/coverage/src/cli.ts [dossier…]      dossiers de relevés V8 (par défaut coverage/raw)
 *   --manques[=texte]   lignes jamais exécutées, pour les fichiers dont le chemin contient ce texte
 *   --minimum=90        échoue si le total est en dessous
 * Un fichier jamais chargé compte pour zéro : il n'est pas oublié du total.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  codePositions,
  decodeMappings,
  executedChars,
  inlineMappings,
  linesFromSegments,
  type FunctionCoverage,
  type Segment,
} from "./lines.ts";
import { isMeasured, ranges, summarize } from "./report.ts";

interface Entry {
  url?: string;
  path?: string;
  code?: string;
  functions: FunctionCoverage[];
}

const args = process.argv.slice(2);
const option = (name: string): string | undefined =>
  args.find((a) => a === `--${name}` || a.startsWith(`--${name}=`))?.slice(name.length + 3);
const directories = args.filter((a) => !a.startsWith("--"));
if (directories.length === 0) directories.push("coverage/raw");

const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
  encoding: "utf8",
})
  .split("\n")
  .filter((path) => isMeasured(path) && existsSync(path));

const root = resolve(".");
const sources = new Map<string, { code: string; positions: Segment[] }>();
const lines = new Map<string, Map<number, boolean>>();
for (const path of files) {
  const code = readFileSync(path, "utf8");
  const positions = codePositions(path, code);
  sources.set(path, { code, positions });
  lines.set(path, linesFromSegments(code, positions, new Uint8Array(code.length)));
}

/** Lignes présentes dans le code que le navigateur a reçu : Vite en fusionne (« ) : ( », listes d'imports), qui ne comptent pas. */
const delivered = new Map<string, Set<number>>();
const served = new Map<string, { code: string; positions: Segment[] }>();
function servedModule(directory: string, name: string): { code: string; positions: Segment[] } {
  const file = join(directory, name);
  let found = served.get(file);
  if (!found) {
    const code = readFileSync(file, "utf8");
    found = { code, positions: decodeMappings(inlineMappings(code) ?? "") };
    served.set(file, found);
  }
  return found;
}

for (const directory of directories)
  for (const name of readdirSync(directory).filter((f) => f.endsWith(".json"))) {
    let data: { result?: Entry[] };
    try {
      data = JSON.parse(readFileSync(join(directory, name), "utf8")) as { result?: Entry[] };
    } catch {
      console.warn(`Relevé illisible, ignoré : ${name}`);
      continue;
    }
    for (const entry of data.result ?? []) {
      const path =
        entry.path ??
        (entry.url?.startsWith("file:")
          ? relative(root, fileURLToPath(entry.url.split("?")[0] ?? ""))
          : "");
      const known = lines.get(path);
      const original = sources.get(path);
      if (!known || !original) continue;
      const { code, positions } = entry.code ? servedModule(directory, entry.code) : original;
      const seen = linesFromSegments(code, positions, executedChars(code.length, entry.functions));
      for (const [line, done] of seen) if (done && known.has(line)) known.set(line, true);
      if (entry.code) {
        const present = delivered.get(path) ?? new Set();
        for (const line of seen.keys()) present.add(line);
        delivered.set(path, present);
      }
    }
  }
for (const [path, present] of delivered)
  for (const line of lines.get(path)?.keys() ?? [])
    if (!present.has(line)) lines.get(path)?.delete(line);

const report = summarize(lines);
const percent = (covered: number, total: number): string =>
  total === 0 ? "—" : `${((100 * covered) / total).toFixed(1).replace(".", ",")} %`;
console.log("| Partie | Lignes couvertes | Taux |\n| --- | --- | --- |");
for (const part of report.parts)
  console.log(
    `| ${part.name} | ${part.covered} / ${part.total} | ${percent(part.covered, part.total)} |`,
  );
console.log(
  `| **Projet** | ${report.covered} / ${report.total} | **${percent(report.covered, report.total)}** |`,
);

mkdirSync("coverage", { recursive: true });
writeFileSync(
  "coverage/lcov.info",
  [...lines]
    .map(
      ([path, found]) =>
        `SF:${path}\n${[...found]
          .sort(([a], [b]) => a - b)
          .map(([line, done]) => `DA:${line + 1},${done ? 1 : 0}`)
          .join("\n")}\nend_of_record\n`,
    )
    .join(""),
);

const wanted = option("manques");
if (wanted !== undefined)
  for (const [path, found] of [...lines].sort(([a], [b]) => a.localeCompare(b))) {
    const missing = [...found].filter(([, done]) => !done).map(([line]) => line + 1);
    if (missing.length > 0 && path.includes(wanted))
      console.log(
        `${path} (${percent(found.size - missing.length, found.size)}) : ${ranges(missing)}`,
      );
  }

const minimum = Number(option("minimum") ?? 0);
if ((100 * report.covered) / report.total < minimum) {
  console.error(`Couverture sous le minimum demandé (${minimum} %).`);
  process.exit(1);
}
