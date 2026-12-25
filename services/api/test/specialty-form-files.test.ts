import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { FormDefinitionSchema } from "../src/modules/clinical/form-definition.ts";
import { createTestApp, type TestApp } from "./support/app.ts";
import { createTestDatabase, type TestDatabase } from "./support/db.ts";
import { importCatalogs, makeCaller, type Caller } from "./support/scenario.ts";

// Le catalogue d'exemple est un fichier .mjs sans types : import dynamique par URL (contrôlé à l'exécution).
const catalogUrl = new URL("../../../tools/dev-stack/catalog-data.mjs", import.meta.url).href;
const catalog = (await import(catalogUrl)) as {
  departments: [string, string, string][];
  acts: [string, string, string, number, string, string][];
};

const DIR = join(import.meta.dirname, "..", "data", "specialty-forms");
const FILES = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort();
const PARSED = FILES.map((file) => {
  const raw: unknown = JSON.parse(readFileSync(join(DIR, file), "utf8"));
  return { file, form: FormDefinitionSchema.parse(raw) };
});
const DEMO_DEPARTMENTS = new Set(catalog.departments.map((d) => d[0]));
const DEMO_ACTS = new Set(catalog.acts.map((a) => a[0]));

test("P9-03 : chaque fichier de formulaire est valide, sans code en double, et vise des services et actes du catalogue d'exemple", () => {
  assert.ok(FILES.length >= 40, `formulaires trouvés : ${FILES.length}`);
  const codes = new Set<string>();
  for (const { file, form } of PARSED) {
    assert.equal(form.code, file.replace(/\.json$/, ""), `nom de fichier = code : ${file}`);
    assert.ok(!codes.has(form.code), `code en double : ${form.code}`);
    codes.add(form.code);
    assert.ok(form.fr.trim() && form.ar.trim(), `libellés français et arabe : ${form.code}`);
    for (const code of form.departments)
      assert.ok(DEMO_DEPARTMENTS.has(code), `service absent du catalogue : ${code} (${form.code})`);
    for (const code of form.acts)
      assert.ok(DEMO_ACTS.has(code), `acte absent du catalogue : ${code} (${form.code})`);
    assert.ok(form.departments.length + form.acts.length > 0, form.code);
  }
  for (const code of ["OPH-EXAM", "DENT-EXAM", "DENT-EXTR-CR", "CARDIO-ECG-CR"])
    assert.ok(codes.has(code), `formulaire attendu : ${code}`);
  const dental = PARSED.find((f) => f.form.code === "DENT-EXAM")!.form;
  assert.ok(
    dental.sections.some((s) => s.fields.some((f) => f.type === "teeth")),
    "le schéma dentaire est un champ teeth",
  );
});

test("aucune limite médicale inventée : un maximum ne vient que d'une échelle dont il est la définition", () => {
  // Pourcentage 100, Glasgow 15, douleur 10, force musculaire 5 (et les échelles déjà relues, nommées ici).
  const scales = [5, 10, 15, 100];
  for (const { form } of PARSED)
    for (const field of form.sections.flatMap((s) => s.fields)) {
      const max = (field as { max?: number }).max;
      if (max !== undefined)
        assert.ok(scales.includes(max), `${form.code}.${field.code} : maximum ${max} non justifié`);
    }
});

test("chaque service de consultation du catalogue d'exemple a son formulaire d'examen", () => {
  const covered = new Set(PARSED.flatMap((f) => f.form.departments));
  for (const code of ["CHIR", "ANEST", "OPH", "DENT", "CARDIO", "ORTHO"])
    assert.ok(covered.has(code), code);
});

let db: TestDatabase;
let t: TestApp;
let call: Caller;

before(async () => {
  db = await createTestDatabase();
  t = await createTestApp(db.app);
  call = makeCaller(t);
  await importCatalogs(call);
  for (const [code, nameFr, nameAr] of catalog.departments) {
    const r = await call("admin", "POST", "/api/catalog/departments", { code, nameFr, nameAr });
    assert.equal(r.status, 201, r.raw);
  }
  const csv = [
    "code,libelle_fr,libelle_ar,tarif_fdj,service,categorie,responsable,date_maj",
    ...PARSED.flatMap((f) => f.form.acts).map(
      (code) => `${code},${code},${code},1000,CONS,autre,Responsable test,2026-11-01`,
    ),
  ].join("\n");
  const imported = await call("admin", "POST", "/api/catalog/acts/import", csv);
  assert.deepEqual(imported.body.rejected, [], imported.raw);
});

after(async () => {
  await t.close();
  await db.drop();
});

test("P9-04 : deux chargements de suite des formulaires laissent la version à 1", async () => {
  for (const { file, form } of PARSED) {
    const first = await call("admin", "PUT", "/api/clinical/forms", form);
    assert.equal(first.status, 200, `${file} : ${first.raw}`);
    assert.deepEqual([first.body.version, first.body.created], [1, true], file);
    assert.equal(first.body.validated, false, "un formulaire livré reste à valider par un médecin");
    const second = await call("admin", "PUT", "/api/clinical/forms", form);
    assert.equal(second.status, 200, `${file} : ${second.raw}`);
    assert.deepEqual([second.body.version, second.body.created], [1, false], file);
  }
  const listed = await call("admin", "GET", "/api/clinical/forms");
  assert.equal(listed.body.forms.length, PARSED.length, listed.raw);
});
