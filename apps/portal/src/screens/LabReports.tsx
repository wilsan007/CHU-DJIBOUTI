import { useCallback, useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { PatientSearch, showTime } from "../care.tsx";
import { t } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import { PrintDialog } from "../Print.tsx";
import { Btn, Callout, Empty, ErrorBox, Notice, Skeleton, useLive, useLiveFor } from "../ui.tsx";

interface Done {
  id: string;
  number: string;
  createdAt: string;
  prescriber: { id: string; name: string | null };
  patient: { name: string; identifier: string } | null;
  tests: {
    id: number;
    testCode: string | null;
    labelFr: string | null;
    resultStatus: string | null;
  }[];
}

/** Bouton d'impression du compte rendu d'une demande : au laboratoire comme chez le prescripteur. */
export function ReportButton({
  requestId,
  number,
}: {
  requestId: string;
  number: string;
}): ReactNode {
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const open = async (): Promise<void> => {
    setError(null);
    try {
      setHtml((await api<{ html: string }>(`/api/lab/requests/${requestId}/report`)).html);
    } catch (e) {
      setError(e);
    }
  };
  return (
    <>
      <button onClick={() => void open()} data-lab-report={number}>
        <Icon name="print" size={18} />
        {t("lab.report.print", { number })}
      </button>
      <ErrorBox error={error} />
      {html !== null && (
        <PrintDialog title={t("lab.report")} html={html} onClose={() => setHtml(null)} />
      )}
    </>
  );
}

/** Demandes qui ont au moins un résultat validé : les dernières, ou celles d'un patient. */
export function LabReports(): ReactNode {
  const [patientId, setPatientId] = useState<string | null>(null);
  const live = useLiveFor(
    useCallback(
      async () =>
        (
          await api<{ requests: Done[] }>(
            `/api/lab/requests${patientId ? `?patientId=${patientId}` : ""}`,
          )
        ).requests
          .filter((r) => r.tests.some((x) => x.resultStatus === "validated"))
          .reverse(),
      [patientId],
    ),
    30_000,
  );
  return (
    <div className="stack">
      <PatientSearch label={t("lab.report.search")} onPick={setPatientId} />
      {patientId ? (
        <button className="ghost" onClick={() => setPatientId(null)}>
          {t("lab.report.recent")}
        </button>
      ) : (
        <p className="muted">{t("lab.report.recentHelp")}</p>
      )}
      <ErrorBox error={live.error} />
      {!live.data && !live.error && <Skeleton />}
      {live.data?.length === 0 && (
        <div className="card">
          <Empty icon="lab">{t("lab.report.none")}</Empty>
        </div>
      )}
      <ul className="plain stack">
        {live.data?.map((r) => {
          const ready = r.tests.filter((x) => x.resultStatus === "validated").length;
          return (
            <li key={r.id} className="card" data-report-row={r.number}>
              <p className="item">
                <span className="code">{r.number}</span>
                <strong className="grow">
                  {r.patient?.name} <span className="muted code">{r.patient?.identifier}</span>
                </strong>
                <span className={ready < r.tests.length ? "flag abnormal" : "flag ok"}>
                  {t("lab.report.ready", { n: ready, total: r.tests.length })}
                </span>
              </p>
              <p className="muted">
                {showTime(r.createdAt)} · {r.prescriber.name ?? r.prescriber.id} ·{" "}
                {r.tests.map((x) => x.labelFr ?? x.testCode).join(", ")}
              </p>
              <div className="actions">
                <ReportButton requestId={r.id} number={r.number} />
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

interface Settings {
  criticalAckMinutes: number;
  escalationUser: string;
  escalationReady: boolean;
  candidates: { id: string; username: string }[];
}

/** Alerte des valeurs critiques : délai d'accusé de réception et personne prévenue ensuite. */
export function LabSettings(): ReactNode {
  const live = useLive(useCallback(() => api<Settings>("/api/lab/settings"), []));
  const [draft, setDraft] = useState<{ minutes: string; user: string } | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState<unknown>(null);
  const s = live.data;
  if (!s) return live.error ? <ErrorBox error={live.error} /> : <Skeleton />;
  const known = s.candidates.some((c) => c.id === s.escalationUser);
  const now = draft ?? {
    minutes: String(s.criticalAckMinutes),
    user: known ? s.escalationUser : "",
  };
  const minutes = Number(now.minutes);
  const save = async (): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      await api("/api/lab/settings", {
        method: "PUT",
        body: { criticalAckMinutes: minutes, escalationUser: now.user },
      });
      await live.reload();
      setDraft(null);
      setNotice(t("lab.settings.saved"));
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="card form" data-lab-settings>
      <h2>{t("lab.settings.title")}</h2>
      <p className="muted">{t("lab.settings.help")}</p>
      {!s.escalationReady && (
        <Callout tone="warn">
          {t(s.escalationUser ? "lab.settings.gone" : "lab.settings.nobody")}
        </Callout>
      )}
      <Notice>{notice}</Notice>
      <div className="fields">
        <label>
          {t("lab.settings.minutes")}
          <input
            inputMode="numeric"
            value={now.minutes}
            onChange={(e) => setDraft({ ...now, minutes: e.target.value.replace(/\D/g, "") })}
            data-ack-minutes
          />
        </label>
        <label>
          {t("lab.settings.user")}
          <select
            value={now.user}
            onChange={(e) => setDraft({ ...now, user: e.target.value })}
            data-escalation-user
          >
            <option value="">{t("lab.settings.noUser")}</option>
            {s.candidates.map((c) => (
              <option key={c.id} value={c.id}>
                {c.username}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="muted">{t("lab.settings.who")}</p>
      <ErrorBox error={error} />
      <div className="actions">
        <Btn
          className="primary"
          why={
            minutes < 1 || minutes > 1440
              ? t("why.minutes")
              : draft === null
                ? t("why.nothingChanged")
                : null
          }
          onClick={() => void save()}
          data-settings-save
        >
          {t("common.save")}
        </Btn>
      </div>
    </div>
  );
}
