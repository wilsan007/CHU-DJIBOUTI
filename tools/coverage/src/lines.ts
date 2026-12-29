/**
 * Lecture de la couverture mesurée par V8 (Node et Chromium). Fonctions pures, testées dans test/lines.test.ts.
 * Règle unique pour tout le projet : seules les lignes qui produisent du code comptent (ni types, ni commentaires, ni lignes
 * vides) ; une ligne est couverte dès qu'une de ses parties a été exécutée, comme dans le rapport de Node.
 */
import ts from "typescript";

export interface FunctionCoverage {
  ranges: { startOffset: number; endOffset: number; count: number }[];
}

/** Un lien entre une position du code exécuté et une position du fichier d'origine (numéros à partir de 0). */
export interface Segment {
  line: number;
  column: number;
  sourceLine: number;
  sourceColumn: number;
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Nombres d'un segment, en base 64 à longueur variable (format des cartes des sources). */
function decodeFields(text: string): number[] {
  const fields: number[] = [];
  let value = 0;
  let shift = 0;
  for (const char of text) {
    const digit = BASE64.indexOf(char);
    value += (digit & 31) << shift;
    if (digit & 32) shift += 5;
    else {
      fields.push(value & 1 ? -(value >> 1) : value >> 1);
      value = 0;
      shift = 0;
    }
  }
  return fields;
}

/** Décode le champ `mappings` d'une carte des sources (une seule source par carte). */
export function decodeMappings(mappings: string): Segment[] {
  const segments: Segment[] = [];
  let sourceLine = 0;
  let sourceColumn = 0;
  mappings.split(";").forEach((group, line) => {
    let column = 0;
    for (const text of group.split(",")) {
      const [move, , down, right] = decodeFields(text);
      column += move ?? 0;
      if (down === undefined || right === undefined) continue;
      sourceLine += down;
      sourceColumn += right;
      segments.push({ line, column, sourceLine, sourceColumn });
    }
  });
  return segments;
}

/** Caractères exécutés (1) ou non (0). V8 donne les plages de l'extérieur vers l'intérieur : la dernière l'emporte. */
export function executedChars(length: number, functions: FunctionCoverage[]): Uint8Array {
  const executed = new Uint8Array(length);
  const ranges = functions.flatMap((f) => f.ranges);
  ranges.sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
  for (const r of ranges) executed.fill(r.count > 0 ? 1 : 0, r.startOffset, r.endOffset);
  return executed;
}

const lineStarts = (text: string): number[] => {
  const starts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return starts;
};

/** Lignes d'origine présentes dans le code exécuté → exécutées ou non. */
export function linesFromSegments(
  code: string,
  segments: Segment[],
  executed: Uint8Array,
): Map<number, boolean> {
  const starts = lineStarts(code);
  const lines = new Map<number, boolean>();
  for (const s of segments) {
    const offset = (starts[s.line] ?? code.length) + s.column;
    if (!/\S/.test(code[offset] ?? " ")) continue;
    lines.set(s.sourceLine, (lines.get(s.sourceLine) ?? false) || executed[offset] === 1);
  }
  return lines;
}

/** Positions du fichier d'origine qui produisent du code, d'après le compilateur TypeScript. */
export function codePositions(path: string, source: string): Segment[] {
  const { sourceMapText } = ts.transpileModule(source, {
    fileName: path,
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.ReactJSX,
      verbatimModuleSyntax: true,
      sourceMap: true,
      removeComments: true,
      allowJs: true,
    },
  });
  const { mappings } = JSON.parse(sourceMapText ?? "{}") as { mappings?: string };
  // Node exécute le fichier sans rien déplacer (les types deviennent des espaces) : la position exécutée est celle d'origine.
  return decodeMappings(mappings ?? "").map((s) => ({
    ...s,
    line: s.sourceLine,
    column: s.sourceColumn,
  }));
}

/** Carte des sources placée par Vite à la fin de chaque module. */
export function inlineMappings(code: string): string | null {
  const marks = [...code.matchAll(/\/\/# sourceMappingURL=data:application\/json;base64,(\S+)/g)];
  const last = marks.at(-1)?.[1];
  if (!last) return null;
  return (JSON.parse(Buffer.from(last, "base64").toString("utf8")) as { mappings: string })
    .mappings;
}
