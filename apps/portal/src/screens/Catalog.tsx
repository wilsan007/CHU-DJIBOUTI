import { useCallback, useRef, useState, type ReactNode } from "react";
import { api, ApiError, type Me } from "../api.ts";
import { showDay } from "../inpatient.tsx";
import { label, t } from "../i18n.ts";
import {
  Btn,
  Empty,
  ErrorBox,
  ErrorLine,
  Notice,
  PageHead,
  ScrollTable,
  SearchBox,
  Skeleton,
  Tabs,
  confirmAction,
  fdj,
  useLive,
} from "../ui.tsx";
import { BedSettings } from "./BedSettings.tsx";
import {
  DosageSettings,
  InteractionSettings,
  TemplateSettings,
  VitalLimitSettings,
} from "./CatalogSettings.tsx";
import { ChildSettings } from "./ChildSettings.tsx";
import { EmergencySettings } from "./EmergencySettings.tsx";
import { IcuSettings } from "./IcuSettings.tsx";
import { BloodSettings } from "./BloodSettings.tsx";
import { MealSettings } from "./MealSettings.tsx";
import { TheatreSettings } from "./TheatreSettings.tsx";

type Tab =
  | "departments"
  | "acts"
  | "tests"
  | "payers"
  | "diagnoses"
  | "drugs"
  | "forms"
  | "beds"
  | "templates"
  | "interactions"
  | "dosages"
  | "limits"
  | "child"
  | "emergency"
  | "icu"
  | "theatre"
  | "blood"
  | "meals";

