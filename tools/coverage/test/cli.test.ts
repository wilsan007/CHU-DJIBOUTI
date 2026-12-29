import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { withCoverage } from "../src/browser.mjs";

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

test("rapport : vrai relevé de Node, module servi par Vite, fichier jamais chargé, minimum demandé", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "couverture-")));
  const put = (name: string, text: string) => writeFileSync(join(dir, name), text);
  const report = (...args: string[]) =>
    spawnSync(process.execPath, [CLI, "raw", ...args], { cwd: dir, encoding: "utf8" });
  try {
    execFileSync("git", ["init", "-q"], { cwd: dir });
    for (const d of ["tools/a", "tools/b", "apps/portal/src", "raw"])
      mkdirSync(join(dir, d), { recursive: true });
    put(".gitignore", "raw\ncoverage\n");
    put("package.json", '{"type":"module"}');
    put("tools/a/run.ts", 'const n: number = 2;\nif (n > 3) {\n  throw new Error("non");\n}\n');
    put("tools/b/never.ts", "export const a = 1;\nexport const b = 2;\n");
    execFileSync(process.execPath, [join(dir, "tools/a/run.ts")], {
      env: { ...process.env, NODE_V8_COVERAGE: join(dir, "raw") },
    });
    // Module « servi » : la ligne 1 servie vient de la ligne 2 du fichier d'origine ; la 3 n'est pas servie et ne compte pas.
    put("apps/portal/src/x.ts", "// commentaire\nexport const x = 1;\nexport const y = 2;\n");
    const map = Buffer.from(JSON.stringify({ mappings: "AACA" })).toString("base64");
    const code = `export const x = 1;\n//# source${"MappingURL"}=data:application/json;base64,${map}`;
    put("raw/x.js", code);
    const ranges = [{ startOffset: 0, endOffset: code.length, count: 1 }];
    const entry = { path: "apps/portal/src/x.ts", code: "x.js", functions: [{ ranges }] };
    put("raw/browser.json", JSON.stringify({ result: [entry, entry] }));
    put("raw/coupe.json", "{");

    const { status, stdout, stderr } = report("--manques");
    assert.equal(status, 0, stderr);
    assert.match(stderr, /Relevé illisible, ignoré : coupe\.json/);
    assert.match(stdout, /\| apps\/portal \| 1 \/ 1 \| 100,0 % \|/);
    assert.match(stdout, /\| tools\/b \| 0 \/ 2 \| 0,0 % \|/);
    assert.match(stdout, /tools\/a\/run\.ts \(.*\) : 3/);
    assert.match(readFileSync(join(dir, "coverage/lcov.info"), "utf8"), /SF:tools\/b\/never\.ts/);

    const low = report("--minimum=90");
    assert.equal(low.status, 1);
    assert.match(low.stderr, /sous le minimum demandé \(90 %\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Faux navigateur : les mêmes gestes que Playwright, sans fenêtre. Ses pages partagent un seul moteur, comme les vraies. */
function fakeBrowser() {
  const calls: string[] = [];
  type Page = Record<"goto" | "reload" | "close", () => Promise<void>>;
  const pages: Page[] = [];
  const opened: ((page: unknown) => void)[] = [];
  const url = "http://localhost/src/App.tsx?t=1";
  const answers: Record<string, unknown> = {
    "Debugger.getScriptSource": { scriptSource: "let a;" },
    "Profiler.takePreciseCoverage": {
      result: [
        { url, functions: [] },
        { url: "http://localhost/node_modules/x.js", functions: [] },
        { url: "", functions: [] },
      ],
    },
  };
  const session = {
    on: (_: string, seen: (script: unknown) => void) => seen({ scriptId: "1", url }),
    send: async (method: string) => {
      calls.push(method);
      return answers[method] ?? {};
    },
  };
  const context = {
    on: (_: string, listener: (page: unknown) => void) => opened.push(listener),
    newPage: async () => makePage(),
    newCDPSession: async () => session,
    pages: () => pages,
    close: async () => void pages.splice(0),
  };
  function makePage(): Page {
    const closed: (() => void)[] = [];
    const page = {
      context: () => context,
      on: (_: string, listener: () => void) => closed.push(listener),
      goto: async () => {},
      reload: async () => {},
      close: async () => {
        pages.splice(pages.indexOf(page), 1);
        closed.forEach((listener) => listener());
      },
    };
    pages.push(page);
    opened.forEach((listener) => listener(page));
    return page;
  }
  const browser = {
    newContext: async () => context,
    newPage: async () => makePage(),
    contexts: () => [context],
    close: async () => {},
  };
  return { type: { launch: async () => browser }, calls };
}

test("navigateur : relevé avant chaque départ, sur le portail seulement ; les autres fenêtres continuent de compter", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pages-"));
  try {
    const fake = fakeBrowser();
    const browser = await withCoverage(fake.type, dir).launch();
    const context = await browser.newContext();
    await context.newPage();
    const popup = await context.newPage();
    const records = () => readdirSync(dir).filter((f) => f.startsWith("browser-"));
    await popup.reload();
    assert.equal(records().length, 2, "les deux fenêtres sont relevées ensemble");
    fake.calls.length = 0;
    await popup.close();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(fake.calls.at(-1), "Profiler.startPreciseCoverage", "la fenêtre restante repart");
    await context.close();
    await (await browser.newPage()).goto();
    await browser.close();
    const { result } = JSON.parse(readFileSync(join(dir, String(records()[0])), "utf8"));
    assert.deepEqual(
      result.map((r: { path: string }) => r.path),
      ["apps/portal/src/App.tsx"],
    );
    assert.equal(readdirSync(dir).filter((f) => f.endsWith(".js")).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
