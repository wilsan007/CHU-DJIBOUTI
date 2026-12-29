import { posix } from "node:path";

/** Remplace le code cité par des espaces : un exemple de lien n'est pas un lien. Les numéros de ligne ne bougent pas. */
function withoutCode(text: string): string {
  let fence: string | null = null;
  return text
    .split("\n")
    .map((line) => {
      const mark = /^\s*(?:[-*>]\s+|\d+\.\s+)*(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence !== null) {
        if (mark?.startsWith(fence)) fence = null;
        return "";
      }
      if (mark) {
        fence = mark;
        return "";
      }
      return line.replace(/(`+)(?!`).*?[^`]\1(?!`)/g, " ");
    })
    .join("\n");
}

// Une adresse peut être entre chevrons, ou contenir un niveau de parenthèses.
const INLINE =
  /\]\(\s*(?:<([^>\n]*)>|((?:[^\s()]|\([^\s()]*\))+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
const REFERENCE = /^ {0,3}\[[^\]^][^\]]*\]:\s*(?:<([^>\n]*)>|(\S+))/gm;

/**
 * Liens relatifs d'un fichier Markdown qui ne mènent à aucun fichier ni dossier de `files` (chemins du dépôt). La casse compte,
 * comme sur GitHub et sous Linux. Les ancres (`#titre`) ne sont pas vérifiées.
 */
export function deadLinks(
  path: string,
  text: string,
  files: Iterable<string>,
): { line: number; target: string }[] {
  const known = new Set<string>(["."]);
  for (const file of files)
    for (let p = file; p !== "." && !known.has(p); p = posix.dirname(p)) known.add(p);

  const dead: { index: number; target: string }[] = [];
  const code = withoutCode(text);
  for (const match of [...code.matchAll(INLINE), ...code.matchAll(REFERENCE)]) {
    const target = match[1] ?? match[2] ?? "";
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//")) continue;
    let file = target.replace(/[?#].*$/, "");
    if (file === "") continue;
    try {
      file = decodeURIComponent(file);
    } catch {
      // « % » isolé : le nom est comparé tel quel.
    }
    const full = file.startsWith("/") ? file.slice(1) : posix.join(posix.dirname(path), file);
    if (!known.has(posix.normalize(full || ".").replace(/(.)\/$/, "$1")))
      dead.push({ index: match.index, target });
  }
  return dead
    .sort((a, b) => a.index - b.index)
    .map(({ index, target }) => ({ line: code.slice(0, index).split("\n").length, target }));
}
