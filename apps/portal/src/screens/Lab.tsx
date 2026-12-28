import { useCallback, useState, type ReactNode } from "react";
import { api, type Me } from "../api.ts";
import { Notifications } from "./Doctor.tsx";
import { LabAnalyzers } from "./LabAnalyzers.tsx";
import { LabQuality, QcAlert, loadQc, type QcStatus } from "./LabQuality.tsx";
import { LabReports, LabSettings } from "./LabReports.tsx";
import { label, t } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import {
  Allergies,
  Btn,
  Empty,
  Callout,
  ErrorBox,
  Lane,
  Notice,
  PageHead,
  SearchBox,
  Skeleton,
  Tabs,
  decimal,
  useDraft,
  useLive,
  Deceased,
} from "../ui.tsx";
import { EquipmentAlert } from "./EquipmentFaults.tsx";

interface Patient {
  name: string;
  identifier: string;
  deceasedAt?: string | null;
  birthDate: string | null;
}
interface RequestTest {
  id: number;
  testCode: string | null;
  labelFr: string | null;
  specimenType: string | null;
  specimenId: string | null;
}
interface LabRequest {
  id: string;
  number: string;
  status: string;
  patient: Patient | null;
  allergies?: { label: string }[];
  tests: RequestTest[];
}
interface SpecimenTest {
  testCode: string;
  labelFr: string;
  labelAr: string;
  unit: string | null;
  valueKind: string;
  value: number | string | null;
  flag: string | null;
  resultStatus: string | null;
}
interface Specimen {
  id: string;
  number: string;
  status: string;
  specimenType: string;
  requestNumber: string;
  patient: Patient | null;
  allergies?: { label: string }[];
  tests: SpecimenTest[];
}

const FLAG_CLASS: Record<string, string> = {
  critical_low: "flag critical",
  critical_high: "flag critical",
  low: "flag abnormal",
  high: "flag abnormal",
  normal: "flag ok",
  none: "flag",
};

const TABS = ["work", "reports", "qc", "analyzers", "settings"] as const;

export function Lab({ me }: { me: Me }): ReactNode {
  const [tab, setTab] = useState<(typeof TABS)[number]>("work");
  return (
    <section>
      <PageHead title={t("lab.title")} />
      <Tabs
        name={t("lab.title")}
        tabs={TABS.filter((x) => x !== "settings" || me.permissions.includes("lab:configure"))}
        current={tab}
        onPick={setTab}
        label={(x) => t(`lab.tab.${x}`)}
      />
      <div className="stack">
        <Notifications />
        <EquipmentAlert department="LAB" />
        {tab === "work" && <Work me={me} />}
        {tab === "reports" && <LabReports />}
        {tab === "qc" && <LabQuality me={me} />}
        {tab === "analyzers" && <LabAnalyzers me={me} />}
        {tab === "settings" && <LabSettings />}
      </div>
    </section>
  );
}

function Work({ me }: { me: Me }): ReactNode {
  const [filter, setFilter] = useState("");
  const [notice, setNotice] = useState("");
  const live = useLive(
    useCallback(async () => {
      const [r, s] = await Promise.all([
        api<{ requests: LabRequest[]; truncated: boolean }>("/api/lab/requests"),
        api<{ specimens: Specimen[]; truncated: boolean }>("/api/lab/specimens"),
      ]);
      return {
        requests: r.requests,
        specimens: s.specimens,
        truncated: r.truncated || s.truncated,
      };
    }, []),
    5000,
  );
  // Le contrôle qualité informe : s'il ne se charge pas, le travail continue.
  const qc = useLive(loadQc, 60_000).data ?? [];
  const done = (message?: string): void => {
    if (message) setNotice(message);
    void live.reload();
  };
  const needle = filter.trim().toLowerCase();
  const found = (...parts: (string | undefined)[]): boolean =>
    parts.join(" ").toLowerCase().includes(needle);

  const toCollect = (live.data?.requests ?? []).filter(
    (r) =>
      r.status !== "completed" &&
      r.status !== "cancelled" &&
      r.tests.some((x) => x.specimenId === null) &&
      found(r.number, r.patient?.name, r.patient?.identifier),
  );
  const specimens = (live.data?.specimens ?? []).filter((s) =>
    found(s.number, s.requestNumber, s.patient?.name, s.patient?.identifier),
  );
  const toReceive = specimens.filter((s) => s.status === "collected");
  // Liste de travail : les échantillons dont tous les résultats sont validés sortent de la liste.
  const toAnalyse = specimens.filter(
    (s) => s.status === "received" && s.tests.some((x) => x.resultStatus !== "validated"),
  );
  const none = (text: string): ReactNode => (
    <Empty icon="lab">{needle ? t("common.noMatch", { q: filter.trim() }) : text}</Empty>
  );

  return (
    <>
      <SearchBox
        type="search"
        aria-label={t("lab.filter")}
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      <ErrorBox error={live.error} />
      <Notice>{notice}</Notice>
      {!live.data && !live.error && <Skeleton />}
      {live.data?.truncated && <Callout tone="warn">{t("common.truncated")}</Callout>}
      {live.data && (
        <div className="lanes">
          <Lane title={t("lab.toCollect")} count={toCollect.length}>
            {toCollect.length === 0 && none(t("lab.emptyCollect"))}
            {toCollect.length > 0 && <p className="muted">{t("lab.scanPatient.hint")}</p>}
            {toCollect.map((r) => (
              <CollectCard key={r.id} request={r} onDone={done} />
            ))}
          </Lane>
          <Lane title={t("lab.lane.receive")} count={toReceive.length}>
            {toReceive.length === 0 && none(t("lab.lane.receiveEmpty"))}
            {toReceive.map((s) => (
              <SpecimenCard key={s.id} specimen={s} me={me} qc={qc} onDone={done} />
            ))}
          </Lane>
          <Lane title={t("lab.lane.results")} count={toAnalyse.length}>
            {toAnalyse.length === 0 && none(t("lab.emptySpecimens"))}
            {toAnalyse.map((s) => (
              <SpecimenCard key={s.id} specimen={s} me={me} qc={qc} onDone={done} />
            ))}
          </Lane>
        </div>
      )}
    </>
  );
}

