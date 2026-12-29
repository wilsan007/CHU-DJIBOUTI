import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const SCRIPT = fileURLToPath(new URL("../../../infra/supabase/set-passwords.mjs", import.meta.url));

test("mots de passe Supabase : écrits dans .env seulement, envoyés sous forme d'empreinte, jamais remplacés", () => {
  const dir = mkdtempSync(join(tmpdir(), "supabase-"));
  try {
    // Faux client Supabase : note la requête reçue au lieu de joindre un vrai projet.
    mkdirSync(join(dir, "bin"));
    writeFileSync(
      join(dir, "bin/supabase"),
      `#!/bin/sh\nprintf '%s' "$4" > "${dir}/requete.sql"\n`,
      {
        mode: 0o755,
      },
    );
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [SCRIPT, ...args], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, PATH: `${dir}/bin:${process.env.PATH}` },
      });
    assert.match(run().stderr, /Usage/);

    const done = run("projet", "pooler.exemple.org");
    assert.equal(done.status, 0, done.stderr);
    const env = readFileSync(join(dir, ".env"), "utf8");
    assert.equal(statSync(join(dir, ".env")).mode & 0o777, 0o600);
    const passwords = [...env.matchAll(/:([0-9a-f]{48})@pooler\.exemple\.org/g)].map((m) => m[1]);
    assert.equal(new Set(passwords).size, 2);
    const sql = readFileSync(join(dir, "requete.sql"), "utf8");
    assert.match(sql, /chu_migrator password 'SCRAM-SHA-256\$4096:/);
    for (const password of passwords) {
      assert.ok(!sql.includes(String(password)));
      assert.ok(!done.stdout.includes(String(password)));
    }

    const again = run("projet", "pooler.exemple.org");
    assert.equal(again.status, 1);
    assert.match(again.stderr, /existe déjà/);
    assert.equal(readFileSync(join(dir, ".env"), "utf8"), env);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
