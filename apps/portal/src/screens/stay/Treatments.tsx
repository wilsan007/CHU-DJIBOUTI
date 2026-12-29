import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, ApiError, can } from "../../api.ts";
import {
  DayPicker,
  isTime,
  localTime,
  parseTime,
  today,
  useRun,
  WithReason,
} from "../../inpatient.tsx";
import { PaperMark, usePaperMarks } from "../../downtime.tsx";
import { label, t } from "../../i18n.ts";
import {
  Btn,
  Empty,
  ErrorBox,
  Notice,
  SearchBox,
  Skeleton,
  Tabs,
  useDraft,
  useLive,
} from "../../ui.tsx";

interface Treatment {
  id: string;
  kind: "medication" | "care";
  label: string;
  dose: number | null;
  route: string | null;
  times: string[];
  asNeeded: boolean;
  instructions: string | null;
  prescribedBy: string | null;
  stoppedAt: string | null;
  stopReason: string | null;
}
interface Administration {
  id: string;
  outcome: "given" | "refused" | "withheld";
  doseGiven: number | null;
  reason: string | null;
  givenAt: string;
  stockMissing: number;
  by: string | null;
}
interface CareDay {
  doses: { order: Treatment; scheduledFor: string; administration: Administration | null }[];
  asNeeded: { order: Treatment; administrations: Administration[] }[];
}
interface Drug {
  code: string;
  dci: string;
  form: string;
  strength: string;
}
interface Alert {
  key: string;
  messageFr: string;
  messageAr: string;
}
const ROUTES = ["oral", "injectable", "cutaneous", "other"] as const;

const doseText = (o: Treatment): string =>
  o.kind === "care"
    ? t("stay.treat.care")
    : `${t("stay.treat.units", { n: o.dose ?? 0 })} · ${t(`stay.treat.route.${o.route}`)}`;

/** Prescriptions du séjour (médecin) et prises du jour (infirmier). */
export function Treatments({ stayId, open }: { stayId: string; open: boolean }): ReactNode {
  const [view, setView] = useState<"today" | "orders">(
    can("inpatient:prescribe") ? "orders" : "today",
  );
  return (
    <div className="stack">
      <Tabs
        name={t("stay.tab.treatments")}
        tabs={["orders", "today"] as const}
        current={view}
        onPick={setView}
        label={(x) => t(`stay.treat.view.${x}`)}
      />
      {view === "orders" ? (
        <Orders stayId={stayId} open={open} />
      ) : (
        <Doses stayId={stayId} open={open} />
      )}
    </div>
  );
}

