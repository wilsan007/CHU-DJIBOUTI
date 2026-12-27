import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api, saveCsv } from "../api.ts";
import {
  RecordForm,
  inputs,
  showDate,
  showTime,
  todayLocal,
  type FieldSpec,
  type Values,
} from "../care.tsx";
import { t } from "../i18n.ts";
import {
  Btn,
  Empty,
  ErrorBox,
  Notice,
  ScrollTable,
  SearchBox,
  Skeleton,
  Split,
  fdj,
  useLive,
  useLiveFor,
} from "../ui.tsx";
import { everyText, type Intervention, type Plan } from "./Biomedical.tsx";
import { STATUS_FLAG, departmentName, type Department } from "./EquipmentFaults.tsx";
import { download, readText } from "./PatientImport.tsx";

/** Inventaire : retrouver, ajouter, corriger, réformer un appareil ; ses maintenances et son histoire. */

type Status = "in_service" | "out_of_service" | "retired";
interface Asset {
  id: string;
  number: string;
  name: string;
  departmentCode: string;
  location: string | null;
  brand: string | null;
  model: string | null;
  serialNumber: string | null;
  supplier: string | null;
  commissionedOn: string | null;
  warrantyUntil: string | null;
  note: string | null;
  status: Status;
}
type Listed = Asset & { openInterventions: number; nextDueOn: string | null };
type Card = Asset & {
  states: { status: Status; reason: string | null; by: string; at: string }[];
  plans: Plan[];
  interventions: Intervention[];
};
const FLAG: Record<Status, string> = {
  in_service: "flag ok",
  out_of_service: "flag critical",
  retired: "flag",
};
const STATUSES = ["in_service", "out_of_service", "retired"] as const;

const assetFields = (departments: readonly Department[]): FieldSpec[] => [
  { key: "name", type: "line", label: "biomed.name", required: true },
  {
    key: "departmentCode",
    type: "choice",
    label: "biomed.department",
    options: departments.map((d) => d.code),
    optionLabel: (code) => departmentName(departments, code),
    required: true,
  },
  { key: "location", type: "line", label: "biomed.location" },
  { key: "brand", type: "line", label: "biomed.brand" },
  { key: "model", type: "line", label: "biomed.model" },
  { key: "serialNumber", type: "line", label: "biomed.serial" },
  { key: "supplier", type: "line", label: "biomed.supplier" },
  { key: "commissionedOn", type: "date", label: "biomed.commissioned" },
  { key: "warrantyUntil", type: "date", label: "biomed.warranty" },
  { key: "note", type: "text", label: "biomed.remark" },
];
const PLAN_FIELDS: FieldSpec[] = [
  { key: "label", type: "line", label: "biomed.plan.label", required: true },
  { key: "every", type: "number", label: "biomed.plan.every", required: true },
  {
    key: "unit",
    type: "choice",
    label: "biomed.plan.unit",
    options: ["day", "month"],
    optionPrefix: "biomed.unit.",
    required: true,
  },
  { key: "nextDueOn", type: "date", label: "biomed.plan.next", required: true },
];

