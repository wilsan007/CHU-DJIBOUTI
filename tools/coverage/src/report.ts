/** Ce qui est mesuré, et le calcul des totaux. Fonctions pures, testées dans test/lines.test.ts. */

/** Le code du projet, sans les tests eux-mêmes ni les fichiers de réglage. */
export function isMeasured(path: string): boolean {
  if (!/\.(ts|tsx|js|mjs)$/.test(path) || /\.d\.m?ts$/.test(path)) return false;
  if (/(^|\/)(test|e2e)\//.test(path) || path === "tools/dev-stack/e2e.mjs") return false;
  return !/\.config\.(ts|js|mjs)$/.test(path);
}

export interface Part {
  name: string;
  covered: number;
  total: number;
}

/** Totaux par partie du projet (`services/api`, `apps/portal`…) et pour l'ensemble. */
export function summarize(files: Map<string, Map<number, boolean>>): {
  parts: Part[];
  covered: number;
  total: number;
} {
  const parts = new Map<string, Part>();
  let covered = 0;
  let total = 0;
  for (const [path, lines] of files) {
    const name = path.split("/").slice(0, 2).join("/");
    const part = parts.get(name) ?? { name, covered: 0, total: 0 };
    const done = [...lines.values()].filter(Boolean).length;
    part.covered += done;
    part.total += lines.size;
    covered += done;
    total += lines.size;
    parts.set(name, part);
  }
  return {
    parts: [...parts.values()].sort((a, b) => a.name.localeCompare(b.name)),
    covered,
    total,
  };
}

/** 3, 4, 5, 9 → « 3-5, 9 ». */
export function ranges(numbers: number[]): string {
  const out: [number, number][] = [];
  for (const n of [...numbers].sort((a, b) => a - b)) {
    const last = out.at(-1);
    if (last && n === last[1] + 1) last[1] = n;
    else out.push([n, n]);
  }
  return out.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(", ");
}