interface Department {
  code: string;
  nameFr: string;
  nameAr: string;
  active: boolean;
  onlineBooking: boolean;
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
    return <ErrorLine message={error.message} />;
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
    <details className="bulk">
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

const loadDepartments = async (): Promise<Department[]> => {
  const r = await api<Department[] | { departments: Department[] }>("/api/catalog/departments");
  return Array.isArray(r) ? r : r.departments;
};

/** Lignes du catalogue : en-têtes, attente, liste vide. */
function Rows<T>({
  live,
  rows,
  heads,
  empty = t("cat.empty"),
  children,
}: {
  live: { data: unknown; error: unknown };
  rows: T[];
  heads: string[];
  empty?: string;
  children: ReactNode;
}): ReactNode {
  if (!live.data) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={6} />;
  return (
    <>
      <ErrorBox error={live.error} />
      {rows.length === 0 ? (
        <Empty icon="catalog">{empty}</Empty>
      ) : (
        <ScrollTable>
          <table className="table">
            <thead>
              <tr>
                {heads.map((h) => (
                  <th key={h}>{t(h)}</th>
                ))}
              </tr>
            </thead>
            <tbody>{children}</tbody>
          </table>
        </ScrollTable>
      )}
    </>
  );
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
  const live = useLive(loadDepartments);
  const list = live.data ?? [];
  const load = live.reload;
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
        <p className="muted">{t("cat.departments.help")}</p>
      </div>
      <div className="card">
        <Rows
          live={live}
          rows={list}
          heads={["cat.code", "cat.name", "cat.departments.online", "cat.state"]}
        >
          {list.map((d) => (
            <tr key={d.code} data-department={d.code}>
              <td>
                <strong className="code">{d.code}</strong>
              </td>
              <td>
                {label(d.nameFr, d.nameAr)}{" "}
                {!d.active && <span className="flag abnormal">{t("cat.inactive")}</span>}
              </td>
              <td>
                <label className="tick">
                  <input
                    type="checkbox"
                    aria-label={`${t("cat.departments.online")} : ${label(d.nameFr, d.nameAr)}`}
                    checked={d.onlineBooking}
                    data-online-booking
                    onChange={(e) =>
                      void run(async () => {
                        await api(`/api/catalog/departments/${d.code}`, {
                          method: "PUT",
                          body: { onlineBooking: e.target.checked },
                        });
                        return t("cat.saved");
                      })
                    }
                  />
                </label>
              </td>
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
        </Rows>
      </div>
    </div>
  );
}

const ACT_HEADER = "code,libelle_fr,libelle_ar,tarif_fdj,service,categorie,responsable,date_maj";

function Acts({ me }: { me: Me }): ReactNode {
  const departments = useLive(loadDepartments).data ?? [];
  const [q, setQ] = useState("");
  const [form, setForm] = useState({
    code: "",
    labelFr: "",
    labelAr: "",
    tariff: "",
    service: "CONS",
    category: "consultation",
  });
  const live = useLive(
    useCallback(async () => {
      const r = await api<Act[] | { acts: Act[] }>("/api/catalog/acts");
      return Array.isArray(r) ? r : r.acts;
    }, []),
  );
  const acts = live.data ?? [];
  const load = live.reload;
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
        <p className="muted">{t("cat.acts.help")}</p>
        <BulkImport
          path="/api/catalog/acts/import"
          header={ACT_HEADER}
          onDone={() => void load()}
        />
      </div>
      <div className="card">
        <SearchBox
          aria-label={t("common.search")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <Rows
          live={live}
          rows={shown}
          heads={["cat.code", "cat.name", "cat.department", "cat.tariff", "cat.action"]}
          empty={q.trim() ? t("common.noMatch", { q: q.trim() }) : t("cat.empty")}
        >
          {shown.map((a) => (
            <tr key={a.code} data-act={a.code}>
              <td>
                <strong className="code">{a.code}</strong>
              </td>
              <td>{label(a.labelFr, a.labelAr)}</td>
              <td>{a.departmentCode}</td>
              <td className="nowrap">{fdj(a.tariff)}</td>
              <td>
                <button
                  className="ghost"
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
        </Rows>
      </div>
    </div>
  );
}

const TEST_HEADER =
  "code,loinc,act_code,libelle_fr,libelle_ar,echantillon,unite,type_valeur,responsable,date_maj";

/** Une analyse nouvelle = un acte du laboratoire (le tarif, pour la caisse) + sa fiche d'analyse (pour le laboratoire). */
function Tests({ me }: { me: Me }): ReactNode {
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
  // Création interrompue après l'analyse, avant ses plages : la reprise depuis ce formulaire reste possible.
  const started = useRef("");
  const live = useLive(
    useCallback(async () => (await api<{ tests: LabTest[] }>("/api/lab/tests")).tests, []),
  );
  const tests = live.data ?? [];
  const load = live.reload;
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
              // L'import met à jour une analyse existante et remplace ses plages : relire la liste juste avant d'écrire.
              const known = (await api<{ tests: LabTest[] }>("/api/lab/tests")).tests;
              if (known.some((x) => x.code === code) && started.current !== code)
                throw new ApiError(409, "test_exists", t("cat.tests.exists", { code }), null);
              started.current = code;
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
              if (
                form.kind === "numeric" &&
                [form.low, form.high, form.criticalLow, form.criticalHigh].some((v) => v.trim())
              ) {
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
              started.current = "";
              setForm(blank);
              return t("cat.tests.created");
            })
          }
        >
          {t("cat.save")}
        </Btn>
        <p className="muted">{t("cat.tests.help")}</p>
        <BulkImport path="/api/lab/tests/import" header={TEST_HEADER} onDone={() => void load()} />
      </div>
      <div className="card">
        <SearchBox
          aria-label={t("common.search")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <Rows
          live={live}
          rows={shown}
          heads={["cat.code", "cat.name", "cat.specimen", "cat.unit"]}
          empty={q.trim() ? t("common.noMatch", { q: q.trim() }) : t("cat.empty")}
        >
          {shown.map((x) => (
            <tr key={x.code} data-test={x.code}>
              <td>
                <strong className="code">{x.code}</strong>
              </td>
              <td>{label(x.labelFr, x.labelAr)}</td>
              <td>{x.specimenType}</td>
              <td>{x.unit}</td>
            </tr>
          ))}
        </Rows>
      </div>
    </div>
  );
}

const PAYER_HEADER = "code,libelle_fr,libelle_ar,part_patient,responsable,date_maj";

function Payers({ me }: { me: Me }): ReactNode {
  const [form, setForm] = useState({ code: "", nameFr: "", nameAr: "", share: "100" });
  const live = useLive(
    useCallback(async () => {
      const r = await api<Payer[] | { payers: Payer[] }>("/api/catalog/payers");
      return Array.isArray(r) ? r : r.payers;
    }, []),
  );
  const payers = live.data ?? [];
  const load = live.reload;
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
        <Rows live={live} rows={payers} heads={["cat.code", "cat.name", "cat.share"]}>
          {payers.map((p) => (
            <tr key={p.code} data-payer={p.code}>
              <td>
                <strong className="code">{p.code}</strong>
              </td>
              <td>{label(p.nameFr, p.nameAr)}</td>
              <td>{t("cat.share.value", { n: Math.round(p.patientShare * 100) })}</td>
            </tr>
          ))}
        </Rows>
      </div>
    </div>
  );
}

const DIAG_HEADER = "code,libelle_fr,libelle_ar";

function Diagnoses(): ReactNode {
  const [form, setForm] = useState({ code: "", nameFr: "", nameAr: "" });
  const [q, setQ] = useState("");
  const live = useLive(
    useCallback(
      async () =>
        q.trim()
          ? (
              await api<{ diagnoses: Diagnosis[] }>(
                `/api/catalog/diagnoses?q=${encodeURIComponent(q.trim())}&limit=50`,
              )
            ).diagnoses
          : [],
      [q],
    ),
  );
  const found = live.data ?? [];
  const search = live.reload;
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
        <SearchBox
          aria-label={t("common.search")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <Rows
          live={live}
          rows={found}
          heads={["cat.code", "cat.name"]}
          empty={q.trim() ? t("common.noMatch", { q: q.trim() }) : t("cat.typeToSearch")}
        >
          {found.map((d) => (
            <tr key={d.code} data-diagnosis={d.code}>
              <td>
                <strong className="code">{d.code}</strong>
              </td>
              <td>{label(d.labelFr, d.labelAr)}</td>
            </tr>
          ))}
        </Rows>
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
  const live = useLive(
    useCallback(
      async () =>
        q.trim()
          ? (
              await api<{ drugs: Drug[] }>(
                `/api/catalog/drugs?q=${encodeURIComponent(q.trim())}&limit=50`,
              )
            ).drugs
          : [],
      [q],
    ),
  );
  const found = live.data ?? [];
  const search = live.reload;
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
        <p className="muted">{t("cat.drugs.help")}</p>
        <BulkImport
          path="/api/catalog/drugs/import"
          header={DRUG_HEADER}
          onDone={() => void search()}
        />
      </div>
      <div className="card">
        <SearchBox
          aria-label={t("common.search")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <Rows
          live={live}
          rows={found}
          heads={["cat.code", "cat.dci"]}
          empty={q.trim() ? t("common.noMatch", { q: q.trim() }) : t("cat.typeToSearch")}
        >
          {found.map((d) => (
            <tr key={d.code} data-drug={d.code}>
              <td>
                <strong className="code">{d.code}</strong>
              </td>
              <td>
                {d.dci} {d.strength} ({d.form})
              </td>
            </tr>
          ))}
        </Rows>
      </div>
    </div>
  );
}

interface SpecialtyForm {
  version: number;
  active: boolean;
  validated: boolean;
  validatedBy: string | null;
  validatedOn: string | null;
  definition: {
    code: string;
    fr: string;
    ar: string;
    departments: string[];
    acts: string[];
  };
}

/** Formulaires d'examen spécialisé (P9-04) : liste, version, validation par un médecin référent, retrait. */
function Forms(): ReactNode {
  const live = useLive(
    useCallback(
      async () => (await api<{ forms: SpecialtyForm[] }>("/api/clinical/forms")).forms,
      [],
    ),
  );
  const list = live.data ?? [];
  const load = live.reload;
  const { error, notice, run } = useAction(load);
  const [drafts, setDrafts] = useState<Record<string, { by: string; on: string }>>({});
  const draftOf = (f: SpecialtyForm): { by: string; on: string } =>
    drafts[f.definition.code] ?? { by: "", on: today() };
  const patch = (f: SpecialtyForm, body: object, message: string): Promise<void> =>
    run(async () => {
      await api(`/api/clinical/forms/${f.definition.code}`, {
        method: "PATCH",
        body: { version: f.version, ...body },
      });
      return message;
    });
  return (
    <div className="stack">
      <Failure error={error} />
      <Notice>{notice}</Notice>
      <p className="muted">{t("cat.forms.help")}</p>
      <Rows
        live={live}
        rows={list}
        heads={[
          "cat.code",
          "cat.name",
          "cat.forms.target",
          "cat.forms.version",
          "cat.state",
          "cat.action",
        ]}
      >
        {list.map((f) => {
          const d = draftOf(f);
          const valid =
            d.by.trim().length >= 3 && /^\d{4}-\d{2}-\d{2}$/.test(d.on) && d.on <= today();
          const set = (name: string, value: string): void =>
            setDrafts((old) => ({ ...old, [f.definition.code]: { ...d, [name]: value } }));
          return (
            <tr key={f.definition.code} data-form={f.definition.code}>
              <td>
                <strong className="code">{f.definition.code}</strong>
              </td>
              <td>{label(f.definition.fr, f.definition.ar)}</td>
              <td>{[...f.definition.departments, ...f.definition.acts].join(", ")}</td>
              <td>{f.version}</td>
              <td>
                {!f.active
                  ? t("cat.forms.state.inactive")
                  : f.validated
                    ? t("cat.forms.state.validated", {
                        name: f.validatedBy ?? "—",
                        date: f.validatedOn ? showDay(f.validatedOn) : "—",
                      })
                    : t("cat.forms.state.pending")}
              </td>
              <td>
                {!f.active ? (
                  <button
                    onClick={() => void patch(f, { active: true }, t("cat.forms.reactivated"))}
                  >
                    {t("cat.forms.reactivate")}
                  </button>
                ) : (
                  <div className="inline">
                    {!f.validated && (
                      <>
                        <input
                          aria-label={t("cat.forms.by")}
                          placeholder={t("cat.forms.by")}
                          value={d.by}
                          onChange={(e) => set("by", e.target.value)}
                        />
                        <input
                          aria-label={t("cat.forms.on")}
                          type="date"
                          max={today()}
                          value={d.on}
                          onChange={(e) => set("on", e.target.value)}
                        />
                        <Btn
                          why={valid ? null : t("cat.forms.need")}
                          onClick={() =>
                            void confirmAction(
                              t("cat.forms.confirm", {
                                form: label(f.definition.fr, f.definition.ar),
                                name: d.by.trim(),
                              }),
                              t("cat.forms.validate"),
                            ).then((ok) =>
                              ok
                                ? patch(
                                    f,
                                    { validation: { by: d.by.trim(), on: d.on } },
                                    t("cat.forms.validated"),
                                  )
                                : undefined,
                            )
                          }
                        >
                          {t("cat.forms.validate")}
                        </Btn>
                      </>
                    )}
                    <button
                      className="ghost"
                      onClick={() =>
                        void confirmAction(t("cat.forms.retract"), t("cat.forms.retract")).then(
                          (ok) =>
                            ok ? patch(f, { active: false }, t("cat.forms.retracted")) : undefined,
                        )
                      }
                    >
                      {t("cat.forms.retract")}
                    </button>
                  </div>
                )}
              </td>
            </tr>
          );
        })}
      </Rows>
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
    "dosages",
    "interactions",
    "limits",
    "templates",
    "forms",
    ...(me.permissions.includes("admin:manage") ? (["beds"] as Tab[]) : []),
    "child",
    "emergency",
    "icu",
    ...(me.permissions.includes("theatre:configure") ? (["theatre"] as Tab[]) : []),
    ...(me.permissions.includes("blood:configure") ? (["blood"] as Tab[]) : []),
    "meals",
  ];
  return (
    <section>
      <PageHead title={t("cat.title")} sub={t("cat.intro")} />
      <Tabs
        name={t("cat.title")}
        tabs={tabs}
        current={tab}
        onPick={setTab}
        label={(x) => t(`cat.tab.${x}`)}
      />
      {tab === "departments" && <Departments />}
      {tab === "acts" && <Acts me={me} />}
      {tab === "tests" && <Tests me={me} />}
      {tab === "payers" && <Payers me={me} />}
      {tab === "diagnoses" && <Diagnoses />}
      {tab === "drugs" && <Drugs me={me} />}
      {tab === "dosages" && <DosageSettings />}
      {tab === "interactions" && <InteractionSettings />}
      {tab === "limits" && <VitalLimitSettings />}
      {tab === "templates" && <TemplateSettings />}
      {tab === "beds" && <BedSettings />}
      {tab === "forms" && <Forms />}
      {tab === "emergency" && <EmergencySettings />}
      {tab === "icu" && <IcuSettings />}
      {tab === "child" && (
        <ChildSettings
          importer={(onDone) => (
            <BulkImport
              path="/api/child-health/curves/import"
              header="indicateur,sexe,age_jours,bas,mediane,haut,source,valide_par,date_validation"
              onDone={onDone}
            />
          )}
        />
      )}
      {tab === "theatre" && <TheatreSettings />}
      {tab === "blood" && <BloodSettings />}
      {tab === "meals" && <MealSettings />}
    </section>
  );
}
