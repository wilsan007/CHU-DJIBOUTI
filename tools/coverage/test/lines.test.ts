import assert from "node:assert/strict";
import { test } from "node:test";
import {
  codePositions,
  decodeMappings,
  executedChars,
  inlineMappings,
  linesFromSegments,
} from "../src/lines.ts";
import { isMeasured, ranges, summarize } from "../src/report.ts";

const SOURCE = `// Un commentaire ne compte pas.
interface Shape {
  side: number;
}

export function area(s: Shape): number {
  // Un commentaire dans une fonction non plus.
  if (s.side < 0) {
    throw new Error("négatif");
  }
  return s.side * s.side;
}
`;

const cover = (from: string, to: string, count: number) => ({
  startOffset: SOURCE.indexOf(from),
  endOffset: SOURCE.indexOf(to) + to.length,
  count,
});

test("seules les lignes qui produisent du code comptent", () => {
  const positions = codePositions("area.ts", SOURCE);
  const lines = linesFromSegments(SOURCE, positions, new Uint8Array(SOURCE.length));
  const numbers = [...lines.keys()].map((l) => l + 1).sort((a, b) => a - b);
  for (const code of [6, 8, 9, 11]) assert.ok(numbers.includes(code), `ligne ${code}`);
  for (const silent of [1, 2, 3, 4, 5, 7]) assert.ok(!numbers.includes(silent), `ligne ${silent}`);
});

test("une branche jamais prise reste non couverte dans une fonction exécutée", () => {
  const executed = executedChars(SOURCE.length, [
    { ranges: [{ startOffset: 0, endOffset: SOURCE.length, count: 1 }] },
    {
      ranges: [
        cover("function area", "s.side * s.side;\n}", 3),
        cover("{\n    throw", ";\n  }\n  r", 0),
      ],
    },
  ]);
  const lines = linesFromSegments(SOURCE, codePositions("area.ts", SOURCE), executed);
  assert.equal(lines.get(5), true);
  assert.equal(lines.get(8), false);
  assert.equal(lines.get(10), true);
});

test("les plages données dans le désordre donnent le même résultat", () => {
  const outer = { startOffset: 0, endOffset: 10, count: 1 };
  const inner = { startOffset: 2, endOffset: 5, count: 0 };
  assert.deepEqual(
    executedChars(10, [{ ranges: [inner] }, { ranges: [outer] }]),
    executedChars(10, [{ ranges: [outer, inner] }]),
  );
});

test("les cartes des sources sont décodées, nombres négatifs et longs compris", () => {
  // AAAA : début. gBAAgB : colonne 16, même ligne, colonne d'origine 16. Ligne suivante : une ligne plus bas, 16 colonnes avant.
  assert.deepEqual(decodeMappings("AAAA,gBAAgB;AAChB"), [
    { line: 0, column: 0, sourceLine: 0, sourceColumn: 0 },
    { line: 0, column: 16, sourceLine: 0, sourceColumn: 16 },
    { line: 1, column: 0, sourceLine: 1, sourceColumn: 0 },
  ]);
  assert.deepEqual(decodeMappings("A;;"), []);
});

test("la carte ajoutée par Vite est lue ; sans carte, rien n'est inventé", () => {
  const map = Buffer.from(JSON.stringify({ mappings: "AAAA" })).toString("base64");
  const mark = "//# source" + "MappingURL=data:application/json;base64,";
  assert.equal(inlineMappings(`let a;\n${mark}${map}`), "AAAA");
  assert.equal(inlineMappings("let a;"), null);
});

test("les tests et les réglages ne sont pas mesurés", () => {
  assert.ok(isMeasured("services/api/src/app.ts"));
  assert.ok(isMeasured("apps/portal/src/App.tsx"));
  for (const path of [
    "services/api/test/admin.test.ts",
    "apps/portal/e2e/lib.mjs",
    "tools/dev-stack/e2e.mjs",
    "apps/portal/vite.config.ts",
    "eslint.config.js",
    "types/qr.d.ts",
    "README.md",
  ])
    assert.ok(!isMeasured(path), path);
});

test("totaux par partie et pour le projet ; un fichier jamais chargé pèse dans le total", () => {
  const report = summarize(
    new Map([
      [
        "services/api/src/a.ts",
        new Map([
          [0, true],
          [1, false],
        ]),
      ],
      [
        "apps/portal/src/b.tsx",
        new Map([
          [0, false],
          [1, false],
        ]),
      ],
    ]),
  );
  assert.deepEqual(report.parts, [
    { name: "apps/portal", covered: 0, total: 2 },
    { name: "services/api", covered: 1, total: 2 },
  ]);
  assert.equal(report.covered, 1);
  assert.equal(report.total, 4);
});

test("les lignes manquantes sont regroupées", () => {
  assert.equal(ranges([9, 3, 5, 4]), "3-5, 9");
  assert.equal(ranges([]), "");
});
