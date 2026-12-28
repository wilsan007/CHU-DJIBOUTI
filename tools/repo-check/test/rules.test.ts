import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { envNamesMentioned, envNamesRead, envProblems, parseEnvExample } from "../src/env.ts";
import { deadLinks } from "../src/links.ts";
import { envExampleValueLines, findSecret, isForbiddenPath } from "../src/rules.ts";

test("fichiers interdits : .env, clés, sauvegardes", () => {
  for (const p of [
    ".env",
    ".env.production",
    "infra/.env.local",
    "certs/server.key",
    "a/b/id.pem",
    "backup/db.dump",
    "x/y.sql.gz",
    "secrets/token.txt",
  ]) {
    assert.equal(isForbiddenPath(p), true, p);
  }
});

test("fichiers autorisés : .env.example et sources ordinaires", () => {
  for (const p of [".env.example", "services/api/.env.example", "README.md", "src/keyboard.ts"]) {
    assert.equal(isForbiddenPath(p), false, p);
  }
});

test("détection de secrets dans le contenu", () => {
  // Les marqueurs sont coupés en deux pour que ce fichier ne soit pas lui-même détecté comme un secret.
  const begin = "-----BEGIN ";
  assert.equal(findSecret(`${begin}RSA PRIVATE KEY-----\nabc`), "clé privée");
  assert.equal(findSecret(`${begin}PRIVATE KEY-----`), "clé privée");
  assert.equal(findSecret("token=ghp_" + "a".repeat(36)), "jeton d'accès GitHub");
  assert.equal(findSecret("export const nom = 'Fatouma';"), null);
});

test(".env.example : seuls les noms sont autorisés", () => {
  const ok = "# commentaire\nKEYCLOAK_REALM=               # chu\nTZ=\n\nCHU_ENV=   \n";
  assert.deepEqual(envExampleValueLines(ok), []);
  const bad = "A=\nPASSWORD=secret\nB=1 # note\n";
  assert.deepEqual(envExampleValueLines(bad), [2, 3]);
});

test("variables lues : accès direct, valeur par défaut, déstructuration, schéma, fonction d'aide", () => {
  const read = (source: string) => [...envNamesRead(source).names].sort();
  assert.deepEqual(read("Number(process.env.DELAI ?? 24); env.CHU_ENV; e?.X;"), [
    "CHU_ENV",
    "DELAI",
  ]);
  assert.deepEqual(read('process.env["ENTRE_CROCHETS"]'), ["ENTRE_CROCHETS"]);
  assert.deepEqual(read("const {\n  UN,\n  DEUX: autre,\n  TROIS = '3',\n} = process.env;"), [
    "DEUX",
    "TROIS",
    "UN",
  ]);
  assert.deepEqual(
    read("const S = z.object({\n  PORT: z.coerce.number(),\n});\nS.parse(process.env);"),
    ["PORT"],
  );
  assert.deepEqual(read('const need = (n) => process.env[n];\nneed("JETON"); need(\n"URL_X");'), [
    "JETON",
    "URL_X",
  ]);
  assert.deepEqual(read("function f(reglages: NodeJS.ProcessEnv) { return reglages.SMS_URL; }"), [
    "SMS_URL",
  ]);
  assert.deepEqual(read("import.meta.env.VITE_BANDEAU"), ["VITE_BANDEAU"]);
});

test("variables lues : ni les commentaires, ni un schéma sans rapport avec l'environnement", () => {
  assert.deepEqual(
    [
      ...envNamesRead("// process.env.ANCIEN\n/* env.VIEUX */\nconst u = 'http://x'; env.VRAI;")
        .names,
    ],
    ["VRAI"],
  );
  assert.deepEqual([...envNamesRead("z.object({ CODE: z.string() });").names], []);
});

test("nom de variable illisible par le contrôle : signalé au lieu d'être ignoré", () => {
  assert.equal(envNamesRead("const v = process.env[nom];").unreadable, true);
  assert.equal(envNamesRead('const g = (n) => process.env[n]; g("A_B");').unreadable, false);
});

test("noms cités par les scripts et les fichiers de configuration", () => {
  const text = 'A_B="${C_D:-x}" $E_F ${G_H:?} $minuscule ${ENV:I_J}\n# $K_L\n';
  assert.deepEqual([...envNamesMentioned(text)].sort(), ["C_D", "E_F", "G_H", "I_J"]);
});

