import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, type Me, untilLoaded } from "../api.ts";
import { showTime } from "../care.tsx";
import { label, t } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import {
  Btn,
  Callout,
  Empty,
  ErrorBox,
  Notice,
  ScrollTable,
  Skeleton,
  useLive,
  useLiveFor,
} from "../ui.tsx";

/** Automates : ce qu'ils ont envoyé, ce qui a été refusé et pourquoi ; au biologiste, la correspondance des codes. */

interface Analyzer {
  analyzer: string;
  mappings: number;
  lastMessageAt: string | null;
  refusedThisWeek: number;
}
interface Message {
  id: number;
  specimen: string | null;
  accepted: number;
  rejected: { code: string; reason: string }[];
  receivedAt: string;
}
interface Mapping {
  analyzerCode: string;
  testCode: string;
}
interface TestRow {
  code: string;
  labelFr: string;
  labelAr: string;
  valueKind: string;
}

export function LabAnalyzers({ me }: { me: Me }): ReactNode {
  const configure = me.permissions.includes("lab:configure");
  const live = useLive(
    useCallback(
      async () => (await api<{ analyzers: Analyzer[] }>("/api/lab/analyzers")).analyzers,
      [],
    ),
    15_000,
  );
  const [picked, setPicked] = useState<string | null>(null);
  const [name, setName] = useState("");
  const list = live.data ?? [];
  const current = picked ?? list[0]?.analyzer ?? null;
  const bad = /[|/]/.test(name);
  return (
    <div className="stack">
      <ErrorBox error={live.error} />
      {!live.data && !live.error && <Skeleton />}
      <div className="card form">
        <h2>{t("analyzer.title")}</h2>
        {live.data && list.length === 0 && <Empty icon="lab">{t("analyzer.none")}</Empty>}
        {list.length > 0 && (
          <ScrollTable name={t("analyzer.title")}>
            <table className="table">
              <thead>
                <tr>
                  <th>{t("analyzer.name")}</th>
                  <th className="num">{t("analyzer.mapped")}</th>
                  <th>{t("analyzer.last")}</th>
                  <th className="num">{t("analyzer.refused")}</th>
                  <th>
                    <span className="visually-hidden">{t("analyzer.open")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.map((a) => (
                  <tr key={a.analyzer} data-analyzer={a.analyzer}>
                    <td className="code">{a.analyzer}</td>
                    <td className="num">{a.mappings}</td>
                    <td className="nowrap">
                      {a.lastMessageAt ? showTime(a.lastMessageAt) : t("analyzer.never")}
                    </td>
                    <td className="num">
                      <span className={a.refusedThisWeek > 0 ? "flag abnormal" : undefined}>
                        {a.refusedThisWeek}
                      </span>
                    </td>
                    <td>
                      <button
                        aria-pressed={a.analyzer === current}
                        aria-label={`${t("analyzer.open")} · ${a.analyzer}`}
                        onClick={() => setPicked(a.analyzer)}
                      >
                        {t("analyzer.open")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
        )}
        {configure && (
          <div className="inline">
            <input
              aria-label={t("analyzer.new")}
              placeholder={t("analyzer.new")}
              maxLength={60}
              value={name}
              onChange={(e) => setName(e.target.value)}
              data-analyzer-new
            />
            <Btn
              why={!name.trim() || bad ? t("why.analyzer") : null}
              onClick={() => {
                setPicked(name.trim());
                setName("");
              }}
            >
              {t("analyzer.add")}
            </Btn>
          </div>
        )}
      </div>
      {current && (
        <One
          key={current}
          analyzer={current}
          configure={configure}
          onSaved={() => void live.reload()}
        />
      )}
    </div>
  );
}

function One({
  analyzer,
  configure,
  onSaved,
}: {
  analyzer: string;
  configure: boolean;
  onSaved: () => void;
}): ReactNode {
  const url = `/api/lab/analyzers/${encodeURIComponent(analyzer)}`;
  const [rows, setRows] = useState<Mapping[] | null>(null);
  const [tests, setTests] = useState<TestRow[]>([]);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState<unknown>(null);
  const live = useLiveFor(
    useCallback(
      async () => (await api<{ messages: Message[] }>(`${url}/messages`)).messages,
      [url],
    ),
    15_000,
  );
  useEffect(() => {
    if (!configure) return;
    return untilLoaded(
      () =>
        Promise.all([
          api<{ mappings: Mapping[] }>(`${url}/mappings`),
          api<{ tests: TestRow[] }>("/api/lab/tests"),
        ]).then(([m, x]) => {
          setRows(m.mappings);
          // Un automate envoie des nombres : une analyse rendue en texte ne peut pas être reliée.
          setTests(x.tests.filter((y) => y.valueKind === "numeric"));
        }),
      setError,
    );
  }, [configure, url]);
  const set = (i: number, patch: Partial<Mapping>): void =>
    setRows((rows ?? []).map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const codes = (rows ?? []).map((r) => r.analyzerCode.trim());
  const save = async (): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      await api(`${url}/mappings`, { method: "PUT", body: { mappings: rows } });
      setNotice(t("analyzer.saved"));
      onSaved();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <>
      {configure && (
        <div className="card form" data-mappings>
          <h2>{t("analyzer.mappings", { name: analyzer })}</h2>
          <p className="muted">{t("analyzer.mappings.help")}</p>
          <Notice>{notice}</Notice>
          {!rows && !error && <Skeleton rows={3} />}
          {rows?.map((r, i) => (
            <div key={i} className="inline" data-mapping>
              <input
                aria-label={t("analyzer.code")}
                placeholder={t("analyzer.code")}
                maxLength={60}
                value={r.analyzerCode}
                onChange={(e) => set(i, { analyzerCode: e.target.value })}
              />
              <select
                aria-label={t("qc.test")}
                value={r.testCode}
                onChange={(e) => set(i, { testCode: e.target.value })}
              >
                <option value="">{t("qc.test")}</option>
                {tests.map((x) => (
                  <option key={x.code} value={x.code}>
                    {label(x.labelFr, x.labelAr)} ({x.code})
                  </option>
                ))}
              </select>
              <button
                className="icon-btn"
                aria-label={`${t("common.remove")} ${r.analyzerCode}`}
                onClick={() => setRows(rows.filter((_, j) => j !== i))}
              >
                <Icon name="close" size={18} />
              </button>
            </div>
          ))}
          <ErrorBox error={error} />
          {rows && (
            <div className="actions">
              <button
                onClick={() => setRows([...rows, { analyzerCode: "", testCode: "" }])}
                data-mapping-add
              >
                {t("analyzer.mapping.add")}
              </button>
              <Btn
                className="primary"
                why={
                  rows.some((r) => !r.analyzerCode.trim() || !r.testCode)
                    ? t("why.mapping")
                    : new Set(codes).size < codes.length
                      ? t("why.mappingTwice")
                      : null
                }
                onClick={() => void save()}
                data-mapping-save
              >
                {t("common.save")}
              </Btn>
            </div>
          )}
        </div>
      )}
      <div className="card" data-journal>
        <h2>{t("analyzer.journal", { name: analyzer })}</h2>
        <Callout>{t("analyzer.journal.help")}</Callout>
        <ErrorBox error={live.error} />
        {!live.data && !live.error && <Skeleton rows={3} />}
        {live.data?.length === 0 && <p className="muted">{t("analyzer.journal.none")}</p>}
        {live.data && live.data.length > 0 && (
          <ScrollTable name={t("analyzer.journal", { name: analyzer })}>
            <table className="table">
              <thead>
                <tr>
                  <th>{t("qc.when")}</th>
                  <th>{t("analyzer.specimen")}</th>
                  <th className="num">{t("analyzer.accepted")}</th>
                  <th>{t("analyzer.refusals")}</th>
                </tr>
              </thead>
              <tbody>
                {live.data.map((m) => (
                  <tr key={m.id}>
                    <td className="nowrap">{showTime(m.receivedAt)}</td>
                    <td className="code">{m.specimen ?? "—"}</td>
                    <td className="num">{m.accepted}</td>
                    <td>
                      {m.rejected.length === 0 && "—"}
                      {m.rejected.map((x, i) => (
                        <p key={i} className="item" data-refusal={x.code}>
                          {x.code && <span className="code">{x.code}</span>}
                          <span className="grow">{x.reason}</span>
                          {configure && rows && x.code && !codes.includes(x.code) && (
                            <button
                              onClick={() =>
                                setRows([...rows, { analyzerCode: x.code, testCode: "" }])
                              }
                            >
                              {t("analyzer.link")}
                            </button>
                          )}
                        </p>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
        )}
      </div>
    </>
  );
}
