import { useCallback, useState, type ReactNode } from "react";
import { api, invalidFields, saveCsv } from "../api.ts";
import {
  Fields,
  VoidDialog,
  sendValues,
  showDate,
  showTime,
  todayLocal,
  type FieldSpec,
  type Values,
} from "../care.tsx";
import { t } from "../i18n.ts";
import {
  INCIDENT_FLAG,
  KINDS,
  QualitySummary,
  SEVERITY_FLAG,
  nameOf,
  useQualityDepartments,
  type Department,
  type Infection,
  type Status,
} from "../quality.tsx";
import {
  Capped,
  Btn,
  Callout,
  Empty,
  ErrorBox,
  Notice,
  PageHead,
  ScrollTable,
  Skeleton,
  Split,
  Tabs,
  useLiveFor,
} from "../ui.tsx";
import { DoneDialog, KIND_FIELD, SEVERITY_FIELD, departmentField } from "./IncidentReport.tsx";
import { InfectionList } from "./StayInfections.tsx";

/** P5-02, cellule qualité : déclarations, mesures, infections et isolements, registre, chiffres. */

interface Row {
  id: string;
  number: string;
  kind: string;
  severity: string;
  departmentCode: string;
  happenedOn: string;
  status: Status;
  outcome: string | null;
  anonymous: boolean;
  reportedAt: string;
  openActions: number;
  lateActions: number;
}
interface Action {
  id: string;
  incidentId: string;
  number: string;
  departmentCode: string;
  label: string;
  ownerMemberId: string | null;
  ownerName: string;
  dueOn: string;
  doneOn: string | null;
  result: string | null;
  cancelledReason: string | null;
  closedBy: string | null;
  late: boolean;
}
interface Detail extends Omit<Row, "openActions" | "lateActions"> {
  place: string | null;
  happenedAt: string | null;
  description: string;
  immediateAction: string | null;
  conclusion: string | null;
  answer: string | null;
  reportedBy: string | null;
  patient: { name: string; identifier: string } | null;
  actions: Action[];
  events: { kind: string; note: string | null; by: string; at: string }[];
}
const TABS = ["open", "actions", "infections", "register", "counts"] as const;

export function Quality(): ReactNode {
  const [tab, setTab] = useState<(typeof TABS)[number]>("open");
  const [picked, setPicked] = useState<string | null>(null);
  const departments = useQualityDepartments();
  const open = (id: string): void => {
    setPicked(id);
    setTab("open");
  };
  return (
    <section>
      <PageHead title={t("nav.quality")} sub={t("qual.sub")} />
      <Tabs
        name={t("nav.quality")}
        tabs={TABS}
        current={tab}
        onPick={(x) => {
          setPicked(null);
          setTab(x);
        }}
        label={(x) => t(`qual.tab.${x}`)}
      />
      {tab === "open" && <Incidents picked={picked} onPick={setPicked} departments={departments} />}
      {tab === "actions" && <Actions onOpen={open} />}
      {tab === "infections" && <Infections />}
      {tab === "register" && <Register departments={departments} onOpen={open} />}
      {tab === "counts" && <QualitySummary />}
    </section>
  );
}

/* ------------------------------------------------------------------ déclarations en cours */

