import { useCallback, useState, type ReactNode } from "react";
import { api, invalidFields, type Me } from "../api.ts";
import {
  Fields,
  RecordForm,
  inputs,
  sendValues,
  showTime,
  type FieldSpec,
  type Values,
} from "../care.tsx";
import { t } from "../i18n.ts";
import {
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

/** P8-04 : lectures inhabituelles de dossiers, relecture des accès d'urgence aux analyses, limites. */

type State = "open" | "reviewed";
interface Alert {
  id: string;
  kind: "hour_volume" | "day_volume" | "search_rate";
  userName: string;
  userRoles: string[];
  observed: number;
  threshold: number;
  firstSeenAt: string;
  lastSeenAt: string;
  outcome: string | null;
  note: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  mine: boolean;
}
interface AlertDetail extends Alert {
  hours: { at: string; patients: number }[];
  actions: { action: string; count: number }[];
}
interface Access {
  id: string;
  userName: string;
  grantedAt: string;
  expiresAt: string;
  patient: string | null;
  patientName: string | null;
  mine: boolean;
  outcome: string | null;
}
interface AccessDetail extends Access {
  reason: string;
  reads: number;
  reviews: { outcome: string; note: string | null; by: string; at: string }[];
}
interface Limits {
  searchesPerMinute: number;
  patientsPerHour: number;
  patientsPerDay: number;
  updatedBy: string | null;
  updatedAt: string | null;
}

const FLAG: Record<string, string> = {
  explained: "flag ok",
  justified: "flag ok",
  followed_up: "flag",
  question: "flag warn",
  misuse: "flag critical",
};
const rolesOf = (roles: string[]): string => roles.map((r) => t(`role.${r}`)).join(", ");

export function Security({ me }: { me: Me }): ReactNode {
  const tabs = [
    "alerts",
    ...(me.permissions.includes("security:accesses") ? (["accesses"] as const) : []),
    "limits",
  ] as const;
  const [tab, setTab] = useState<"alerts" | "accesses" | "limits">("alerts");
  return (
    <section>
      <PageHead title={t("nav.security")} sub={t("sec.sub")} />
      <Tabs
        name={t("nav.security")}
        tabs={tabs}
        current={tab}
        onPick={setTab}
        label={(x) => t(`sec.tab.${x}`)}
      />
      {tab === "alerts" && <Alerts />}
      {tab === "accesses" && <Accesses />}
      {tab === "limits" && <LimitsTab canEdit={me.permissions.includes("admin:manage")} />}
    </section>
  );
}

function StatePicker({ state, onPick }: { state: State; onPick: (s: State) => void }): ReactNode {
  return (
    <label>
      {t("sec.show")}
      <select value={state} onChange={(e) => onPick(e.target.value as State)} data-state>
        <option value="open">{t("sec.state.open")}</option>
        <option value="reviewed">{t("sec.state.reviewed")}</option>
      </select>
    </label>
  );
}

/** Une liste coupée le dit : la personne ne croit pas avoir tout vu. */
function Cut({ shown, total }: { shown: number; total: number }): ReactNode {
  return total > shown ? <p className="muted">{t("sec.cut", { shown, total })}</p> : null;
}

/* ------------------------------------------------------------------ alertes */

function Alerts(): ReactNode {
  const [state, setState] = useState<State>("open");
  const [picked, setPicked] = useState<string | null>(null);
  const live = useLiveFor(
    useCallback(
      () => api<{ total: number; alerts: Alert[] }>(`/api/security/alerts?state=${state}`),
      [state],
    ),
    30_000,
  );
  const list = live.data?.alerts;
  return (
    <Split
      picked={picked}
      list={
        <>
          <StatePicker
            state={state}
            onPick={(s) => {
              setPicked(null);
              setState(s);
            }}
          />
          <ErrorBox error={live.error} />
          {!list && !live.error && <Skeleton rows={5} />}
          {list?.length === 0 && (
            <Empty icon="security">{t(state === "open" ? "sec.alerts.none" : "sec.none")}</Empty>
          )}
          <ul className="list">
            {list?.map((a) => (
              <li key={a.id} data-alert={a.kind} data-alert-user={a.userName}>
                <button
                  className={picked === a.id ? "row active" : "row"}
                  aria-current={picked === a.id ? "true" : undefined}
                  onClick={() => setPicked(a.id)}
                >
                  <span className="row-top">
                    <strong>{a.userName}</strong>
                    {a.outcome && (
                      <span className={FLAG[a.outcome]}>{t(`sec.outcome.${a.outcome}`)}</span>
                    )}
                  </span>
                  <span>{t(`sec.kind.${a.kind}`, { n: a.observed })}</span>
                  <span className="muted">
                    {rolesOf(a.userRoles)} · {showTime(a.lastSeenAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {live.data && <Cut shown={live.data.alerts.length} total={live.data.total} />}
        </>
      }
    >
      {picked ? (
        <AlertCard key={picked} id={picked} onChanged={live.reload} />
      ) : (
        <Empty icon="security" big>
          {t("sec.alerts.pick")}
        </Empty>
      )}
    </Split>
  );
}

const ALERT_REVIEW: readonly FieldSpec[] = [
  {
    key: "outcome",
    type: "choice",
    label: "sec.outcome",
    options: ["explained", "followed_up", "misuse"],
    optionPrefix: "sec.outcome.",
    required: true,
  },
  { key: "note", type: "text", label: "sec.note", required: true },
];

function AlertCard({ id, onChanged }: { id: string; onChanged: () => Promise<void> }): ReactNode {
  // Lecture tracée : une fois à l'ouverture et après l'avis, sans rafraîchissement automatique.
  const live = useLiveFor(useCallback(() => api<AlertDetail>(`/api/security/alerts/${id}`), [id]));
  const [notice, setNotice] = useState("");
  const a = live.data;
  if (!a) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={6} />;
  return (
    <div className="form" data-alert-card={a.kind}>
      <div>
        <h2>{a.userName}</h2>
        <p className="muted">{rolesOf(a.userRoles)}</p>
        <p>
          <strong>{t(`sec.kind.${a.kind}`, { n: a.observed })}</strong>{" "}
          {t("sec.threshold", { n: a.threshold })}
        </p>
        <dl className="answers">
          <div>
            <dt>{t("sec.firstSeen")}</dt>
            <dd>{showTime(a.firstSeenAt)}</dd>
          </div>
          <div>
            <dt>{t("sec.lastSeen")}</dt>
            <dd>{showTime(a.lastSeenAt)}</dd>
          </div>
        </dl>
      </div>
      <Notice keep>{notice}</Notice>
      <h3>{t("sec.profile")}</h3>
      {a.hours.length === 0 && <p className="muted">{t("sec.profile.none")}</p>}
      {a.hours.length > 0 && (
        <>
          <ScrollTable name={t("sec.byHour")}>
            <table className="table" data-by-hour>
              <thead>
                <tr>
                  <th>{t("sec.hour")}</th>
                  <th>{t("sec.patients")}</th>
                </tr>
              </thead>
              <tbody>
                {a.hours.map((h) => (
                  <tr key={h.at}>
                    <td>{showTime(h.at)}</td>
                    <td>{h.patients}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
          <ScrollTable name={t("sec.byAction")}>
            <table className="table" data-by-action>
              <thead>
                <tr>
                  <th>{t("sec.action")}</th>
                  <th>{t("sec.count")}</th>
                </tr>
              </thead>
              <tbody>
                {a.actions.map((x) => (
                  <tr key={x.action}>
                    <td>{actionName(x.action)}</td>
                    <td>{x.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
        </>
      )}
      {a.outcome ? (
        <Reviews
          list={[{ outcome: a.outcome, note: a.note, by: a.reviewedBy, at: a.reviewedAt }]}
        />
      ) : a.mine ? (
        <Callout tone="warn">{t("sec.mine")}</Callout>
      ) : (
        <>
          <h3>{t("sec.review")}</h3>
          <p className="muted">{t("sec.review.help")}</p>
          <RecordForm
            draftKey={`sec-alert:${id}`}
            fields={ALERT_REVIEW}
            initial={() => ({})}
            submit={t("sec.review.save")}
            onSubmit={async (body) => {
              await api(`/api/security/alerts/${id}/review`, { method: "POST", body });
              setNotice(t("sec.review.saved"));
              await Promise.all([live.reload(), onChanged()]);
              return "";
            }}
          />
        </>
      )}
    </div>
  );
}

/** Les actions de l'audit sont nombreuses : celles qui ont un nom simple le montrent, les autres gardent leur code. */
const actionName = (action: string): string => {
  const key = `sec.read.${action}`;
  const text = t(key);
  return text === key ? action : text;
};

function Reviews({
  list,
}: {
  list: { outcome: string; note: string | null; by: string | null; at: string | null }[];
}): ReactNode {
  return (
    <>
      <h3>{t("sec.reviews")}</h3>
      <ul className="plain" data-reviews>
        {list.map((r, i) => (
          <li key={i}>
            <span className={FLAG[r.outcome]}>{t(`sec.outcome.${r.outcome}`)}</span>
            {r.note ? ` ${r.note}` : ""}
            <br />
            <span className="muted">
              {r.at ? showTime(r.at) : ""} · {r.by}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

/* ------------------------------------------------------------------ accès d'urgence */

function Accesses(): ReactNode {
  const [state, setState] = useState<State>("open");
  const [picked, setPicked] = useState<string | null>(null);
  const live = useLiveFor(
    useCallback(
      () => api<{ total: number; accesses: Access[] }>(`/api/security/accesses?state=${state}`),
      [state],
    ),
    30_000,
  );
  const list = live.data?.accesses;
  return (
    <Split
      picked={picked}
      list={
        <>
          <StatePicker
            state={state}
            onPick={(s) => {
              setPicked(null);
              setState(s);
            }}
          />
          <ErrorBox error={live.error} />
          {!list && !live.error && <Skeleton rows={5} />}
          {list?.length === 0 && (
            <Empty icon="security">{t(state === "open" ? "sec.accesses.none" : "sec.none")}</Empty>
          )}
          <ul className="list">
            {list?.map((a) => (
              <li key={a.id} data-access={a.id} data-access-patient={a.patient}>
                <button
                  className={picked === a.id ? "row active" : "row"}
                  aria-current={picked === a.id ? "true" : undefined}
                  onClick={() => setPicked(a.id)}
                >
                  <span className="row-top">
                    <strong>{a.userName}</strong>
                    {a.outcome && (
                      <span className={FLAG[a.outcome]}>{t(`sec.outcome.${a.outcome}`)}</span>
                    )}
                  </span>
                  <span className="muted">
                    <span className="code">{a.patient ?? "—"}</span> · {showTime(a.grantedAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {live.data && <Cut shown={live.data.accesses.length} total={live.data.total} />}
        </>
      }
    >
      {picked ? (
        <AccessCard key={picked} id={picked} onChanged={live.reload} />
      ) : (
        <Empty icon="security" big>
          {t("sec.accesses.pick")}
        </Empty>
      )}
    </Split>
  );
}

const ACCESS_REVIEW: readonly FieldSpec[] = [
  {
    key: "outcome",
    type: "choice",
    label: "sec.outcome",
    options: ["justified", "question", "misuse"],
    optionPrefix: "sec.outcome.",
    required: true,
  },
  { key: "note", type: "text", label: "sec.note" },
];

function AccessCard({ id, onChanged }: { id: string; onChanged: () => Promise<void> }): ReactNode {
  const live = useLiveFor(
    useCallback(() => api<AccessDetail>(`/api/security/accesses/${id}`), [id]),
  );
  const [values, setValues] = useState<Values>({});
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const a = live.data;
  if (!a) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={6} />;
  const outcome = values["outcome"];
  const why = !outcome
    ? t("why.reviewOutcome")
    : outcome !== "justified" && String(values["note"] ?? "").trim().length < 5
      ? t("why.reviewNote")
      : null;
  const save = async (): Promise<void> => {
    setError(null);
    try {
      await api(`/api/security/accesses/${id}/review`, {
        method: "POST",
        body: sendValues(ACCESS_REVIEW, values),
      });
      setValues({});
      setNotice(t("sec.review.saved"));
      await Promise.all([live.reload(), onChanged()]);
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="form" data-access-card={a.patient}>
      <div>
        <h2>{a.userName}</h2>
        <p className="muted">
          {t("sec.accessTo")} <span className="code">{a.patient ?? "—"}</span>
          {a.patientName ? ` · ${a.patientName}` : ""}
        </p>
        <p data-reason>{a.reason}</p>
        <dl className="answers">
          <div>
            <dt>{t("sec.from")}</dt>
            <dd>{showTime(a.grantedAt)}</dd>
          </div>
          <div>
            <dt>{t("sec.until")}</dt>
            <dd>{showTime(a.expiresAt)}</dd>
          </div>
          <div>
            <dt>{t("sec.reads")}</dt>
            <dd data-reads>{a.reads}</dd>
          </div>
        </dl>
      </div>
      <Notice keep>{notice}</Notice>
      {a.reviews.length > 0 && <Reviews list={a.reviews} />}
      {a.mine ? (
        <Callout tone="warn">{t("sec.mine")}</Callout>
      ) : (
        <>
          <h3>{t(a.outcome ? "sec.review.again" : "sec.review")}</h3>
          <Fields
            fields={ACCESS_REVIEW}
            values={values}
            onChange={setValues}
            wrong={invalidFields(error)}
          />
          <ErrorBox error={error} />
          <div className="actions">
            <Btn className="primary" why={why} onClick={() => void save()}>
              {t("sec.review.save")}
            </Btn>
          </div>
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ limites */

const LIMITS: readonly FieldSpec[] = [
  { key: "searchesPerMinute", type: "number", label: "sec.limit.searches", required: true },
  { key: "patientsPerHour", type: "number", label: "sec.limit.hour", required: true },
  { key: "patientsPerDay", type: "number", label: "sec.limit.day", required: true },
];

function LimitsTab({ canEdit }: { canEdit: boolean }): ReactNode {
  const live = useLiveFor(useCallback(() => api<Limits>("/api/security/settings"), []));
  const s = live.data;
  if (!s) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={4} />;
  return (
    <div className="card" data-limits>
      <Callout>{t("sec.limit.help")}</Callout>
      {canEdit ? (
        <RecordForm
          key={s.updatedAt ?? "départ"}
          draftKey="sec-limits"
          fields={LIMITS}
          initial={() => inputs(LIMITS, { ...s })}
          submit={t("common.save")}
          onSubmit={async (body) => {
            await api("/api/security/settings", { method: "PUT", body });
            await live.reload();
            return t("sec.limit.saved");
          }}
        />
      ) : (
        <dl className="answers">
          {LIMITS.map((f) => (
            <div key={f.key}>
              <dt>{t(f.label ?? f.key)}</dt>
              <dd>{s[f.key as "patientsPerHour"]}</dd>
            </div>
          ))}
        </dl>
      )}
      <p className="muted">
        {s.updatedAt
          ? t("sec.limit.updated", { at: showTime(s.updatedAt), by: s.updatedBy ?? "—" })
          : t("sec.limit.start")}
      </p>
    </div>
  );
}