function Orders({ stayId, open }: { stayId: string; open: boolean }): ReactNode {
  const live = useLive(
    useCallback(
      async () =>
        (await api<{ treatments: Treatment[] }>(`/api/stays/${stayId}/treatments`)).treatments,
      [stayId],
    ),
    15_000,
  );
  const { error, notice, run } = useRun(live.reload);
  const [draft, setDraft] = useDraft<PrescribeDraft>(`traitement:${stayId}`);
  const marks = usePaperMarks(stayId);
  const mayPrescribe = open && can("inpatient:prescribe");
  // Une saisie laissée en cours se retrouve ouverte.
  const [writing, setWriting] = useState(draft !== null);
  const active = live.data?.filter((o) => !o.stoppedAt) ?? [];
  const stopped = live.data?.filter((o) => o.stoppedAt) ?? [];
  return (
    <div className="stack" data-treatments>
      {mayPrescribe && !writing && (
        <div className="actions">
          <button className="primary" data-open-prescribe onClick={() => setWriting(true)}>
            {t("stay.treat.new")}
          </button>
        </div>
      )}
      {mayPrescribe && writing && (
        <Prescribe
          post={(body) => api(`/api/stays/${stayId}/treatments`, { method: "POST", body })}
          draft={draft}
          setDraft={setDraft}
          onDone={() => {
            setWriting(false);
            void run(() => Promise.resolve(t("stay.treat.done")));
          }}
          onCancel={() => {
            setDraft(null);
            setWriting(false);
          }}
        />
      )}
      <ErrorBox error={error ?? live.error} />
      <Notice>{notice}</Notice>
      {!live.data && !live.error && <Skeleton rows={3} />}
      {live.data?.length === 0 && <Empty icon="pharmacy">{t("stay.treat.empty")}</Empty>}
      {stopped.length > 0 && active.length === 0 && (
        <p className="muted">{t("stay.treat.noActive")}</p>
      )}
      {active.length > 0 && (
        <h3>
          {t("stay.treat.active")} <span className="badge">{active.length}</span>
        </h3>
      )}
      <ul className="plain">
        {active.map((o) => (
          <li key={o.id} className="item" data-treatment="active">
            <TreatmentText o={o} />
            <PaperMark mark={marks.get(o.id)} />
            {can("inpatient:prescribe") && (
              <WithReason
                danger
                action={t("stay.treat.stop")}
                onConfirm={(reason) =>
                  run(async () => {
                    await api(`/api/treatments/${o.id}/stop`, {
                      method: "POST",
                      body: { reason },
                    });
                    return t("stay.treat.stopDone");
                  })
                }
              />
            )}
          </li>
        ))}
      </ul>
      {stopped.length > 0 && (
        <details>
          <summary>{t("stay.treat.stoppedList", { n: stopped.length })}</summary>
          <ul className="plain">
            {stopped.map((o) => (
              <li key={o.id} className="item" data-treatment="stopped">
                <TreatmentText o={o} />
                <span className="badge">
                  {t("stay.treat.stopped", { reason: o.stopReason ?? "" })}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function TreatmentText({ o }: { o: Treatment }): ReactNode {
  return (
    <span className={o.stoppedAt ? "grow struck" : "grow"}>
      <strong dir="auto">{o.label}</strong>
      <br />
      <span className="muted">
        {doseText(o)} · {o.asNeeded ? t("stay.treat.asNeeded") : o.times.join(", ")}
      </span>
      {o.instructions && (
        <>
          <br />
          <span dir="auto">{o.instructions}</span>
        </>
      )}
      <br />
      <small className="muted">{t("stay.treat.by", { name: o.prescribedBy ?? "" })}</small>
    </span>
  );
}

export interface PrescribeDraft {
  kind: "medication" | "care";
  drug: Drug | null;
  care: string;
  dose: string;
  route: string;
  times: string;
  asNeeded: boolean;
  instructions: string;
}
const EMPTY: PrescribeDraft = {
  kind: "medication",
  drug: null,
  care: "",
  dose: "1",
  route: "oral",
  times: "",
  asNeeded: false,
  instructions: "",
};
/** « 8:00, 20h » → 08:00, 20:00. */
const parseTimes = (s: string): string[] =>
  s
    .split(/[\s,;]+/)
    .filter(Boolean)
    .map(parseTime);

/** `post` : où part la prescription. `blocked` : raison extérieure au formulaire (ligne de fiche papier incomplète). */
export function Prescribe({
  post,
  blocked,
  draft,
  setDraft,
  onDone,
  onCancel,
}: {
  post: (treatment: object) => Promise<unknown>;
  blocked?: string | null;
  draft: PrescribeDraft | null;
  setDraft: (d: PrescribeDraft | null) => void;
  onDone: () => void;
  onCancel: () => void;
}): ReactNode {
  const d = draft ?? EMPTY;
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Drug[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const { error, run } = useRun(onDone);
  const set = (patch: Partial<PrescribeDraft>): void => {
    setAlerts([]);
    setDraft({ ...d, ...patch });
  };
  useEffect(() => {
    if (q.trim().length < 2) {
      setHits([]);
      return;
    }
    const timer = setTimeout(() => {
      api<{ drugs: Drug[] }>(`/api/catalog/drugs?q=${encodeURIComponent(q.trim())}`)
        .then((r) => setHits(r.drugs))
        .catch(() => setHits([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [q]);

  const times = d.asNeeded ? [] : parseTimes(d.times);
  const why =
    d.kind === "medication" && !d.drug
      ? t("stay.treat.why.drug")
      : d.kind === "care" && d.care.trim().length < 3
        ? t("stay.treat.why.care")
        : d.kind === "medication" && !(Number(d.dose.replace(",", ".")) > 0)
          ? t("why.number")
          : !d.asNeeded && (times.length === 0 || times.some((x) => !isTime(x)))
            ? t("stay.treat.why.times")
            : alerts.some((a) => (reasons[a.key] ?? "").trim().length < 5)
              ? t("rx.alertNeedsReason")
              : null;
  const send = (): Promise<boolean> =>
    run(async () => {
      try {
        await post({
          kind: d.kind,
          times,
          asNeeded: d.asNeeded,
          ...(d.instructions.trim() ? { instructions: d.instructions.trim() } : {}),
          ...(d.kind === "medication"
            ? {
                drugCode: d.drug?.code,
                dose: Number(d.dose.replace(",", ".")),
                route: d.route,
                overrides: alerts.map((a) => ({
                  key: a.key,
                  justification: (reasons[a.key] ?? "").trim(),
                })),
              }
            : { label: d.care.trim() }),
        });
      } catch (e) {
        if (e instanceof ApiError && e.code === "alerts_require_justification")
          setAlerts((e.details as { alerts: Alert[] }).alerts);
        throw e;
      }
      setDraft(null);
    });

  return (
    <div className="block form" data-prescribe>
      <h3>{t("stay.treat.new")}</h3>
      <fieldset className="segmented">
        <legend className="visually-hidden">{t("stay.treat.new")}</legend>
        {(["medication", "care"] as const).map((k) => (
          <label key={k}>
            <input
              type="radio"
              name="treatment-kind"
              checked={d.kind === k}
              onChange={() => set({ kind: k })}
            />
            {t(`stay.treat.kind.${k}`)}
          </label>
        ))}
      </fieldset>
      {d.kind === "medication" ? (
        <>
          {d.drug ? (
            <p className="item" data-picked-drug={d.drug.code}>
              <strong className="grow">
                {d.drug.dci} {d.drug.strength} · {d.drug.form}
              </strong>
              <button className="ghost" onClick={() => set({ drug: null })}>
                {t("common.remove")}
              </button>
            </p>
          ) : (
            <div className="picker">
              <SearchBox
                aria-label={t("rx.drug.search")}
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
              <ul className="list">
                {hits.map((h) => (
                  <li key={h.code}>
                    <button
                      className="row"
                      data-drug={h.code}
                      onClick={() => {
                        set({ drug: h });
                        setQ("");
                      }}
                    >
                      {h.dci} {h.strength} <span className="muted">{h.form}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="care-grid">
            <label>
              {t("stay.treat.dose")}
              <input
                inputMode="decimal"
                value={d.dose}
                onChange={(e) => set({ dose: e.target.value })}
              />
            </label>
            <label>
              {t("stay.treat.route")}
              <select value={d.route} onChange={(e) => set({ route: e.target.value })}>
                {ROUTES.map((r) => (
                  <option key={r} value={r}>
                    {t(`stay.treat.route.${r}`)}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </>
      ) : (
        <label>
          {t("stay.treat.careLabel")}
          <input value={d.care} data-care onChange={(e) => set({ care: e.target.value })} />
        </label>
      )}
      <label className="checks">
        <input
          type="checkbox"
          checked={d.asNeeded}
          data-as-needed
          onChange={(e) => set({ asNeeded: e.target.checked })}
        />
        {t("stay.treat.asNeeded")}
      </label>
      {!d.asNeeded && (
        <label>
          {t("stay.treat.times")}
          <input
            value={d.times}
            placeholder="08:00, 14:00, 20:00"
            dir="ltr"
            data-times
            onChange={(e) => set({ times: e.target.value })}
          />
        </label>
      )}
      <label>
        {t("stay.treat.instructions")}
        <input value={d.instructions} onChange={(e) => set({ instructions: e.target.value })} />
      </label>
      {alerts.map((a) => (
        <div key={a.key} role="alert" className="warn" data-alert>
          <label>
            <strong>{label(a.messageFr, a.messageAr)}</strong>
            <textarea
              rows={2}
              aria-label={t("rx.justification")}
              value={reasons[a.key] ?? ""}
              onChange={(e) => setReasons({ ...reasons, [a.key]: e.target.value })}
            />
          </label>
        </div>
      ))}
      <ErrorBox error={error} />
      <div className="actions">
        <Btn
          className="primary"
          why={blocked ?? why}
          data-send-treatment
          onClick={() => void send()}
        >
          {t("stay.treat.sign")}
        </Btn>
        <button className="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}

/** Prises et soins du jour : chaque ligne est donnée, refusée ou non donnée, une seule fois. */
function Doses({ stayId, open }: { stayId: string; open: boolean }): ReactNode {
  const [date, setDate] = useState(today());
  const live = useLive(
    useCallback(() => api<CareDay>(`/api/stays/${stayId}/care?date=${date}`), [stayId, date]),
    15_000,
  );
  const { error, notice, run } = useRun(live.reload);
  const marks = usePaperMarks(stayId);
  const act = open && can("inpatient:administer") && date <= today();
  const record = (orderId: string, body: Record<string, unknown>): Promise<boolean> =>
    run(async () => {
      const a = await api<Administration>(`/api/treatments/${orderId}/administrations`, {
        method: "POST",
        body,
      });
      return a.stockMissing > 0
        ? t("stay.dose.missing", { n: a.stockMissing })
        : t("stay.dose.saved");
    });
  const buttons = (order: Treatment, scheduledFor?: string): ReactNode => {
    const base = scheduledFor ? { scheduledFor } : {};
    return (
      <div className="actions">
        <button
          className="primary"
          data-give
          onClick={() => void record(order.id, { ...base, outcome: "given" })}
        >
          {order.kind === "care" ? t("stay.dose.do") : t("stay.dose.give")}
        </button>
        <WithReason
          action={t("stay.dose.refused")}
          onConfirm={(reason) => record(order.id, { ...base, outcome: "refused", reason })}
        />
        {scheduledFor && (
          <WithReason
            action={t("stay.dose.withheld")}
            onConfirm={(reason) => record(order.id, { ...base, outcome: "withheld", reason })}
          />
        )}
      </div>
    );
  };
  const result = (a: Administration): ReactNode => (
    <span key={a.id} className="dose-done">
      <span className={a.outcome === "given" ? "flag ok" : "flag abnormal"}>
        {t(`stay.dose.outcome.${a.outcome}`)}
      </span>{" "}
      <span className="muted">
        {localTime(a.givenAt)} · {a.by}
        {a.reason ? ` · ${a.reason}` : ""}
      </span>
      <PaperMark mark={marks.get(a.id)} />
      {a.stockMissing > 0 && (
        <span className="flag critical">{t("stay.dose.missing", { n: a.stockMissing })}</span>
      )}
    </span>
  );
  const now = new Date().toISOString();
  return (
    <div className="stack" data-doses>
      <DayPicker date={date} onChange={setDate} />
      <ErrorBox error={error ?? live.error} />
      <Notice>{notice}</Notice>
      {!live.data && !live.error && <Skeleton rows={3} />}
      {live.data && live.data.doses.length + live.data.asNeeded.length === 0 && (
        <Empty icon="clock">{t("stay.dose.empty")}</Empty>
      )}
      <ul className="plain">
        {live.data?.doses.map((x) => (
          <li
            key={`${x.order.id}${x.scheduledFor}`}
            className="block"
            data-dose={x.administration?.outcome ?? "todo"}
          >
            <p className="row-top">
              <strong dir="auto">
                {localTime(x.scheduledFor)} · {x.order.label}
              </strong>
              {!x.administration && x.scheduledFor < now && (
                <span className="flag critical">{t("stay.dose.late")}</span>
              )}
            </p>
            <p className="muted">
              {doseText(x.order)}
              {x.order.instructions ? ` · ${x.order.instructions}` : ""}
            </p>
            {x.administration ? result(x.administration) : act && buttons(x.order, x.scheduledFor)}
          </li>
        ))}
        {live.data?.asNeeded.map((x) => (
          <li key={x.order.id} className="block" data-dose="as-needed">
            <p className="row-top">
              <strong dir="auto">{x.order.label}</strong>
              <span className="badge">{t("stay.treat.asNeeded")}</span>
            </p>
            <p className="muted">
              {doseText(x.order)}
              {x.order.instructions ? ` · ${x.order.instructions}` : ""}
            </p>
            {x.administrations.map(result)}
            {act && date === today() && !x.order.stoppedAt && buttons(x.order)}
          </li>
        ))}
      </ul>
    </div>
  );
}
