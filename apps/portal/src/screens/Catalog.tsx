import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, type Me } from "../api.ts";
import { label, t } from "../i18n.ts";
import { Btn, ErrorBox, Notice, ScrollTable, fdj } from "../ui.tsx";

type Tab = "departments" | "acts" | "tests" | "payers" | "diagnoses" | "drugs";

interface Department {
  code: string;
  nameFr: string;
  nameAr: string;
  active: boolean;
}
interface Act {
  code: string;
  labelFr: string;
  labelAr: string;
  tariff: number;
  departmentCode: string;
  category: string;
  active: boolean;
}
interface Payer {
  code: string;
  nameFr: string;
  nameAr: string;
  patientShare: number;
  active: boolean;
}
interface LabTest {
  code: string;
  loinc: string;
  actCode: string;
  labelFr: string;
  labelAr: string;
  specimenType: string;
  unit: string | null;
  valueKind: string;
}
interface Diagnosis {
  code: string;
  labelFr: string;
  labelAr: string;
}
interface Drug {
  code: string;
  dci: string;
  form: string;
  strength: string;
  labelAr: string | null;
}

const CATEGORIES = ["consultation", "laboratoire", "imagerie", "hospitalisation", "autre"] as const;
const today = (): string => new Date().toISOString().slice(0, 10);
const cell = (v: string | number): string =>
  /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
const toCsv = (header: string, rows: (string | number)[][]): string =>
  `${header}\n${rows.map((r) => r.map(cell).join(",")).join("\n")}\n`;

interface Report {
  imported?: number;
  created?: number;
  updated?: number;
  unchanged?: number;
  rejected: { line: number; code: string; errors: string[] }[];
}

/** Envoie un fichier CSV à l'import du catalogue. Une ligne rejetée est une erreur : rien n'est annoncé comme réussi. */
async function importCsv(path: string, csv: string): Promise<Report> {
  const report = await api<Report>(path, { method: "POST", csv });
  if (report.rejected.length > 0) {
    const first = report.rejected[0];
    throw new Error(`${first?.code ?? ""} : ${first?.errors.join(" ; ") ?? ""}`);
  }
  return report;
}