function Incidents({
  picked,
  onPick,
  departments,
}: {
  picked: string | null;
  onPick: (id: string) => void;
  departments: Department[];
}): ReactNode {
  const live = useLiveFor(
    useCallback(
      () => api<{ total: number; incidents: Row[] }>("/api/quality/incidents?state=open"),
      [],
    ),
    15_000,
  );
  const list = live.data?.incidents;
  return (
    <Split
      picked={picked}
      list={
        <>
          <ErrorBox error={live.error} />
          {!list && !live.error && <Skeleton rows={5} />}
          {list?.length === 0 && <Empty icon="quality">{t("qual.open.none")}</Empty>}
          <ul className="list">
            {list?.map((i) => (
              <li key={i.id} data-incident={i.number}>
                <button
                  className={picked === i.id ? "row active" : "row"}
                  aria-current={picked === i.id ? "true" : undefined}
                  onClick={() => onPick(i.id)}
                >
                  <span className="row-top">
                    <strong>{t(`qual.kind.${i.kind}`)}</strong>
                    <span className="code">{i.number}</span>
                  </span>
                  <span className="muted">
                    {nameOf(departments, i.departmentCode)} · {showDate(i.happenedOn)}
                  </span>
                  <span className="row-flags">
                    <span className={SEVERITY_FLAG[i.severity]}>
                      {t(`qual.severity.${i.severity}`)}
                    </span>
                    <span className={INCIDENT_FLAG[i.status]} data-status={i.status}>
                      {t(`qual.status.${i.status}`)}
                    </span>
                    {i.lateActions > 0 && (
                      <span className="flag critical">
                        {t("qual.lateActions", { n: i.lateActions })}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      }
    >
      {picked ? (
        <IncidentCard key={picked} id={picked} departments={departments} onChanged={live.reload} />
      ) : (
        <Empty icon="quality" big>
          {t("qual.pick")}
        </Empty>
      )}
    </Split>
  );
}

const CLOSE_FIELDS: readonly FieldSpec[] = [
  {
    key: "outcome",
    type: "choice",
    label: "qual.outcome",
    options: ["analysed", "not_retained", "duplicate"],
    optionPrefix: "qual.outcome.",
    required: true,
  },
  { key: "conclusion", type: "text", label: "qual.conclusion", required: true },
  { key: "answer", type: "text", label: "qual.answer" },
];

function IncidentCard({
  id,
  departments,
  onChanged,
}: {
  id: string;
  departments: Department[];
  onChanged: () => Promise<void>;
}): ReactNode {
  // Lecture tracée dans l'audit : une fois à l'ouverture et après chaque action, sans rafraîchissement automatique.
  const live = useLiveFor(useCallback(() => api<Detail>(`/api/quality/incidents/${id}`), [id]));
  const [error, setError] = useState<unknown>(null);
  const [note, setNote] = useState("");
  const [closing, setClosing] = useState<Values>({});
  const [ranking, setRanking] = useState<Values | null>(null);
  const [reopening, setReopening] = useState(false);
  const [notice, setNotice] = useState("");
  const refresh = async (): Promise<void> => {
    await Promise.all([live.reload(), onChanged()]);
  };
  const post = async (path: string, body: object, message: string): Promise<boolean> => {
    setError(null);
    setNotice("");
    try {
      await api(`/api/quality/incidents/${id}/${path}`, { method: "POST", body });
      setNotice(message);
      await refresh();
      return true;
    } catch (e) {
      setError(e);
      return false;
    }
  };
  const d = live.data;
  if (!d) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={6} />;
  const rankFields: FieldSpec[] = [
    KIND_FIELD,
    SEVERITY_FIELD,
    departmentField(departments),
    { key: "reason", type: "line", label: "common.reason", required: true },
  ];
  const running = d.actions.filter((a) => !a.doneOn && !a.cancelledReason).length;
  const rows: [string, ReactNode][] = [
    ["qual.department", nameOf(departments, d.departmentCode)],
    ["qual.place", d.place],
    ["qual.happenedOn", [showDate(d.happenedOn), d.happenedAt].filter(Boolean).join(" ")],
    ["qual.reportedBy", d.anonymous ? t("qual.anonymous") : d.reportedBy],
    ["qual.reportedAt", showTime(d.reportedAt)],
    ["qual.patient", d.patient && `${d.patient.name} · ${d.patient.identifier}`],
    ["qual.immediateAction", d.immediateAction],
    ["qual.conclusion", d.conclusion],
    ["qual.answer", d.answer],
  ];
  return (
    <div className="form" data-incident-card={d.number} data-status={d.status}>
      <div>
        <div className="row-top">
          <h2>{t(`qual.kind.${d.kind}`)}</h2>
          <span className={INCIDENT_FLAG[d.status]}>{t(`qual.status.${d.status}`)}</span>
        </div>
        <p className="muted">
          <span className="code">{d.number}</span> · {t(`qual.severity.${d.severity}`)}
          {d.outcome ? ` · ${t(`qual.outcome.${d.outcome}`)}` : ""}
        </p>
        <p data-description>{d.description}</p>
        <dl className="answers">
          {rows
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <div key={k}>
                <dt>{t(k)}</dt>
                <dd>{v}</dd>
              </div>
            ))}
        </dl>
      </div>
      <ErrorBox error={error ?? live.error} />
      <Notice keep>{notice}</Notice>
      {d.status === "closed" ? (
        <div className="actions">
          <button onClick={() => setReopening(true)}>{t("qual.reopen")}</button>
        </div>
      ) : (
        <div className="actions">
          {d.status === "reported" && (
            <button
              className="primary"
              onClick={() => void post("start", {}, t("qual.started"))}
              data-start
            >
              {t("qual.start")}
            </button>
          )}
          <button
            onClick={() =>
              setRanking(
                ranking
                  ? null
                  : { kind: d.kind, severity: d.severity, departmentCode: d.departmentCode },
              )
            }
            aria-expanded={ranking !== null}
          >
            {t("qual.qualify")}
          </button>
        </div>
      )}
      {ranking && d.status !== "closed" && (
        <div className="form" data-qualify>
          <Fields
            fields={rankFields}
            values={ranking}
            onChange={setRanking}
            wrong={invalidFields(error)}
          />
          <div className="actions">
            <Btn
              className="primary"
              why={
                ranking["kind"] === d.kind &&
                ranking["severity"] === d.severity &&
                ranking["departmentCode"] === d.departmentCode
                  ? t("why.nothingChanged")
                  : String(ranking["reason"] ?? "").trim().length < 5
                    ? t("why.reason", { n: 5 })
                    : null
              }
              onClick={() =>
                void post("qualify", sendValues(rankFields, ranking), t("qual.qualified")).then(
                  (ok) => ok && setRanking(null),
                )
              }
            >
              {t("common.save")}
            </Btn>
          </div>
        </div>
      )}

      <h3>{t("qual.actions")}</h3>
      {d.actions.length === 0 && <p className="muted">{t("qual.actions.none")}</p>}
      <ActionList actions={d.actions} onChanged={refresh} />
      {d.status !== "closed" && (
        <details>
          <summary data-add-action>{t("qual.action.add")}</summary>
          <ActionForm
            submit={t("qual.action.add")}
            onSave={async (body) => {
              await api(`/api/quality/incidents/${id}/actions`, { method: "POST", body });
              await refresh();
            }}
          />
        </details>
      )}

      <h3>{t("qual.history")}</h3>
      {d.events.length === 0 && <p className="muted">{t("qual.history.none")}</p>}
      <ul className="plain" data-events>
        {d.events.map((e, k) => (
          <li key={k}>
            <strong>{t(`qual.event.${e.kind}`)}</strong>
            {e.note ? ` : ${e.note}` : ""}
            <br />
            <span className="muted">
              {showTime(e.at)} · {e.by}
            </span>
          </li>
        ))}
      </ul>
      {d.status !== "closed" && (
        <>
          <label>
            {t("qual.note.add")}
            <textarea
              rows={2}
              maxLength={4000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              data-note
            />
          </label>
          <div className="actions">
            <Btn
              why={!note.trim() ? t("why.analysisNote") : null}
              onClick={() =>
                void post("notes", { note }, t("qual.note.saved")).then((ok) => ok && setNote(""))
              }
            >
              {t("qual.note.save")}
            </Btn>
          </div>
          <h3>{t("qual.close")}</h3>
          <Callout>{t("qual.close.help")}</Callout>
          <div data-close>
            <Fields
              fields={CLOSE_FIELDS}
              values={closing}
              onChange={setClosing}
              wrong={invalidFields(error)}
            />
          </div>
          <div className="actions">
            <Btn
              className="primary"
              why={
                running > 0
                  ? t("why.actionsOpen", { n: running })
                  : !closing["outcome"]
                    ? t("why.outcome")
                    : String(closing["conclusion"] ?? "").trim().length < 5
                      ? t("why.conclusion")
                      : null
              }
              onClick={() =>
                void post("close", sendValues(CLOSE_FIELDS, closing), t("qual.closed")).then(
                  (ok) => ok && setClosing({}),
                )
              }
            >
              {t("qual.close")}
            </Btn>
          </div>
        </>
      )}
      <VoidDialog
        path={reopening ? `/api/quality/incidents/${id}/reopen` : null}
        title={t("qual.reopen")}
        help={t("qual.reopen.help")}
        action={t("qual.reopen")}
        onClose={() => setReopening(false)}
        onDone={refresh}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ mesures */

function ActionForm({
  action,
  submit,
  onSave,
}: {
  action?: Action;
  submit: string;
  onSave: (body: object) => Promise<void>;
}): ReactNode {
  const people = useLiveFor(
    useCallback(
      async () =>
        (
          await api<{ people: { id: string; name: string; jobTitle: string }[] }>(
            "/api/quality/people",
          )
        ).people,
      [],
    ),
  );
  const first = {
    label: action?.label ?? "",
    owner: action ? (action.ownerMemberId ?? "other") : "",
    name: action && !action.ownerMemberId ? action.ownerName : "",
    dueOn: action?.dueOn ?? "",
  };
  const [f, setF] = useState(first);
  const [error, setError] = useState<unknown>(null);
  const why =
    f.label.trim().length < 5
      ? t("why.text", { n: 5 })
      : !f.owner || (f.owner === "other" && !f.name.trim())
        ? t("why.owner")
        : !f.dueOn
          ? t("why.due")
          : f.dueOn < todayLocal()
            ? t("why.duePast")
            : null;
  const save = async (): Promise<void> => {
    setError(null);
    try {
      await onSave({
        label: f.label,
        ownerMemberId: f.owner === "other" ? null : f.owner,
        ownerName: f.owner === "other" ? f.name : null,
        dueOn: f.dueOn,
      });
      setF({ label: "", owner: "", name: "", dueOn: "" });
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="form" data-action-form>
      <label>
        {t("qual.action.label")}
        <input
          value={f.label}
          maxLength={500}
          onChange={(e) => setF({ ...f, label: e.target.value })}
          data-field="label"
        />
      </label>
      <label>
        {t("qual.action.owner")}
        <select
          value={f.owner}
          onChange={(e) => setF({ ...f, owner: e.target.value })}
          data-field="owner"
        >
          <option value="">{t("qual.choose")}</option>
          {people.data?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {p.jobTitle}
            </option>
          ))}
          <option value="other">{t("qual.action.other")}</option>
        </select>
      </label>
      {f.owner === "other" && (
        <label>
          {t("qual.action.ownerName")}
          <input
            value={f.name}
            maxLength={120}
            onChange={(e) => setF({ ...f, name: e.target.value })}
            data-field="ownerName"
          />
        </label>
      )}
      <label>
        {t("qual.action.due")}
        <input
          type="date"
          min={todayLocal()}
          value={f.dueOn}
          onChange={(e) => setF({ ...f, dueOn: e.target.value })}
          data-field="dueOn"
        />
      </label>
      <ErrorBox error={error ?? people.error} />
      <div className="actions">
        <Btn className="primary" why={why} onClick={() => void save()}>
          {submit}
        </Btn>
      </div>
    </div>
  );
}

function ActionList({
  actions,
  onChanged,
  onOpen,
}: {
  actions: Action[];
  onChanged: () => Promise<void>;
  onOpen?: (incidentId: string) => void;
}): ReactNode {
  const [done, setDone] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <>
      <ul className="plain">
        {actions.map((a) => {
          const open = !a.doneOn && !a.cancelledReason;
          return (
            <li key={a.id} data-action={a.label}>
              <div className="row-top">
                <strong>{a.label}</strong>
                <span
                  className={
                    a.late
                      ? "flag critical"
                      : a.doneOn
                        ? "flag ok"
                        : a.cancelledReason
                          ? "flag"
                          : "badge"
                  }
                >
                  {t(
                    a.late
                      ? "qual.late"
                      : a.doneOn
                        ? "qual.action.isDone"
                        : a.cancelledReason
                          ? "qual.action.isCancelled"
                          : "qual.action.running",
                  )}
                </span>
              </div>
              <p className="muted">
                {a.ownerName} · {t("qual.due", { day: showDate(a.dueOn) })}
                {onOpen && ` · ${a.departmentCode}`}
              </p>
              {(a.result ?? a.cancelledReason) && (
                <p>
                  {a.result ?? a.cancelledReason}{" "}
                  <span className="muted">
                    {[a.doneOn && showDate(a.doneOn), a.closedBy].filter(Boolean).join(" · ")}
                  </span>
                </p>
              )}
              {open && (
                <div className="actions">
                  {onOpen && (
                    <button onClick={() => onOpen(a.incidentId)}>
                      <span className="code">{a.number}</span>
                    </button>
                  )}
                  <button onClick={() => setDone(a.id)}>{t("qual.action.done")}</button>
                  <button
                    onClick={() => setEditing(editing === a.id ? null : a.id)}
                    aria-expanded={editing === a.id}
                  >
                    {t("qual.action.edit")}
                  </button>
                  <button className="ghost" onClick={() => setCancelling(a.id)}>
                    {t("qual.action.cancel")}
                  </button>
                </div>
              )}
              {open && editing === a.id && (
                <ActionForm
                  action={a}
                  submit={t("common.save")}
                  onSave={async (body) => {
                    await api(`/api/quality/actions/${a.id}`, { method: "PUT", body });
                    setEditing(null);
                    await onChanged();
                  }}
                />
              )}
            </li>
          );
        })}
      </ul>
      <DoneDialog id={done} onClose={() => setDone(null)} onDone={onChanged} />
      <VoidDialog
        path={cancelling && `/api/quality/actions/${cancelling}/cancel`}
        title={t("qual.action.cancel")}
        help={t("qual.action.cancelHelp")}
        action={t("qual.action.cancel")}
        onClose={() => setCancelling(null)}
        onDone={onChanged}
      />
    </>
  );
}

function Actions({ onOpen }: { onOpen: (id: string) => void }): ReactNode {
  const live = useLiveFor(
    useCallback(async () => (await api<{ actions: Action[] }>("/api/quality/actions")).actions, []),
    30_000,
  );
  return (
    <div className="card stack" data-all-actions>
      <h2>{t("qual.actions.open")}</h2>
      <ErrorBox error={live.error} />
      {!live.data && !live.error && <Skeleton rows={4} />}
      {live.data?.length === 0 && <Empty icon="quality">{t("qual.actions.noneOpen")}</Empty>}
      <ActionList actions={live.data ?? []} onChanged={live.reload} onOpen={onOpen} />
    </div>
  );
}

/* ------------------------------------------------------------------ infections */

function Infections(): ReactNode {
  const [state, setState] = useState<"current" | "all">("current");
  const live = useLiveFor(
    useCallback(
      async () =>
        (await api<{ infections: Infection[] }>(`/api/quality/infections?state=${state}`))
          .infections,
      [state],
    ),
  );
  return (
    <div className="card stack" data-infections>
      <h2>{t("qual.infections")}</h2>
      <p className="muted">{t("qual.infections.help")}</p>
      <label>
        {t("qual.show")}
        <select
          value={state}
          onChange={(e) => setState(e.target.value as "current" | "all")}
          data-infection-state
        >
          <option value="current">{t("qual.infections.current")}</option>
          <option value="all">{t("qual.infections.all")}</option>
        </select>
      </label>
      <ErrorBox error={live.error} />
      <Capped list="infections" count={live.data?.length} />
      {!live.data && !live.error && <Skeleton rows={4} />}
      {live.data?.length === 0 && <Empty icon="quality">{t("qual.infections.empty")}</Empty>}
      {live.data && live.data.length > 0 && (
        <InfectionList infections={live.data} onChanged={live.reload} withPatient />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ registre */

function Register({
  departments,
  onOpen,
}: {
  departments: Department[];
  onOpen: (id: string) => void;
}): ReactNode {
  const [f, setF] = useState({ from: "", to: "", department: "", kind: "" });
  const [error, setError] = useState<unknown>(null);
  const query = new URLSearchParams({
    state: "all",
    ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)),
  }).toString();
  const live = useLiveFor(
    useCallback(
      () => api<{ total: number; incidents: Row[] }>(`/api/quality/incidents?${query}`),
      [query],
    ),
  );
  const list = live.data?.incidents;
  return (
    <div className="card stack" data-register>
      <h2>{t("qual.tab.register")}</h2>
      <div className="fields">
        <label>
          {t("qual.from")}
          <input
            type="date"
            value={f.from}
            onChange={(e) => setF({ ...f, from: e.target.value })}
          />
        </label>
        <label>
          {t("qual.to")}
          <input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
        </label>
        <label>
          {t("qual.department")}
          <select value={f.department} onChange={(e) => setF({ ...f, department: e.target.value })}>
            <option value="">{t("qual.allDepartments")}</option>
            {departments.map((d) => (
              <option key={d.code} value={d.code}>
                {nameOf(departments, d.code)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("qual.kind")}
          <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
            <option value="">{t("qual.allKinds")}</option>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`qual.kind.${k}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <ErrorBox error={error ?? live.error} />
      <div className="actions">
        <Btn
          why={!list?.length ? t("why.noIncidentToExport") : null}
          onClick={() => {
            setError(null);
            void saveCsv(
              `/api/quality/incidents?${query}&format=csv`,
              `evenements-${todayLocal()}.csv`,
            ).catch(setError);
          }}
        >
          {t("qual.export")}
        </Btn>
      </div>
      <p className="muted">{t("qual.export.help")}</p>
      {!list && !live.error && <Skeleton rows={5} />}
      {list?.length === 0 && <Empty icon="quality">{t("qual.register.none")}</Empty>}
      {live.data && list && live.data.total > list.length && (
        <Callout tone="warn">
          {t("qual.register.more", { shown: list.length, total: live.data.total })}
        </Callout>
      )}
      {list && list.length > 0 && (
        <ScrollTable>
          <table className="table">
            <thead>
              <tr>
                <th>{t("qual.number")}</th>
                <th>{t("qual.happenedOn")}</th>
                <th>{t("qual.kind")}</th>
                <th>{t("qual.severity")}</th>
                <th>{t("qual.department")}</th>
                <th>{t("qual.state")}</th>
              </tr>
            </thead>
            <tbody>
              {list.map((i) => (
                <tr key={i.id} data-register-row={i.number}>
                  <td data-label={t("qual.number")}>
                    <button className="ghost" onClick={() => onOpen(i.id)}>
                      <span className="code">{i.number}</span>
                    </button>
                  </td>
                  <td className="nowrap" data-label={t("qual.happenedOn")}>
                    {showDate(i.happenedOn)}
                  </td>
                  <td data-label={t("qual.kind")}>{t(`qual.kind.${i.kind}`)}</td>
                  <td data-label={t("qual.severity")}>{t(`qual.severity.${i.severity}`)}</td>
                  <td data-label={t("qual.department")}>{nameOf(departments, i.departmentCode)}</td>
                  <td data-label={t("qual.state")}>
                    <span className={INCIDENT_FLAG[i.status]}>{t(`qual.status.${i.status}`)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      )}
    </div>
  );
}