async function openLabel(specimenId: string): Promise<void> {
  const { html } = await api<{ html: string }>(`/api/lab/specimens/${specimenId}/label`);
  window.open(URL.createObjectURL(new Blob([html], { type: "text/html" })), "_blank");
}

function CollectCard({
  request,
  onDone,
}: {
  request: LabRequest;
  onDone: (message: string) => void;
}): ReactNode {
  const waiting = request.tests.filter((x) => x.specimenId === null);
  const types = [...new Set(waiting.flatMap((x) => (x.specimenType ? [x.specimenType] : [])))];
  const [type, setType] = useState(types[0] ?? "");
  const [scan, setScan] = useState("");
  const [error, setError] = useState<unknown>(null);

  const collect = async (): Promise<void> => {
    setError(null);
    try {
      const sp = await api<{ id: string; number: string }>(
        `/api/lab/requests/${request.id}/collect`,
        {
          method: "POST",
          body: { patientScan: scan.trim(), specimenType: type },
        },
      );
      setScan("");
      onDone(t("lab.collected", { number: sp.number }));
      await openLabel(sp.id);
    } catch (e) {
      setError(e);
    }
  };

  return (
    <article className="card" data-request={request.number}>
      <div className="card-head">
        <h3>{request.patient?.name}</h3>
        <Deceased at={request.patient?.deceasedAt} />
        <span className="muted code">{request.patient?.identifier}</span>
      </div>
      <Allergies list={request.allergies} />
      <p className="muted">{t("lab.request", { number: request.number })}</p>
      <ul className="chips">
        {waiting.map((x) => (
          <li key={x.id} className="chip">
            {x.testCode ? (
              (x.labelFr ?? x.testCode)
            ) : (
              <span className="warn">{t("lab.notConfigured")}</span>
            )}
          </li>
        ))}
      </ul>
      {types.length > 0 && (
        <>
          <label>
            {t("lab.specimenType")}
            <select value={type} onChange={(e) => setType(e.target.value)}>
              {types.map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("lab.scanPatient")}
            <input
              value={scan}
              onChange={(e) => setScan(e.target.value)}
              placeholder="CHU1.000001.00"
              autoComplete="off"
            />
          </label>
          <ErrorBox error={error} />
          <Btn
            className="primary"
            why={!scan.trim() || !type ? t("why.collect") : null}
            onClick={() => void collect()}
          >
            {t("lab.collect")}
          </Btn>
        </>
      )}
    </article>
  );
}

/** Où en est l'échantillon, de la réception à la validation par le biologiste. */
function Steps({ now }: { now: 1 | 2 | 3 | 4 }): ReactNode {
  return (
    <p className="steps">
      <span aria-hidden="true">
        {[1, 2, 3, 4].map((n) => (
          <i key={n} className={n < now ? "past" : n === now ? "now" : undefined} />
        ))}
      </span>
      <small>{t("lab.step", { n: now, what: t(`lab.step.${now}`) })}</small>
    </p>
  );
}

