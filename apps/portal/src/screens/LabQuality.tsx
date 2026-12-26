import { useCallback, useState, type ReactNode } from "react";
import { api, type Me } from "../api.ts";
import { showDate, showTime } from "../care.tsx";
import { ControlChart } from "../charts.tsx";
import { label, t } from "../i18n.ts";
import {
  Btn,
  Callout,
  Empty,
  ErrorBox,
  Notice,
  ScrollTable,
  Skeleton,
  confirmAction,
  decimal,
  useLive,
  useLiveFor,
} from "../ui.tsx";

/** Contrôle qualité : ce qui reste à faire aujourd'hui, la carte de contrôle de chaque niveau et, au biologiste, les cibles. */

export interface QcStatus {
  testCode: string;
  labelFr: string;
  labelAr: string;
  unit: string | null;
  level: string;
  lot: string | null;
  doneToday: boolean;
  lastStatus: "ok" | "warning" | "reject" | null;
  lastValue: number | null;
  lastAt: string | null;
}
type QcSubject = Pick<QcStatus, "testCode" | "labelFr" | "labelAr" | "unit" | "level">;
interface Point {
  id: number;
  at: string;
  value: number;
  zScore: number;
  status: "ok" | "warning" | "reject";
  lot: string | null;
  by: string;
  actions: { note: string; by: string; at: string }[];
}
interface Series {
  mean: number;
  sd: number;
  lot: string | null;
  points: Point[];
}
interface Target {
  testCode: string;
  labelFr: string;
  labelAr: string;
  unit: string | null;
  level: string;
  mean: number;
  sd: number;
  lot: string | null;
  active: boolean;
  setOn: string;
}
interface TestRow {
  code: string;
  labelFr: string;
  labelAr: string;
  valueKind: string;
}

export const loadQc = async (): Promise<QcStatus[]> =>
  (await api<{ tests: QcStatus[] }>("/api/lab/qc/status")).tests;

const FLAG = {
  ok: "flag ok",
  warning: "flag abnormal",
  reject: "flag critical",
  missing: "flag",
} as const;
const stateOf = (q: QcStatus): keyof typeof FLAG => q.lastStatus ?? "missing";

/** Signale au moment de saisir et de valider qu'un contrôle du jour manque ou est rejeté. N'empêche rien : c'est au biologiste de juger. */
export function QcAlert({ qc, testCode }: { qc: QcStatus[]; testCode: string }): ReactNode {
  const mine = qc.filter((q) => q.testCode === testCode);
  const worst = mine.some((q) => q.lastStatus === "reject")
    ? "reject"
    : mine.some((q) => !q.doneToday)
      ? "missing"
      : null;
  return (
    worst && (
      <span className={worst === "reject" ? FLAG.reject : FLAG.warning} data-qc-alert={worst}>
        {t(`qc.alert.${worst}`)}
      </span>
    )
  );
}

