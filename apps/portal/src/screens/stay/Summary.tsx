import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, can } from "../../api.ts";
import { localStamp, printHtml, useRun } from "../../inpatient.tsx";
import { label, t } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";
import {
  Btn,
  confirmAction,
  Empty,
  ErrorBox,
  Notice,
  SearchBox,
  Skeleton,
  useDraft,
  useLive,
} from "../../ui.tsx";

export interface Diagnosis {
  code: string;
  labelFr: string;
  labelAr: string;
}
const FIELDS = ["reason", "course", "conditionAtExit", "treatmentAtExit", "followUp"] as const;
const OUTCOMES = ["home", "transfer", "against_advice", "death"] as const;
type Texts = Record<(typeof FIELDS)[number], string>;
interface Content extends Texts {
  diagnoses: Diagnosis[];
  outcome: string | null;
}
interface Saved extends Content {
  status: "draft" | "signed";
  version: number;
  signedBy: string | null;
  signedAt: string | null;
}
const EMPTY: Content = {
  reason: "",
  course: "",
  conditionAtExit: "",
  treatmentAtExit: "",
  followUp: "",
  diagnoses: [],
  outcome: null,
};

/** Compte rendu d'hospitalisation : brouillon du médecin, puis version signée, imprimable et définitive. */
export function Summary({ stayId }: { stayId: string }): ReactNode {
  const live = useLive(
    useCallback(
      async () => (await api<{ summary: Saved | null }>(`/api/stays/${stayId}/summary`)).summary,
      [stayId],
    ),
  );
  const [draft, setDraft] = useDraft<Content>(`compte-rendu:${stayId}`);
  const { error, notice, run } = useRun(live.reload);
  const saved = live.data;
  if (!live.at) return live.error ? <ErrorBox error={live.error} /> : <Skeleton />;
  const write = can("inpatient:prescribe") && saved?.status !== "signed";
  if (!write && !saved) return <Empty>{t("stay.summary.none")}</Empty>;
  const c = draft ?? saved ?? EMPTY;
  const set = (patch: Partial<Content>): void => {
    const { reason, course, conditionAtExit, treatmentAtExit, followUp, diagnoses, outcome } = c;
    setDraft({
      reason,
      course,
      conditionAtExit,
      treatmentAtExit,
      followUp,
      diagnoses,
      outcome,
      ...patch,
    });
  };
  const url = `/api/stays/${stayId}/summary`;
  const save = async (): Promise<Saved> => {
    const { diagnoses, outcome, ...rest } = c;
    const r = await api<Saved>(url, {
      method: "PUT",
      body: {
        version: saved?.version ?? 0,
        ...Object.fromEntries(FIELDS.map((k) => [k, rest[k]])),
        diagnosisCodes: diagnoses.map((d) => d.code),
        ...(outcome ? { outcome } : {}),
      },
    });
    setDraft(null);
    return r;
  };
  if (!write && saved)
    return (
      <div className="stack" data-summary={saved.status}>
        <p className="row-flags">
          <span className="badge">{t(`stay.summary.status.${saved.status}`)}</span>
          {saved.signedAt && (
            <span className="muted">
              {saved.signedBy} · {localStamp(saved.signedAt)}
            </span>
          )}
        </p>
        {FIELDS.map((k) => (
          <div key={k}>
            <h3>{t(`stay.summary.${k}`)}</h3>
            <p dir="auto" className="prose">
              {saved[k] || "—"}
            </p>
          </div>
        ))}
        <h3>{t("consult.diagnoses")}</h3>
        <ul className="plain">
          {saved.diagnoses.map((d) => (
            <li key={d.code}>
              <span className="code">{d.code}</span> {label(d.labelFr, d.labelAr)}
            </li>
          ))}
        </ul>
        {saved.outcome && (
          <p>
            {t("stay.summary.outcome")} :{" "}
            <strong>{t(`stay.summary.outcome.${saved.outcome}`)}</strong>
          </p>
        )}
        <ErrorBox error={error} />
        {saved.status === "signed" && (
          <div className="actions">
            <button data-print-summary onClick={() => void run(() => printHtml(`${url}/print`))}>
              <Icon name="print" size={18} />
              {t("stay.print")}
            </button>
          </div>
        )}
      </div>
    );
  return (
    <div className="form" data-summary="draft">
      {FIELDS.map((k) => (
        <label key={k}>
          {t(`stay.summary.${k}`)}
          <textarea
            rows={k === "course" ? 5 : 2}
            value={c[k]}
            data-summary-field={k}
            onChange={(e) => set({ [k]: e.target.value })}
          />
        </label>
      ))}
      <Diagnoses list={c.diagnoses} onChange={(diagnoses) => set({ diagnoses })} />
      <label>
        {t("stay.summary.outcome")}
        <select value={c.outcome ?? ""} onChange={(e) => set({ outcome: e.target.value || null })}>
          <option value="">{t("plan.choose")}</option>
          {OUTCOMES.map((o) => (
            <option key={o} value={o}>
              {t(`stay.summary.outcome.${o}`)}
            </option>
          ))}
        </select>
      </label>
      <ErrorBox error={error ?? live.error} />
      <Notice>{notice}</Notice>
      <div className="actions">
        <Btn
          why={!draft ? t("why.nothingChanged") : null}
          data-save-summary
          onClick={() =>
            void run(async () => {
              await save();
              return t("stay.summary.saved");
            })
          }
        >
          {t("stay.summary.save")}
        </Btn>
        <Btn
          className="primary"
          data-sign-summary
          why={
            !c.course.trim() || !c.conditionAtExit.trim() || !c.outcome || c.diagnoses.length === 0
              ? t("stay.summary.why")
              : null
          }
          onClick={() =>
            void run(async () => {
              if (!(await confirmAction(t("stay.summary.confirm"), t("stay.summary.sign"))))
                return undefined;
              const version = draft ? (await save()).version : (saved?.version ?? 0);
              await api(`${url}/sign`, { method: "POST", body: { version } });
              return t("stay.summary.signed");
            })
          }
        >
          {t("stay.summary.sign")}
        </Btn>
      </div>
    </div>
  );
}