function SpecimenCard({
  specimen,
  me,
  qc,
  onDone,
}: {
  specimen: Specimen;
  me: Me;
  qc: QcStatus[];
  onDone: (message?: string) => void;
}): ReactNode {
  const [scan, setScan] = useState("");
  const [reason, setReason] = useState("");
  const [draft, setDraft] = useDraft<Record<string, string>>(`lab:${specimen.id}`);
  const values = draft ?? {};
  const setValues = (next: Record<string, string>): void =>
    setDraft(Object.values(next).some(Boolean) ? next : null);
  const [error, setError] = useState<unknown>(null);
  const can = (p: string): boolean => me.permissions.includes(p);

  const run = async (fn: () => Promise<unknown>, message?: string): Promise<void> => {
    setError(null);
    try {
      await fn();
      onDone(message);
    } catch (e) {
      setError(e);
    }
  };
  const results = specimen.tests.map((x) => x.resultStatus);
  const allEntered = results.every((s) => s !== null);
  const toTech = allEntered && results.some((s) => s === "entered");
  const toBio = results.some((s) => s === "tech_validated");

  return (
    <article className="card" data-specimen={specimen.number}>
      <div className="card-head">
        <h3>{specimen.patient?.name}</h3>
        <Deceased at={specimen.patient?.deceasedAt} />
        <span className="badge">{t(`lab.status.${specimen.status}`)}</span>
        <span className="muted code">{specimen.patient?.identifier}</span>
      </div>
      <Allergies list={specimen.allergies} />
      <div className="item">
        <p className="grow">
          <strong className="code">{specimen.number}</strong>
          <br />
          <span className="muted">
            {specimen.specimenType} · {specimen.requestNumber}
          </span>
        </p>
        <button className="ghost" onClick={() => void openLabel(specimen.id).catch(setError)}>
          <Icon name="print" size={18} />
          {t("lab.label")}
        </button>
      </div>
      <Steps now={specimen.status === "collected" ? 1 : toBio ? 4 : toTech ? 3 : 2} />

      {specimen.status === "collected" && (
        <div className="form">
          <label>
            {t("lab.scanSpecimen")}
            <input
              value={scan}
              onChange={(e) => setScan(e.target.value)}
              placeholder="SP1.S-000001.00"
              autoComplete="off"
            />
          </label>
          <Btn
            className="primary"
            why={!scan.trim() ? t("why.scanSpecimen") : null}
            onClick={() =>
              void run(() =>
                api("/api/lab/specimens/receive", { method: "POST", body: { scan: scan.trim() } }),
              )
            }
          >
            {t("lab.receive")}
          </Btn>
          <hr />
          <label>
            {t("lab.rejectReason")}
            <input value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <Btn
            className="quiet-danger"
            why={reason.trim().length < 5 ? t("why.reason", { n: 5 }) : null}
            onClick={() =>
              void run(
                () =>
                  api(`/api/lab/specimens/${specimen.id}/reject`, {
                    method: "POST",
                    body: { reason },
                  }),
                t("lab.rejected"),
              )
            }
          >
            {t("lab.reject")}
          </Btn>
        </div>
      )}

      {specimen.status === "received" && (
        <div className="form">
          {specimen.tests.map((x) => {
            const locked = x.resultStatus !== null && x.resultStatus !== "entered";
            return (
              <div key={x.testCode} className="result" data-test={x.testCode}>
                <p className="item">
                  <strong>{label(x.labelFr, x.labelAr)}</strong>
                  {x.resultStatus !== "validated" && <QcAlert qc={qc} testCode={x.testCode} />}
                </p>
                {x.value !== null && (
                  <span className="item">
                    <span>
                      <b className="reading">{x.value}</b> <span className="muted">{x.unit}</span>
                    </span>
                    <span className={FLAG_CLASS[x.flag ?? "none"]}>
                      {t(`lab.flag.${x.flag ?? "none"}`)}
                    </span>
                    <span className="muted">
                      {x.resultStatus ? t(`lab.resultStatus.${x.resultStatus}`) : ""}
                    </span>
                  </span>
                )}
                {!locked && can("lab:write") && (
                  <div className="inline">
                    <input
                      aria-label={`${t("lab.result")} ${x.testCode}`}
                      inputMode={x.valueKind === "text" ? "text" : "decimal"}
                      placeholder={x.unit ?? undefined}
                      value={values[x.testCode] ?? ""}
                      onChange={(e) => setValues({ ...values, [x.testCode]: e.target.value })}
                    />
                    <Btn
                      why={
                        x.valueKind === "text"
                          ? (values[x.testCode] ?? "").trim()
                            ? null
                            : t("why.fields")
                          : Number.isNaN(decimal(values[x.testCode] ?? ""))
                            ? t("why.number")
                            : null
                      }
                      onClick={() =>
                        void run(async () => {
                          const raw = values[x.testCode] ?? "";
                          await api(`/api/lab/specimens/${specimen.id}/results`, {
                            method: "POST",
                            body:
                              x.valueKind === "text"
                                ? { testCode: x.testCode, text: raw }
                                : { testCode: x.testCode, value: decimal(raw) },
                          });
                          setValues({ ...values, [x.testCode]: "" });
                        })
                      }
                    >
                      {t("lab.saveResult")}
                    </Btn>
                  </div>
                )}
              </div>
            );
          })}
          {toTech && can("lab:validate-tech") && (
            <button
              className="primary"
              onClick={() =>
                void run(() =>
                  api(`/api/lab/specimens/${specimen.id}/validate-technical`, { method: "POST" }),
                )
              }
            >
              {t("lab.validateTech")}
            </button>
          )}
          {toBio && can("lab:validate-bio") && (
            <button
              className="primary"
              onClick={() =>
                void run(() =>
                  api(`/api/lab/specimens/${specimen.id}/validate-biological`, { method: "POST" }),
                )
              }
            >
              {t("lab.validateBio")}
            </button>
          )}
        </div>
      )}
      <ErrorBox error={error} />
    </article>
  );
}