export function LabQuality({ me }: { me: Me }): ReactNode {
  const live = useLive(loadQc, 15_000);
  const [picked, setPicked] = useState<string | null>(null);
  /** Niveau retiré que le biologiste relit : il n'est plus dans la liste du jour. */
  const [retired, setRetired] = useState<QcSubject | null>(null);
  const key = (q: { testCode: string; level: string }): string => `${q.testCode}|${q.level}`;
  const list = live.data ?? [];
  const current: QcSubject | undefined = retired ?? list.find((q) => key(q) === picked) ?? list[0];
  return (
    <div className="stack">
      <ErrorBox error={live.error} />
      {!live.data && !live.error && <Skeleton />}
      {live.data && list.length === 0 && (
        <div className="card">
          <Empty icon="lab">{t("qc.none")}</Empty>
        </div>
      )}
      {list.length > 0 && (
        <div className="card" data-qc-today>
          <h2>{t("qc.today")}</h2>
          <ScrollTable name={t("qc.today")}>
            <table className="table">
              <thead>
                <tr>
                  <th>{t("qc.test")}</th>
                  <th>{t("qc.level")}</th>
                  <th>{t("qc.lot")}</th>
                  <th>{t("common.status")}</th>
                  <th className="num">{t("qc.last")}</th>
                  <th>
                    <span className="visually-hidden">{t("qc.open")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.map((q) => (
                  <tr key={key(q)} data-qc={key(q)}>
                    <td>{label(q.labelFr, q.labelAr)}</td>
                    <td>{q.level}</td>
                    <td>{q.lot ?? "—"}</td>
                    <td>
                      <span className={FLAG[stateOf(q)]}>{t(`qc.status.${stateOf(q)}`)}</span>
                    </td>
                    <td className="num">
                      {q.lastValue === null ? (
                        "—"
                      ) : (
                        <bdi dir="ltr">
                          {q.lastValue} {q.unit}
                        </bdi>
                      )}
                    </td>
                    <td>
                      <button
                        aria-pressed={current !== undefined && key(q) === key(current)}
                        aria-label={`${t("qc.open")} · ${label(q.labelFr, q.labelAr)} ${q.level}`}
                        onClick={() => {
                          setRetired(null);
                          setPicked(key(q));
                        }}
                      >
                        {t("qc.open")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
        </div>
      )}
      {current && (
        <Level
          key={key(current)}
          qc={current}
          readOnly={retired !== null}
          onRun={() => void live.reload()}
        />
      )}
      {me.permissions.includes("lab:configure") && (
        <Targets
          onSaved={() => {
            setRetired(null);
            void live.reload();
          }}
          onHistory={setRetired}
        />
      )}
    </div>
  );
}

/** Mesures montrées d'abord : au-delà, les points se touchent sur un écran étroit. */
const RECENT = 30;

function Level({
  qc,
  readOnly,
  onRun,
}: {
  qc: QcSubject;
  readOnly: boolean;
  onRun: () => void;
}): ReactNode {
  const [value, setValue] = useState("");
  const [all, setAll] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [last, setLast] = useState<{ status: Point["status"]; zScore: number } | null>(null);
  const live = useLiveFor(
    useCallback(
      () =>
        api<Series>(
          `/api/lab/qc/series?testCode=${encodeURIComponent(qc.testCode)}&level=${encodeURIComponent(qc.level)}`,
        ),
      [qc.testCode, qc.level],
    ),
    30_000,
  );
  const n = decimal(value);
  const save = async (): Promise<void> => {
    setError(null);
    try {
      setLast(
        await api<{ status: Point["status"]; zScore: number }>("/api/lab/qc/runs", {
          method: "POST",
          body: { testCode: qc.testCode, level: qc.level, value: n },
        }),
      );
      setValue("");
      onRun();
      await live.reload();
    } catch (e) {
      setError(e);
    }
  };
  const s = live.data;
  const points = s ? (all ? s.points : s.points.slice(-RECENT)) : [];
  const name = `${label(qc.labelFr, qc.labelAr)} · ${qc.level}`;
  return (
    <div className="card form" data-qc-level>
      <h2>{name}</h2>
      {s && (
        <p className="muted">
          {t("qc.target")}{" "}
          <bdi dir="ltr">
            {s.mean} ± {s.sd} {qc.unit}
          </bdi>
          {s.lot && ` · ${t("qc.lot")} ${s.lot}`}
        </p>
      )}
      {readOnly && <Callout>{t("qc.retired")}</Callout>}
      {!readOnly && (
        <div className="inline">
          <input
            aria-label={t("qc.value")}
            placeholder={qc.unit ? `${t("qc.value")} (${qc.unit})` : t("qc.value")}
            inputMode="decimal"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            data-qc-value
          />
          <Btn
            className="primary"
            why={value.trim() === "" || Number.isNaN(n) ? t("why.number") : null}
            onClick={() => void save()}
            data-qc-save
          >
            {t("qc.save")}
          </Btn>
        </div>
      )}
      <ErrorBox error={error ?? live.error} />
      {last && (
        <Notice key={points.at(-1)?.id} keep warn={last.status !== "ok"}>
          {t(`qc.saved.${last.status}`, { z: `\u2066${last.zScore}\u2069` })}
        </Notice>
      )}
      {!s && !live.error && <Skeleton rows={4} />}
      {s && points.length === 0 && <p className="muted">{t("qc.noRun")}</p>}
      {points.length > 0 && (
        <>
          <ControlChart
            title={t("qc.chart")}
            points={points.map((p) => ({
              id: p.id,
              z: p.zScore,
              status: p.status,
              date: showTime(p.at).slice(0, 10),
              text: `${showTime(p.at)} : \u2066${p.value}${qc.unit ? ` ${qc.unit}` : ""}\u2069 · ${t(`qc.status.${p.status}`)}`,
            }))}
          />
          <p className="muted">{t("qc.legend")}</p>
          <ScrollTable name={t("qc.runs")}>
            <table className="table">
              <thead>
                <tr>
                  <th>{t("qc.when")}</th>
                  <th className="num">{t("qc.value")}</th>
                  <th className="num">{t("qc.z")}</th>
                  <th>{t("common.status")}</th>
                  <th>{t("qc.lot")}</th>
                  <th>{t("qc.by")}</th>
                  <th>{t("qc.action")}</th>
                </tr>
              </thead>
              <tbody>
                {[...points].reverse().map((p) => (
                  <tr key={p.id} data-qc-run={p.status}>
                    <td className="nowrap">{showTime(p.at)}</td>
                    <td className="num">{p.value}</td>
                    <td className="num">
                      <bdi dir="ltr">{p.zScore.toFixed(2)}</bdi>
                    </td>
                    <td>
                      <span className={FLAG[p.status]}>{t(`qc.status.${p.status}`)}</span>
                    </td>
                    <td className="nowrap">{p.lot ?? "—"}</td>
                    <td className="nowrap">{p.by}</td>
                    <td>
                      {p.actions.map((a) => (
                        <p key={a.at}>
                          {a.note}{" "}
                          <span className="muted">
                            {a.by}, {showTime(a.at)}
                          </span>
                        </p>
                      ))}
                      {p.status !== "ok" && <Action runId={p.id} onDone={live.reload} />}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
          {s && s.points.length > RECENT && (
            <button onClick={() => setAll(!all)}>
              {all ? t("qc.recent", { n: RECENT }) : t("qc.all", { n: s.points.length })}
            </button>
          )}
        </>
      )}
    </div>
  );
}

function Action({ runId, onDone }: { runId: number; onDone: () => Promise<void> }): ReactNode {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState<unknown>(null);
  const save = async (): Promise<void> => {
    setError(null);
    try {
      await api(`/api/lab/qc/runs/${runId}/actions`, { method: "POST", body: { note } });
      setNote("");
      setOpen(false);
      await onDone();
    } catch (e) {
      setError(e);
    }
  };
  if (!open)
    return (
      <button onClick={() => setOpen(true)} data-qc-action>
        {t("qc.action.add")}
      </button>
    );
  return (
    <div className="stack">
      <input
        aria-label={t("qc.action.what")}
        placeholder={t("qc.action.what")}
        maxLength={500}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <Btn
        why={note.trim().length < 5 ? t("why.text", { n: 5 }) : null}
        onClick={() => void save()}
      >
        {t("common.save")}
      </Btn>
      <ErrorBox error={error} />
    </div>
  );
}

const today = (): string => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const EMPTY = { testCode: "", level: "", lot: "", mean: "", sd: "" };

/** Cibles : fixées par le biologiste d'après la notice du lot de contrôle. Rien n'est proposé par défaut. */
function Targets({
  onSaved,
  onHistory,
}: {
  onSaved: () => void;
  onHistory: (q: QcSubject) => void;
}): ReactNode {
  const live = useLive(
    useCallback(async () => {
      const [q, x] = await Promise.all([
        api<{ targets: Target[] }>("/api/lab/qc/targets"),
        api<{ tests: TestRow[] }>("/api/lab/tests"),
      ]);
      return { targets: q.targets, tests: x.tests.filter((y) => y.valueKind === "numeric") };
    }, []),
  );
  const [f, setF] = useState(EMPTY);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState<unknown>(null);
  const mean = decimal(f.mean);
  const sd = decimal(f.sd);
  const put = async (body: object, message: string): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      await api("/api/lab/qc/targets", { method: "PUT", body });
      setNotice(message);
      await live.reload();
      onSaved();
    } catch (e) {
      setError(e);
    }
  };
  const save = async (): Promise<void> => {
    const old = live.data?.targets.find(
      (x) => x.testCode === f.testCode && x.level === f.level.trim(),
    );
    if (old?.active && !(await confirmAction(t("qc.target.replace", { level: old.level })))) return;
    await put(
      { testCode: f.testCode, level: f.level.trim(), lot: f.lot.trim(), mean, sd, setOn: today() },
      t("qc.target.saved"),
    );
  };
  const toggle = async (x: Target): Promise<void> => {
    if (x.active && !(await confirmAction(t("qc.target.retireAsk", { level: x.level })))) return;
    await put(
      {
        testCode: x.testCode,
        level: x.level,
        lot: x.lot ?? "",
        mean: x.mean,
        sd: x.sd,
        setOn: x.setOn,
        active: !x.active,
      },
      t(x.active ? "qc.target.retired" : "qc.target.restored"),
    );
  };
  const field = (k: keyof typeof EMPTY, text: string, numeric = false): ReactNode => (
    <label>
      {text}
      <input
        value={f[k]}
        maxLength={k === "level" ? 20 : 60}
        inputMode={numeric ? "decimal" : "text"}
        onChange={(e) => setF({ ...f, [k]: e.target.value })}
        data-target={k}
      />
    </label>
  );
  return (
    <div className="card form" data-qc-targets>
      <h2>{t("qc.targets")}</h2>
      <Callout>{t("qc.targets.help")}</Callout>
      <Notice>{notice}</Notice>
      <div className="fields">
        <label>
          {t("qc.test")}
          <select
            value={f.testCode}
            onChange={(e) => setF({ ...f, testCode: e.target.value })}
            data-target="testCode"
          >
            <option value="">—</option>
            {live.data?.tests.map((x) => (
              <option key={x.code} value={x.code}>
                {label(x.labelFr, x.labelAr)} ({x.code})
              </option>
            ))}
          </select>
        </label>
        {field("level", t("qc.level"))}
        {field("lot", t("qc.lot"))}
        {field("mean", t("qc.mean"), true)}
        {field("sd", t("qc.sd"), true)}
      </div>
      <ErrorBox error={error ?? live.error} />
      <div className="actions">
        <Btn
          className="primary"
          why={
            !f.testCode || !f.level.trim()
              ? t("why.qcTarget")
              : f.mean.trim() === "" || Number.isNaN(mean) || !(sd > 0)
                ? t("why.qcNumbers")
                : null
          }
          onClick={() => void save()}
          data-target-save
        >
          {t("qc.target.save")}
        </Btn>
      </div>
      {live.data && live.data.targets.length > 0 && (
        <ScrollTable name={t("qc.targets")}>
          <table className="table">
            <thead>
              <tr>
                <th>{t("qc.test")}</th>
                <th>{t("qc.level")}</th>
                <th>{t("qc.lot")}</th>
                <th className="num">{t("qc.mean")}</th>
                <th className="num">{t("qc.sd")}</th>
                <th>{t("qc.setOn")}</th>
                <th>{t("common.status")}</th>
              </tr>
            </thead>
            <tbody>
              {live.data.targets.map((x) => (
                <tr key={`${x.testCode}|${x.level}`} data-target-row={`${x.testCode}|${x.level}`}>
                  <td>{label(x.labelFr, x.labelAr)}</td>
                  <td>{x.level}</td>
                  <td>{x.lot ?? "—"}</td>
                  <td className="num">
                    <bdi dir="ltr">
                      {x.mean} {x.unit}
                    </bdi>
                  </td>
                  <td className="num">{x.sd}</td>
                  <td className="nowrap">{showDate(x.setOn)}</td>
                  <td>
                    {!x.active && <button onClick={() => onHistory(x)}>{t("qc.open")}</button>}
                    <button onClick={() => void toggle(x)}>
                      {t(x.active ? "qc.target.retire" : "qc.target.restore")}
                    </button>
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