export function BiomedicalAssets({ departments }: { departments: Department[] }): ReactNode {
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [department, setDepartment] = useState("");
  const [status, setStatus] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(q.trim()), 250);
    return () => clearTimeout(timer);
  }, [q]);
  const query = new URLSearchParams({
    ...(search ? { q: search } : {}),
    ...(department ? { department } : {}),
    ...(status ? { status } : {}),
  }).toString();
  const live = useLiveFor(
    useCallback(
      () => api<{ total: number; assets: Listed[] }>(`/api/biomedical/assets?${query}`),
      [query],
    ),
    30_000,
  );
  const exportCsv = async (): Promise<void> => {
    setError(null);
    try {
      await saveCsv(`/api/biomedical/assets?${query}&format=csv`, `inventaire-${todayLocal()}.csv`);
    } catch (e) {
      setError(e);
    }
  };
  const total = live.data?.total ?? 0;
  const shown = live.data?.assets.length ?? 0;
  return (
    <Split
      picked={picked}
      list={
        <div className="stack">
          <SearchBox
            aria-label={t("biomed.search")}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            data-asset-search
          />
          <div className="fields">
            <label>
              {t("biomed.department")}
              <select value={department} onChange={(e) => setDepartment(e.target.value)}>
                <option value="">{t("biomed.allDepartments")}</option>
                {departments.map((d) => (
                  <option key={d.code} value={d.code}>
                    {departmentName(departments, d.code)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("biomed.state")}
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                data-asset-status-filter
              >
                <option value="">{t("biomed.notRetired")}</option>
                {STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {t(`biomed.state.${s}`)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="actions">
            <button className="primary" onClick={() => setPicked("new")} data-asset-new>
              {t("biomed.new")}
            </button>
            <button onClick={() => setPicked("import")} data-asset-import>
              {t("biomed.import")}
            </button>
            <Btn
              why={total === 0 ? t("why.nothingToExport") : null}
              onClick={() => void exportCsv()}
              data-asset-export
            >
              {t("biomed.export")}
            </Btn>
          </div>
          <ErrorBox error={error ?? live.error} />
          {!live.data && !live.error && <Skeleton rows={5} />}
          {live.data && total === 0 && (
            <Empty icon="biomedical">
              {t(query ? "biomed.assets.noMatch" : "biomed.assets.none")}
            </Empty>
          )}
          {total > 0 && (
            <>
              <p className="muted" data-asset-total>
                {shown < total
                  ? t("biomed.assets.shown", { n: shown, total })
                  : t("biomed.assets.total", { n: total })}
              </p>
              <ul className="list">
                {live.data?.assets.map((a) => (
                  <li key={a.id} data-asset={a.number}>
                    <button
                      className={picked === a.id ? "row active" : "row"}
                      aria-current={picked === a.id ? "true" : undefined}
                      onClick={() => setPicked(a.id)}
                      data-open-asset
                    >
                      <span className="item">
                        <strong className="grow">{a.name}</strong>
                        <span className={FLAG[a.status]} data-asset-status={a.status}>
                          {t(`biomed.state.${a.status}`)}
                        </span>
                      </span>
                      <span className="muted">
                        {[
                          a.number,
                          departmentName(departments, a.departmentCode),
                          a.location,
                          a.brand,
                          a.model,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                      {(a.openInterventions > 0 || a.nextDueOn) && (
                        <span className="muted">
                          {[
                            a.openInterventions > 0
                              ? t("biomed.openCount", { n: a.openInterventions })
                              : null,
                            a.nextDueOn
                              ? t("biomed.nextDue", { date: showDate(a.nextDueOn) })
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      }
    >
      {picked === null && <Empty icon="biomedical">{t("biomed.assets.pick")}</Empty>}
      {picked === "new" && (
        <div className="stack">
          <h2>{t("biomed.new")}</h2>
          <RecordForm
            draftKey="asset:new"
            fields={assetFields(departments)}
            initial={() => (department ? { departmentCode: department } : {})}
            submit={t("biomed.create")}
            onSubmit={async (body) => {
              const a = await api<Asset>("/api/biomedical/assets", { method: "POST", body });
              void live.reload();
              return t("biomed.created", { number: a.number, name: a.name });
            }}
          />
        </div>
      )}
      {picked === "import" && <AssetImport onDone={live.reload} />}
      {picked && picked !== "new" && picked !== "import" && (
        <AssetCard key={picked} id={picked} departments={departments} onChanged={live.reload} />
      )}
    </Split>
  );
}

function AssetCard({
  id,
  departments,
  onChanged,
}: {
  id: string;
  departments: Department[];
  onChanged: () => Promise<void>;
}): ReactNode {
  const live = useLive(useCallback(() => api<Card>(`/api/biomedical/assets/${id}`), [id]));
  const [editing, setEditing] = useState(false);
  const [plan, setPlan] = useState<string | null>(null);
  const [to, setTo] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const a = live.data;
  if (!a) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={6} />;
  const done = async (message: string): Promise<void> => {
    setNotice(message);
    await Promise.all([live.reload(), onChanged()]);
  };
  const setState = async (): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      await api(`/api/biomedical/assets/${id}/status`, {
        method: "POST",
        body: { status: to, reason },
      });
      setTo("");
      setReason("");
      await done(t("biomed.stateChanged"));
    } catch (e) {
      setError(e);
    }
  };
  const savePlan = (planId: string | null) => async (values: Values) => {
    await api(planId ? `/api/biomedical/plans/${planId}` : `/api/biomedical/assets/${id}/plans`, {
      method: planId ? "PUT" : "POST",
      body: values,
    });
    setPlan(null);
    await done(t("biomed.plan.saved"));
    return t("biomed.plan.saved");
  };
  const toggle = async (p: Plan): Promise<void> => {
    setError(null);
    try {
      await api(`/api/biomedical/plans/${p.id}`, {
        method: "PUT",
        body: {
          label: p.label,
          every: p.every,
          unit: p.unit,
          nextDueOn: p.nextDueOn,
          active: !p.active,
        },
      });
      await done(t(p.active ? "biomed.plan.stopped" : "biomed.plan.resumed"));
    } catch (e) {
      setError(e);
    }
  };
  const facts: [string, string | null][] = [
    ["biomed.brand", a.brand],
    ["biomed.model", a.model],
    ["biomed.serial", a.serialNumber],
    ["biomed.supplier", a.supplier],
    ["biomed.commissioned", a.commissionedOn ? showDate(a.commissionedOn) : null],
    ["biomed.warranty", a.warrantyUntil ? showDate(a.warrantyUntil) : null],
    ["biomed.remark", a.note],
  ];
  return (
    <div className="stack" data-asset-card={a.number} data-status={a.status}>
      <div className="row-top">
        <h2>{a.name}</h2>
        <span className={FLAG[a.status]}>{t(`biomed.state.${a.status}`)}</span>
      </div>
      <p className="muted">
        <span className="code">{a.number}</span> ·{" "}
        {[departmentName(departments, a.departmentCode), a.location].filter(Boolean).join(" · ")}
      </p>
      <ErrorBox error={error ?? live.error} />
      <Notice>{notice}</Notice>
      {editing ? (
        <>
          <RecordForm
            draftKey={`asset:${id}`}
            fields={assetFields(departments)}
            initial={() => inputs(assetFields(departments), a as unknown as Values)}
            submit={t("common.save")}
            onSubmit={async (body) => {
              await api(`/api/biomedical/assets/${id}`, { method: "PUT", body });
              setEditing(false);
              await done(t("biomed.saved"));
              return t("biomed.saved");
            }}
          />
          <button className="ghost" onClick={() => setEditing(false)}>
            {t("common.close")}
          </button>
        </>
      ) : (
        <>
          {facts.some(([, v]) => v) && (
            <ScrollTable name={a.name}>
              <table className="table">
                <tbody>
                  {facts
                    .filter(([, v]) => v)
                    .map(([key, v]) => (
                      <tr key={key}>
                        <th scope="row">{t(key)}</th>
                        <td>{v}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </ScrollTable>
          )}
          <div className="actions">
            <button onClick={() => setEditing(true)} data-asset-edit>
              {t("biomed.edit")}
            </button>
          </div>
        </>
      )}

      <h3>{t("biomed.plans")}</h3>
      {a.plans.length === 0 && <p className="muted">{t("biomed.plans.none")}</p>}
      {a.plans.length > 0 && (
        <ul className="plain" data-plans>
          {a.plans.map((p) => (
            <li key={p.id} data-plan-active={p.active}>
              {plan === p.id ? (
                <>
                  <RecordForm
                    draftKey={`plan:${p.id}`}
                    fields={PLAN_FIELDS}
                    initial={() => inputs(PLAN_FIELDS, p as unknown as Values)}
                    submit={t("common.save")}
                    onSubmit={(v) => savePlan(p.id)({ ...v, active: p.active })}
                  />
                  <button className="ghost" onClick={() => setPlan(null)}>
                    {t("common.close")}
                  </button>
                </>
              ) : (
                <>
                  <div className="row-top">
                    <strong>{p.label}</strong>
                    <span className="muted">{everyText(p)}</span>
                  </div>
                  <p className="muted">
                    {p.openNumber
                      ? t("biomed.running", { number: p.openNumber })
                      : p.active
                        ? t("biomed.nextDue", { date: showDate(p.nextDueOn) })
                        : t("biomed.plan.inactive")}
                  </p>
                  <div className="actions">
                    <button
                      onClick={() => setPlan(p.id)}
                      aria-label={t("biomed.plan.editNamed", { name: p.label })}
                    >
                      {t("biomed.edit")}
                    </button>
                    <button className="ghost" onClick={() => void toggle(p)}>
                      {t(p.active ? "biomed.plan.stop" : "biomed.plan.resume")}
                    </button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {a.status !== "retired" &&
        (plan === "new" ? (
          <>
            <p className="muted">{t("biomed.plan.help")}</p>
            <RecordForm
              draftKey={`plan:new:${id}`}
              fields={PLAN_FIELDS}
              initial={() => ({})}
              submit={t("biomed.plan.add")}
              onSubmit={savePlan(null)}
            />
            <button className="ghost" onClick={() => setPlan(null)}>
              {t("common.close")}
            </button>
          </>
        ) : (
          <div className="actions">
            <button onClick={() => setPlan("new")} data-plan-new>
              {t("biomed.plan.new")}
            </button>
          </div>
        ))}

      <h3>{t("biomed.changeState")}</h3>
      <div className="fields">
        <label>
          {t("biomed.newState")}
          <select value={to} onChange={(e) => setTo(e.target.value)} data-new-state>
            <option value="">{t("biomed.choose")}</option>
            {STATUSES.filter((s) => s !== a.status).map((s) => (
              <option key={s} value={s}>
                {t(`biomed.state.${s}`)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("common.reason")}
          <input
            value={reason}
            maxLength={300}
            onChange={(e) => setReason(e.target.value)}
            data-state-reason
          />
        </label>
      </div>
      <div className="actions">
        <Btn
          why={!to ? t("why.state") : reason.trim().length < 5 ? t("why.reason", { n: 5 }) : null}
          onClick={() => void setState()}
          data-state-save
        >
          {t("biomed.changeState")}
        </Btn>
      </div>

      <h3>{t("biomed.history")}</h3>
      {a.interventions.length === 0 && <p className="muted">{t("biomed.history.none")}</p>}
      {a.interventions.length > 0 && (
        <ul className="plain" data-asset-interventions>
          {a.interventions.map((i) => (
            <li key={i.id}>
              <div className="row-top">
                <strong>{i.description}</strong>
                <span className={STATUS_FLAG[i.status]}>{t(`biomed.status.${i.status}`)}</span>
              </div>
              <p className="muted">
                <span className="code">{i.number}</span> ·{" "}
                {[
                  t(`biomed.kind.${i.kind}`),
                  showTime(i.reportedAt),
                  i.cost !== null ? fdj(i.cost) : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {(i.workDone ?? i.cancelReason) && <p>{i.workDone ?? i.cancelReason}</p>}
            </li>
          ))}
        </ul>
      )}
      <h3>{t("biomed.states")}</h3>
      <ul className="plain" data-asset-states>
        {a.states.map((s) => (
          <li key={s.at}>
            <strong>{t(`biomed.state.${s.status}`)}</strong>{" "}
            <span className="muted">
              {showTime(s.at)} · {s.by}
            </span>
            {s.reason && <p>{s.reason}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}

const HEADER = [
  "nom",
  "service",
  "emplacement",
  "marque",
  "modele",
  "numero_serie",
  "fournisseur",
  "mise_en_service",
  "fin_garantie",
];
interface Report {
  total: number;
  imported: number;
  rejected: { line: number; name: string; errors: string[] }[];
}

function AssetImport({ onDone }: { onDone: () => Promise<void> }): ReactNode {
  const [file, setFile] = useState<string | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const choose = async (f: File | undefined): Promise<void> => {
    setReport(null);
    setError(null);
    setFile(f ? await readText(f) : null);
  };
  const send = async (): Promise<void> => {
    if (file === null) return;
    setError(null);
    setBusy(true);
    try {
      setReport(await api<Report>("/api/biomedical/assets/import", { method: "POST", csv: file }));
      setFile(null);
      if (input.current) input.current.value = "";
      await onDone();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="stack">
      <h2>{t("biomed.import")}</h2>
      <p className="muted">{t("biomed.import.help")}</p>
      <label>
        {t("import.file")}
        <input
          ref={input}
          type="file"
          accept=".csv,text/csv"
          onChange={(e) => void choose(e.target.files?.[0])}
          data-asset-file
        />
      </label>
      <div className="actions">
        <Btn
          className="primary"
          why={file === null ? t("why.importFile") : busy ? t("import.busy") : null}
          onClick={() => void send()}
          data-asset-send
        >
          {t("biomed.import.do")}
        </Btn>
        <button onClick={() => download("modele-appareils.csv", [HEADER])}>
          {t("import.model")}
        </button>
      </div>
      <ErrorBox error={error} />
      {report && (
        <div className="stack" data-asset-report>
          <Notice keep>
            {t("biomed.import.done", { n: report.imported, total: report.total })}
          </Notice>
          {report.rejected.length > 0 && (
            <ScrollTable>
              <table className="table">
                <thead>
                  <tr>
                    <th>{t("import.line")}</th>
                    <th>{t("biomed.name")}</th>
                    <th>{t("import.toFix")}</th>
                  </tr>
                </thead>
                <tbody>
                  {report.rejected.map((r) => (
                    <tr key={r.line} data-rejected-line={r.line}>
                      <td>{r.line}</td>
                      <td>{r.name || "—"}</td>
                      <td>{r.errors.map((e) => t(`biomed.importError.${e}`)).join(", ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollTable>
          )}
        </div>
      )}
    </div>
  );
}