test(".env.example : noms obligatoires et facultatifs, doublons, secrets en commentaire", () => {
  const parsed = parseEnvExample(
    "# Texte : A = b\nUN=  # x\n# DEUX=3\n#TROIS=\nUN=\n# MOT_PASSWORD=abc\n# BASE_URL=pg://u:x@h/b\n",
  );
  assert.deepEqual([...parsed.names], ["UN", "DEUX", "TROIS", "MOT_PASSWORD", "BASE_URL"]);
  assert.deepEqual(parsed.problems, [
    { line: 5, message: "UN est cité deux fois" },
    { line: 6, message: "MOT_PASSWORD contient un secret : aucune valeur, même en commentaire" },
    { line: 7, message: "BASE_URL contient un secret : aucune valeur, même en commentaire" },
  ]);
});

test("comparaison de .env.example avec le code", () => {
  const problems = envProblems({
    cited: new Set(["LUE", "OBSOLETE"]),
    required: new Map([
      ["LUE", "a.ts"],
      ["OUBLIEE", "b.ts"],
      ["EXCEPTEE", "c.ts"],
    ]),
    mentioned: new Set(["LUE", "OUBLIEE", "EXCEPTEE"]),
    exceptions: new Map([
      ["EXCEPTEE", "posée par l'image"],
      ["PERIMEE", "plus lue"],
    ]),
  });
  assert.equal(problems.length, 3);
  assert.match(problems[0] ?? "", /OUBLIEE.*b\.ts/);
  assert.match(problems[1] ?? "", /OBSOLETE/);
  assert.match(problems[2] ?? "", /PERIMEE/);
});

test("liens relatifs : fichiers, dossiers, ancres, espaces, racine", () => {
  const files = ["README.md", "docs/a.md", "docs/b/c d.md", "docs/b/e(1).md"];
  const dead = (text: string) => deadLinks("docs/a.md", text, files).map((d) => d.target);
  assert.deepEqual(
    dead(
      "[1](../README.md) [2](b/) [3](b/c%20d.md#titre) [4](<b/c d.md>) [5](#ici) [6](https://x.org/y)\n" +
        '[7](/README.md "titre") [8](mailto:x) [9](b/e(1).md) [10](..) ![i](b)',
    ),
    [],
  );
  assert.deepEqual(dead("[a](absent.md) ![b](b/x.png)\n\n[r]: ../perdu.md"), [
    "absent.md",
    "b/x.png",
    "../perdu.md",
  ]);
  assert.deepEqual(dead("[a](../readme.md) [b](../../dehors.md)"), [
    "../readme.md",
    "../../dehors.md",
  ]);
  assert.deepEqual(deadLinks("docs/a.md", "x\n\n[a](non.md)", files), [
    { line: 3, target: "non.md" },
  ]);
});

test("liens relatifs : le code cité n'est pas un lien", () => {
  const text = "`[a](x.md)`\n```md\n[b](y.md)\n```\n~~~\n[c](z.md)\n~~~\n[d](w.md)";
  assert.deepEqual(deadLinks("a.md", text, ["a.md"]), [{ line: 8, target: "w.md" }]);
});

test("la commande échoue sur un dépôt fautif et réussit une fois corrigé", () => {
  const dir = mkdtempSync(join(tmpdir(), "chu-repo-check-"));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const run = () =>
    spawnSync(process.execPath, [resolve(import.meta.dirname, "../src/cli.ts")], {
      cwd: dir,
      encoding: "utf8",
    });
  try {
    execFileSync("git", ["init", "-q"], { cwd: dir });
    write("services/x/src/main.ts", "process.env.NOUVELLE; process.env.NODE_ENV;");
    write("tools/y/src/cli.ts", "process.env.TEST_DATABASE_ADMIN_URL;");
    write(".env.example", "ANCIENNE=\n# TEST_DATABASE_ADMIN_URL=\n");
    write("Été.md", "[mort](absent.md)");
    const bad = run();
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /NOUVELLE/);
    assert.match(bad.stderr, /ANCIENNE/);
    assert.match(bad.stderr, /Été\.md:1 : lien mort \(absent\.md\)/);

    write(".env.example", "NOUVELLE=\n# TEST_DATABASE_ADMIN_URL=\n");
    write("absent.md", "présent");
    const good = run();
    assert.equal(good.status, 0, good.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