/** Choix de codes CIM-10 dans le catalogue du CHU. */
export function Diagnoses({
  list,
  onChange,
  title = t("consult.diagnoses"),
}: {
  title?: string;
  list: Diagnosis[];
  onChange: (d: Diagnosis[]) => void;
}): ReactNode {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Diagnosis[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) {
      setHits([]);
      return;
    }
    const timer = setTimeout(() => {
      api<{ diagnoses: Diagnosis[] }>(`/api/catalog/diagnoses?q=${encodeURIComponent(q.trim())}`)
        .then((r) => setHits(r.diagnoses))
        .catch(() => setHits([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [q]);
  return (
    <div className="stack">
      <h3>{title}</h3>
      <ul className="plain">
        {list.map((d) => (
          <li key={d.code} className="item">
            <strong className="code">{d.code}</strong>
            <span className="grow">{label(d.labelFr, d.labelAr)}</span>
            <button
              className="ghost"
              onClick={() => onChange(list.filter((x) => x.code !== d.code))}
            >
              {t("common.remove")}
            </button>
          </li>
        ))}
      </ul>
      <SearchBox
        aria-label={t("consult.diagnosis.search")}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <ul className="list">
        {hits
          .filter((h) => !list.some((x) => x.code === h.code))
          .map((h) => (
            <li key={h.code}>
              <button
                className="row"
                data-diagnosis={h.code}
                onClick={() => {
                  onChange([...list, h]);
                  setQ("");
                }}
              >
                <strong>{h.code}</strong> {label(h.labelFr, h.labelAr)}
              </button>
            </li>
          ))}
      </ul>
    </div>
  );
}