function Field({
  name,
  value,
  onChange,
  type = "text",
  placeholder,
}: {
  name: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  placeholder?: string;
}): ReactNode {
  return (
    <label>
      {t(name)}
      <input
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

function Failure({ error }: { error: unknown }): ReactNode {
  if (!error) return null;
  if (error instanceof Error && error.constructor === Error)
    return (
      <p role="alert" className="error">
        {error.message}
      </p>
    );
  return <ErrorBox error={error} />;
}

/** Import en masse : le même fichier CSV que celui des catalogues validés en phase 0. */
function BulkImport({
  path,
  header,
  onDone,
}: {
  path: string;
  header: string;
  onDone: () => void;
}): ReactNode {
  const [csv, setCsv] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const run = async (): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      const r = await importCsv(path, csv);
      const count = r.imported ?? (r.created ?? 0) + (r.updated ?? 0) + (r.unchanged ?? 0);
      setNotice(t("cat.imported", { count }));
      setCsv("");
      onDone();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <details className="card">
      <summary>{t("cat.bulk")}</summary>
      <div className="form">
        <label>
          {t("cat.bulk.hint", { header })}
          <textarea
            rows={5}
            value={csv}
            placeholder={header}
            onChange={(e) => setCsv(e.target.value)}
          />
        </label>
        <Failure error={error} />
        <Notice>{notice}</Notice>
        <Btn className="primary" why={!csv.trim() ? t("why.csv") : null} onClick={() => void run()}>
          {t("cat.bulk.go")}
        </Btn>
      </div>
    </details>
  );
}

function useDepartments(): [Department[], () => Promise<void>] {
  const [list, setList] = useState<Department[]>([]);
  const load = useCallback(async () => {
    const r = await api<Department[] | { departments: Department[] }>("/api/catalog/departments");
    setList(Array.isArray(r) ? r : r.departments);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  return [list, load];
}

/** Formulaire + liste d'une entité du catalogue : l'action produit un message de réussite ou lève une erreur. */
function useAction(reload: () => Promise<void> | void): {
  error: unknown;
  notice: string;
  run: (fn: () => Promise<string>) => Promise<void>;
} {
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const run = async (fn: () => Promise<string>): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      setNotice(await fn());
      await reload();
    } catch (e) {
      setError(e);
    }
  };
  return { error, notice, run };
}

function Departments(): ReactNode {
  const [list, load] = useDepartments();
  const [form, setForm] = useState({ code: "", nameFr: "", nameAr: "" });
  const { error, notice, run } = useAction(load);
  const missing = !form.code.trim() || !form.nameFr.trim() || !form.nameAr.trim();
  return (
    <div className="cols">
      <div className="card form">
        <h2>{t("cat.departments.new")}</h2>
        <Field
          name="cat.code"
          value={form.code}
          onChange={(code) => setForm({ ...form, code: code.toUpperCase() })}
          placeholder="CARDIO"
        />
        <Field
          name="cat.nameFr"
          value={form.nameFr}
          onChange={(nameFr) => setForm({ ...form, nameFr })}
        />
        <Field
          name="cat.nameAr"
          value={form.nameAr}
          onChange={(nameAr) => setForm({ ...form, nameAr })}
        />
        <Failure error={error} />
        <Notice>{notice}</Notice>
        <Btn
          className="primary"
          why={missing ? t("why.catalogFields") : null}
          onClick={() =>
            void run(async () => {
              await api("/api/catalog/departments", { method: "POST", body: form });
              setForm({ code: "", nameFr: "", nameAr: "" });
              return t("cat.departments.created");
            })
          }
        >
          {t("cat.departments.create")}
        </Btn>
        <small>{t("cat.departments.help")}</small>
      </div>
      <div className="card">
        <ScrollTable>
          <table className="table">
            <tbody>
              {list.map((d) => (
                <tr key={d.code} data-department={d.code}>
                  <td>
                    <strong>{d.code}</strong>
                  </td>
                  <td>{label(d.nameFr, d.nameAr)}</td>
                  <td>
                    <button
                      onClick={() =>
                        void run(async () => {
                          await api(`/api/catalog/departments/${d.code}`, {
                            method: "PUT",
                            body: { active: !d.active },
                          });
                          return t("cat.saved");
                        })
                      }
                    >
                      {d.active ? t("cat.deactivate") : t("cat.activate")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      </div>
    </div>
  );
}

const ACT_HEADER = "code,libelle_fr,libelle_ar,tarif_fdj,service,categorie,responsable,date_maj";

function Acts({ me }: { me: Me }): ReactNode {
  const [departments] = useDepartments();
  const [acts, setActs] = useState<Act[]>([]);
  const [q, setQ] = useState("");
  const [form, setForm] = useState({
    code: "",
    labelFr: "",
    labelAr: "",
    tariff: "",
    service: "CONS",
    category: "consultation",
  });
  const load = useCallback(async () => {
    const r = await api<Act[] | { acts: Act[] }>("/api/catalog/acts");
    setActs(Array.isArray(r) ? r : r.acts);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const { error, notice, run } = useAction(load);
  const missing =
    !form.code.trim() ||
    !form.labelFr.trim() ||
    !form.labelAr.trim() ||
    !/^\d+$/.test(form.tariff.trim());
  const shown = acts
    .filter((a) =>
      `${a.code} ${a.labelFr} ${a.labelAr} ${a.departmentCode}`
        .toLowerCase()
        .includes(q.trim().toLowerCase()),
    )
    .slice(0, 150);
  return (
    <div className="cols">
      <div className="card form">
        <h2>{t("cat.acts.new")}</h2>
        <Field
          name="cat.code"
          value={form.code}
          onChange={(code) => setForm({ ...form, code: code.toUpperCase() })}
          placeholder="CONS-CARDIO"
        />
        <Field
          name="cat.nameFr"
          value={form.labelFr}
          onChange={(labelFr) => setForm({ ...form, labelFr })}
        />
        <Field
          name="cat.nameAr"
          value={form.labelAr}
          onChange={(labelAr) => setForm({ ...form, labelAr })}
        />
        <Field
          name="cat.tariff"
          type="number"
          value={form.tariff}
          onChange={(tariff) => setForm({ ...form, tariff })}
        />
        <label>
          {t("cat.department")}
          <select
            value={form.service}
            onChange={(e) => setForm({ ...form, service: e.target.value })}
          >
            {departments
              .filter((d) => d.active)
              .map((d) => (
                <option key={d.code} value={d.code}>
                  {d.code} · {label(d.nameFr, d.nameAr)}
                </option>
              ))}
          </select>
        </label>
        <label>
          {t("cat.category")}
          <select
            value={form.category}
            onChange={(e) => setForm({ ...form, category: e.target.value })}
          >
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {t(`cat.category.${c}`)}
              </option>
            ))}
          </select>
        </label>
        <Failure error={error} />
        <Notice>{notice}</Notice>
        <Btn
          className="primary"
          why={missing ? t("why.catalogFields") : null}
          onClick={() =>
            void run(async () => {
              await importCsv(
                "/api/catalog/acts/import",
                toCsv(ACT_HEADER, [
                  [
                    form.code.trim(),
                    form.labelFr.trim(),
                    form.labelAr.trim(),
                    form.tariff.trim(),
                    form.service,
                    form.category,
                    me.name,
                    today(),
                  ],
                ]),
              );
              setForm({ ...form, code: "", labelFr: "", labelAr: "", tariff: "" });
              return t("cat.saved");
            })
          }
        >
          {t("cat.save")}
        </Btn>
        <small>{t("cat.acts.help")}</small>
        <BulkImport
          path="/api/catalog/acts/import"
          header={ACT_HEADER}
          onDone={() => void load()}
        />
      </div>
      <div className="card">
        <input
          aria-label={t("common.search")}
          placeholder={t("common.search")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <ScrollTable>
          <table className="table">
            <tbody>
              {shown.map((a) => (
                <tr key={a.code} data-act={a.code}>
                  <td>
                    <strong>{a.code}</strong>
                  </td>
                  <td>{label(a.labelFr, a.labelAr)}</td>
                  <td>{a.departmentCode}</td>
                  <td>{fdj(a.tariff)}</td>
                  <td>
                    <button
                      onClick={() =>
                        setForm({
                          code: a.code,
                          labelFr: a.labelFr,
                          labelAr: a.labelAr,
                          tariff: String(a.tariff),
                          service: a.departmentCode,
                          category:
                            a.category === "laboratory"
                              ? "laboratoire"
                              : a.category === "imaging"
                                ? "imagerie"
                                : a.category === "hospitalization"
                                  ? "hospitalisation"
                                  : a.category === "other"
                                    ? "autre"
                                    : a.category,
                        })
                      }
                    >
                      {t("cat.edit")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      </div>
    </div>
  );
}

const TEST_HEADER =
  "code,loinc,act_code,libelle_fr,libelle_ar,echantillon,unite,type_valeur,responsable,date_maj";

/** Une analyse nouvelle = un acte du laboratoire (le tarif, pour la caisse) + sa fiche d'analyse (pour le laboratoire). */
function Tests({ me }: { me: Me }): ReactNode {
  const [tests, setTests] = useState<LabTest[]>([]);
  const [q, setQ] = useState("");
  const blank = {
    code: "",
    labelFr: "",
    labelAr: "",
    tariff: "",
    loinc: "",
    specimen: "Sérum",
    unit: "",
    kind: "numeric",
    low: "",
    high: "",
    criticalLow: "",
    criticalHigh: "",
  };
  const [form, setForm] = useState(blank);
  const load = useCallback(async () => {
    setTests((await api<{ tests: LabTest[] }>("/api/lab/tests")).tests);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const { error, notice, run } = useAction(load);
  const num = (v: string): number | undefined => (v.trim() === "" ? undefined : Number(v));
  const missing =
    !form.code.trim() ||
    !form.labelFr.trim() ||
    !form.labelAr.trim() ||
    !/^\d+$/.test(form.tariff.trim()) ||
    !/^\d{1,7}-\d$/.test(form.loinc.trim());
  const shown = tests
    .filter((x) =>
      `${x.code} ${x.labelFr} ${x.labelAr}`.toLowerCase().includes(q.trim().toLowerCase()),
    )
    .slice(0, 150);
  return (
    <div className="cols">
      <div className="card form">
        <h2>{t("cat.tests.new")}</h2>
        <Field
          name="cat.code"
          value={form.code}
          onChange={(code) => setForm({ ...form, code: code.toUpperCase() })}
          placeholder="FERRITINE"
        />
        <Field
          name="cat.nameFr"
          value={form.labelFr}
          onChange={(labelFr) => setForm({ ...form, labelFr })}
        />
        <Field
          name="cat.nameAr"
          value={form.labelAr}
          onChange={(labelAr) => setForm({ ...form, labelAr })}
        />
        <Field
          name="cat.tariff"
          type="number"
          value={form.tariff}
          onChange={(tariff) => setForm({ ...form, tariff })}
        />
        <Field
          name="cat.loinc"
          value={form.loinc}
          onChange={(loinc) => setForm({ ...form, loinc })}
          placeholder="2276-4"
        />
        <Field
          name="cat.specimen"
          value={form.specimen}
          onChange={(specimen) => setForm({ ...form, specimen })}
        />
        <Field name="cat.unit" value={form.unit} onChange={(unit) => setForm({ ...form, unit })} />
        <label>
          {t("cat.valueKind")}
          <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
            <option value="numeric">{t("cat.valueKind.numeric")}</option>
            <option value="text">{t("cat.valueKind.text")}</option>
          </select>
        </label>
        {form.kind === "numeric" && (
          <>
            <Field
              name="cat.range.low"
              type="number"
              value={form.low}
              onChange={(low) => setForm({ ...form, low })}
            />
            <Field
              name="cat.range.high"
              type="number"
              value={form.high}
              onChange={(high) => setForm({ ...form, high })}
            />
            <Field
              name="cat.range.criticalLow"
              type="number"
              value={form.criticalLow}
              onChange={(criticalLow) => setForm({ ...form, criticalLow })}
            />
            <Field
              name="cat.range.criticalHigh"
              type="number"
              value={form.criticalHigh}
              onChange={(criticalHigh) => setForm({ ...form, criticalHigh })}
            />
          </>
        )}
        <Failure error={error} />
        <Notice>{notice}</Notice>
        <Btn
          className="primary"
          why={missing ? t("why.catalogFields") : null}
          onClick={() =>
            void run(async () => {
              const code = form.code.trim();
              const actCode = `LAB-${code}`;
              await importCsv(
                "/api/catalog/acts/import",
                toCsv(ACT_HEADER, [
                  [
                    actCode,
                    form.labelFr.trim(),
                    form.labelAr.trim(),
                    form.tariff.trim(),
                    "LAB",
                    "laboratoire",
                    me.name,
                    today(),
                  ],
                ]),
              );
              await importCsv(
                "/api/lab/tests/import",
                toCsv(TEST_HEADER, [
                  [
                    code,
                    form.loinc.trim(),
                    actCode,
                    form.labelFr.trim(),
                    form.labelAr.trim(),
                    form.specimen.trim(),
                    form.unit.trim(),
                    form.kind,
                    me.name,
                    today(),
                  ],
                ]),
              );
              if (form.kind === "numeric" && (form.low || form.high)) {
                await api(`/api/lab/tests/${code}/ranges`, {
                  method: "PUT",
                  body: {
                    ranges: [
                      {
                        sex: "any",
                        ageMinDays: 0,
                        ageMaxDays: 54750,
                        low: num(form.low),
                        high: num(form.high),
                        criticalLow: num(form.criticalLow),
                        criticalHigh: num(form.criticalHigh),
                      },
                    ],
                    validatedBy: me.name,
                    validatedOn: today(),
                  },
                });
              }
              setForm(blank);
              return t("cat.tests.created");
            })
          }
        >
          {t("cat.save")}
        </Btn>
        <small>{t("cat.tests.help")}</small>
        <BulkImport path="/api/lab/tests/import" header={TEST_HEADER} onDone={() => void load()} />
      </div>
      <div className="card">
        <input
          aria-label={t("common.search")}
          placeholder={t("common.search")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <ScrollTable>
          <table className="table">
            <tbody>
              {shown.map((x) => (
                <tr key={x.code} data-test={x.code}>
                  <td>
                    <strong>{x.code}</strong>
                  </td>
                  <td>{label(x.labelFr, x.labelAr)}</td>
                  <td>{x.specimenType}</td>
                  <td>{x.unit}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      </div>
    </div>
  );
}

const PAYER_HEADER = "code,libelle_fr,libelle_ar,part_patient,responsable,date_maj";

function Payers({ me }: { me: Me }): ReactNode {
  const [payers, setPayers] = useState<Payer[]>([]);
  const [form, setForm] = useState({ code: "", nameFr: "", nameAr: "", share: "100" });
  const load = useCallback(async () => {
    const r = await api<Payer[] | { payers: Payer[] }>("/api/catalog/payers");
    setPayers(Array.isArray(r) ? r : r.payers);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const { error, notice, run } = useAction(load);
  const share = Number(form.share);
  const missing =
    !form.code.trim() ||
    !form.nameFr.trim() ||
    !form.nameAr.trim() ||
    !Number.isFinite(share) ||
    share < 0 ||
    share > 100;
  return (
    <div className="cols">
      <div className="card form">
        <h2>{t("cat.payers.new")}</h2>
        <Field
          name="cat.code"
          value={form.code}
          onChange={(code) => setForm({ ...form, code: code.toUpperCase() })}
          placeholder="CNSS"
        />
        <Field
          name="cat.nameFr"
          value={form.nameFr}
          onChange={(nameFr) => setForm({ ...form, nameFr })}
        />
        <Field
          name="cat.nameAr"
          value={form.nameAr}
          onChange={(nameAr) => setForm({ ...form, nameAr })}
        />
        <Field
          name="cat.share"
          type="number"
          value={form.share}
          onChange={(v) => setForm({ ...form, share: v })}
        />
        <Failure error={error} />
        <Notice>{notice}</Notice>
        <Btn
          className="primary"
          why={missing ? t("why.catalogFields") : null}
          onClick={() =>
            void run(async () => {
              await importCsv(
                "/api/catalog/payers/import",
                toCsv(PAYER_HEADER, [
                  [
                    form.code.trim(),
                    form.nameFr.trim(),
                    form.nameAr.trim(),
                    share / 100,
                    me.name,
                    today(),
                  ],
                ]),
              );
              setForm({ code: "", nameFr: "", nameAr: "", share: "100" });
              return t("cat.saved");
            })
          }
        >
          {t("cat.save")}
        </Btn>
        <BulkImport
          path="/api/catalog/payers/import"
          header={PAYER_HEADER}
          onDone={() => void load()}
        />
      </div>
      <div className="card">
        <ScrollTable>
          <table className="table">
            <tbody>
              {payers.map((p) => (
                <tr key={p.code} data-payer={p.code}>
                  <td>
                    <strong>{p.code}</strong>
                  </td>
                  <td>{label(p.nameFr, p.nameAr)}</td>
                  <td>{t("cat.share.value", { n: Math.round(p.patientShare * 100) })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      </div>
    </div>
  );
}

const DIAG_HEADER = "code,libelle_fr,libelle_ar";

function Diagnoses(): ReactNode {
  const [form, setForm] = useState({ code: "", nameFr: "", nameAr: "" });
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Diagnosis[]>([]);
  const search = useCallback(async () => {
    if (!q.trim()) {
      setFound([]);
      return;
    }
    setFound(
      (
        await api<{ diagnoses: Diagnosis[] }>(
          `/api/catalog/diagnoses?q=${encodeURIComponent(q.trim())}&limit=50`,
        )
      ).diagnoses,
    );
  }, [q]);
  useEffect(() => {
    void search();
  }, [search]);
  const { error, notice, run } = useAction(search);
  const missing = !form.code.trim() || !form.nameFr.trim() || !form.nameAr.trim();
  return (
    <div className="cols">
      <div className="card form">
        <h2>{t("cat.diagnoses.new")}</h2>
        <Field
          name="cat.code"
          value={form.code}
          onChange={(code) => setForm({ ...form, code: code.toUpperCase() })}
          placeholder="B50.9"
        />
        <Field
          name="cat.nameFr"
          value={form.nameFr}
          onChange={(nameFr) => setForm({ ...form, nameFr })}
        />
        <Field
          name="cat.nameAr"
          value={form.nameAr}
          onChange={(nameAr) => setForm({ ...form, nameAr })}
        />
        <Failure error={error} />
        <Notice>{notice}</Notice>
        <Btn
          className="primary"
          why={missing ? t("why.catalogFields") : null}
          onClick={() =>
            void run(async () => {
              await importCsv(
                "/api/catalog/diagnoses/import",
                toCsv(DIAG_HEADER, [[form.code.trim(), form.nameFr.trim(), form.nameAr.trim()]]),
              );
              setForm({ code: "", nameFr: "", nameAr: "" });
              return t("cat.saved");
            })
          }
        >
          {t("cat.save")}
        </Btn>
        <BulkImport
          path="/api/catalog/diagnoses/import"
          header={DIAG_HEADER}
          onDone={() => void search()}
        />
      </div>
      <div className="card">
        <input
          aria-label={t("common.search")}
          placeholder={t("common.search")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <ScrollTable>
          <table className="table">
            <tbody>
              {found.map((d) => (
                <tr key={d.code} data-diagnosis={d.code}>
                  <td>
                    <strong>{d.code}</strong>
                  </td>
                  <td>{label(d.labelFr, d.labelAr)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      </div>
    </div>
  );
}

const DRUG_HEADER =
  "code,dci,forme,dosage,libelle_ar,classe_allergie,classe_interaction,responsable,date_maj";

function Drugs({ me }: { me: Me }): ReactNode {
  const blank = {
    code: "",
    dci: "",
    form: "Comprimé",
    strength: "",
    nameAr: "",
    allergy: "",
    interaction: "",
  };
  const [form, setForm] = useState(blank);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Drug[]>([]);
  const search = useCallback(async () => {
    if (!q.trim()) {
      setFound([]);
      return;
    }
    setFound(
      (
        await api<{ drugs: Drug[] }>(
          `/api/catalog/drugs?q=${encodeURIComponent(q.trim())}&limit=50`,
        )
      ).drugs,
    );
  }, [q]);
  useEffect(() => {
    void search();
  }, [search]);
  const { error, notice, run } = useAction(search);
  const missing =
    !form.code.trim() || !form.dci.trim() || !form.form.trim() || !form.strength.trim();
  return (
    <div className="cols">
      <div className="card form">
        <h2>{t("cat.drugs.new")}</h2>
        <Field
          name="cat.code"
          value={form.code}
          onChange={(code) => setForm({ ...form, code: code.toUpperCase() })}
          placeholder="PAR-1G"
        />
        <Field name="cat.dci" value={form.dci} onChange={(dci) => setForm({ ...form, dci })} />
        <Field name="cat.form" value={form.form} onChange={(f) => setForm({ ...form, form: f })} />
        <Field
          name="cat.strength"
          value={form.strength}
          onChange={(strength) => setForm({ ...form, strength })}
          placeholder="500 mg"
        />
        <Field
          name="cat.nameAr"
          value={form.nameAr}
          onChange={(nameAr) => setForm({ ...form, nameAr })}
        />
        <Field
          name="cat.allergyClass"
          value={form.allergy}
          onChange={(allergy) => setForm({ ...form, allergy })}
          placeholder="penicillin"
        />
        <Field
          name="cat.interactionClass"
          value={form.interaction}
          onChange={(interaction) => setForm({ ...form, interaction })}
          placeholder="nsaid"
        />
        <Failure error={error} />
        <Notice>{notice}</Notice>
        <Btn
          className="primary"
          why={missing ? t("why.catalogFields") : null}
          onClick={() =>
            void run(async () => {
              await importCsv(
                "/api/catalog/drugs/import",
                toCsv(DRUG_HEADER, [
                  [
                    form.code.trim(),
                    form.dci.trim(),
                    form.form.trim(),
                    form.strength.trim(),
                    form.nameAr.trim(),
                    form.allergy.trim(),
                    form.interaction.trim(),
                    me.name,
                    today(),
                  ],
                ]),
              );
              setForm(blank);
              return t("cat.saved");
            })
          }
        >
          {t("cat.save")}
        </Btn>
        <small>{t("cat.drugs.help")}</small>
        <BulkImport
          path="/api/catalog/drugs/import"
          header={DRUG_HEADER}
          onDone={() => void search()}
        />
      </div>
      <div className="card">
        <input
          aria-label={t("common.search")}
          placeholder={t("common.search")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <ScrollTable>
          <table className="table">
            <tbody>
              {found.map((d) => (
                <tr key={d.code} data-drug={d.code}>
                  <td>
                    <strong>{d.code}</strong>
                  </td>
                  <td>
                    {d.dci} {d.strength} ({d.form})
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      </div>
    </div>
  );
}

/** Catalogues du CHU : l'administrateur ajoute ce qui n'existe pas (service, acte, analyse, payeur, diagnostic, médicament). */
export function Catalog({ me }: { me: Me }): ReactNode {
  const [tab, setTab] = useState<Tab>("departments");
  const tabs: Tab[] = [
    "departments",
    "acts",
    ...(me.permissions.includes("lab:configure") ? (["tests"] as Tab[]) : []),
    "payers",
    "diagnoses",
    "drugs",
  ];
  return (
    <section>
      <h1>{t("cat.title")}</h1>
      <p>{t("cat.intro")}</p>
      <nav aria-label="catalogues" className="subtabs">
        {tabs.map((x) => (
          <button
            key={x}
            className={tab === x ? "tab active" : "tab"}
            onClick={() => setTab(x)}
            data-tab={x}
          >
            {t(`cat.tab.${x}`)}
          </button>
        ))}
      </nav>
      {tab === "departments" && <Departments />}
      {tab === "acts" && <Acts me={me} />}
      {tab === "tests" && <Tests me={me} />}
      {tab === "payers" && <Payers me={me} />}
      {tab === "diagnoses" && <Diagnoses />}
      {tab === "drugs" && <Drugs me={me} />}
    </section>
  );
}
