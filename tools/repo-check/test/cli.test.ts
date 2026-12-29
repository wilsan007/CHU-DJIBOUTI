import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

test("contrôle du dépôt : refuse secret, fichier interdit et valeur d'exemple ; ignore ce que Git ignore", () => {
  const dir = mkdtempSync(join(tmpdir(), "depot-"));
  const put = (name: string, text: string) => writeFileSync(join(dir, name), text);
  const check = () => spawnSync(process.execPath, [CLI], { cwd: dir, encoding: "utf8" });
  try {
    execFileSync("git", ["init", "-q"], { cwd: dir });
    put(".gitignore", "ignore.key\n");
    put("ignore.key", "secret local");
    // Un service qui lit la variable documentée, et NODE_ENV qui en est dispensée.
    mkdirSync(join(dir, "services/essai/src"), { recursive: true });
    put(
      "services/essai/src/propre.ts",
      "export const x = [process.env.CLE, process.env.NODE_ENV];\n",
    );
    put(".env.example", "# commentaire\nCLE=\n");
    put("gros.txt", "x".repeat(1_100_000));
    const clean = check();
    assert.equal(clean.status, 0, clean.stderr);
    assert.match(clean.stdout, /aucun secret détecté/);

    put("serveur.pem", "x");
    put("jeton.txt", `ghp_${"a".repeat(36)}`);
    put(".env.example", "CLE=valeur\n");
    const bad = check();
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /serveur\.pem : fichier interdit/);
    assert.match(bad.stderr, /jeton\.txt : contient un secret probable/);
    assert.match(bad.stderr, /\.env\.example:1/);
    assert.doesNotMatch(bad.stderr, /ignore\.key|ghp_a/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
