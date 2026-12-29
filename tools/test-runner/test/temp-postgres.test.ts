import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startTempPostgres } from "../src/temp-postgres.ts";

/* Faux programmes PostgreSQL : ils notent leurs arguments. Seul l'enchaînement est vérifié ici ; tous les autres tests du dépôt
   tournent sur le vrai serveur jetable. */
let dir = "";
let journal = "";
const previous = process.env.PG_BIN;
const program = (name: string, body: string) =>
  writeFileSync(join(dir, name), `#!/bin/sh\necho "${name} $*" >> "${journal}"\n${body}\n`, {
    mode: 0o755,
  });
before(() => {
  dir = mkdtempSync(join(tmpdir(), "faux-pg-"));
  journal = join(dir, "journal");
});
after(() => {
  if (previous === undefined) delete process.env.PG_BIN;
  else process.env.PG_BIN = previous;
  rmSync(dir, { recursive: true, force: true });
});
const lines = () => readFileSync(journal, "utf8").trim().split("\n");
const asRoot = process.getuid?.() === 0; // le script passerait alors par le compte « postgres »

test("PG_BIN sans initdb : l'erreur le dit", async () => {
  process.env.PG_BIN = dir;
  await assert.rejects(startTempPostgres(), /PG_BIN ne contient pas initdb/);
});

test(
  "serveur jetable : autre langue si la première manque, puis tout est effacé à l'arrêt",
  { skip: asRoot },
  async () => {
    process.env.PG_BIN = dir;
    program("initdb", 'case "$*" in *C.UTF-8*) exit 1;; esac');
    program("pg_ctl", "exit 0");
    const server = await startTempPostgres();
    assert.match(server.adminUrl, /^postgres:\/\/postgres@127\.0\.0\.1:\d+\/postgres$/);
    assert.match(lines()[1] ?? "", /en_US\.UTF-8/);
    assert.match(lines()[2] ?? "", /fsync=off.* start$/);
    const data = /-D (\S+)/.exec(lines()[2] ?? "")?.[1] ?? "";
    server.stop();
    assert.match(lines()[3] ?? "", /stop$/);
    assert.equal(existsSync(join(data, "..")), false);
  },
);

test(
  "échec de la création ou du démarrage : le message du programme est rendu",
  { skip: asRoot },
  async () => {
    process.env.PG_BIN = dir;
    program("initdb", "echo 'disque plein' >&2; exit 1");
    await assert.rejects(startTempPostgres(), /initdb a échoué : disque plein/);
    program("initdb", "exit 0");
    program("pg_ctl", "echo 'port occupé' >&2; exit 1");
    await assert.rejects(startTempPostgres(), /Démarrage de PostgreSQL impossible : port occupé/);
  },
);
