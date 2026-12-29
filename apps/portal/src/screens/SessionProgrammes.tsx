import { useCallback, useEffect, useState, type ReactNode } from "react";
import { shiftDay } from "../agenda.tsx";
import { api, can } from "../api.ts";
import { PatientSearch, showDate, showTime, todayLocal, VoidDialog } from "../care.tsx";
import { label, t } from "../i18n.ts";
import { IsolationFlags } from "../quality.tsx";
import {
  kg,
  KINDS,
  LogList,
  rhythm,
  SessionList,
  weekday,
  type Kind,
  type LogLine,
  type Programme,
  type Session,
  type Station,
} from "../sessions.tsx";
import {
  Capped,
  Btn,
  Callout,
  decimal,
  Empty,
  ErrorBox,
  Notice,
  PatientBand,
  Skeleton,
  Split,
  useDraft,
  useLive,
  useLiveFor,
} from "../ui.tsx";
import { badNumber, instant, Line } from "./SessionCard.tsx";

/** Programmes de séances : le médecin écrit le rythme, l'équipe place les séances et les demande à la caisse. */

interface Act {
  code: string;
  labelFr: string;
  labelAr: string | null;
  active: boolean;
}
type Row = Programme & { unitsLeft: number; awaiting: number };
type Detail = Row & {
  orders: {
    orderNumber: string;
    placedAt: string;
    emergency: boolean;
    quantity: number;
    used: number;
    left: number;
    awaiting: boolean;
    refunded: boolean;
  }[];
  sessions: Session[];
  log: LogLine[];
};

export function Programmes({
  stations,
  picked,
  onPick,
  onSession,
  onChanged,
}: {
  stations: Station[];
  picked: string | null;
  onPick: (id: string | null) => void;
  onSession: (id: string) => void;
  onChanged: () => Promise<void>;
}): ReactNode {
  const [status, setStatus] = useState<"active" | "ended">("active");
  const [notice, setNotice] = useState("");
  const live = useLiveFor(
    useCallback(
      async () =>
        (await api<{ programmes: Row[] }>(`/api/sessions/programmes?status=${status}`)).programmes,
      [status],
    ),
    15_000,
  );
  const changed = async (): Promise<void> => {
    await Promise.all([live.reload(), onChanged()]);
  };
  const pick = (id: string): void => {
    setNotice("");
    onPick(id);
  };
  return (
    <Split
      picked={picked}
      list={
        <>
          <h2>{t("ses.tab.programmes")}</h2>
          <div className="segmented" role="radiogroup" aria-label={t("common.status")}>
            {(["active", "ended"] as const).map((s) => (
              <label key={s}>
                <input
                  type="radio"
                  name="programme-status"
                  value={s}
                  checked={status === s}
                  onChange={() => {
                    onPick(null);
                    setStatus(s);
                  }}
                />
                {t(`ses.programmes.${s}`)}
              </label>
            ))}
          </div>
          <ErrorBox error={live.error} />
          <Capped list="programmes" count={live.data?.length} />
          {!live.data && !live.error && <Skeleton rows={4} />}
          {live.data?.length === 0 && (
            <Empty icon="sessions">
              {t(can("session:prescribe") ? "ses.programmes.none" : "ses.programmes.noneRead")}
            </Empty>
          )}
          <ul className="list">
            {live.data?.map((p) => (
              <li key={p.id} data-programme={p.number}>
                <button
                  className={picked === p.id ? "row active" : "row"}
                  aria-current={picked === p.id ? "true" : undefined}
                  onClick={() => pick(p.id)}
                >
                  <span className="row-top">
                    <strong>{p.patient?.name ?? "—"}</strong>
                    <span className="code">{p.number}</span>
                  </span>
                  <span className="muted">
                    {t(`ses.kind.${p.kind}`)} · {rhythm(p)}
                  </span>
                  <span className="row-flags">
                    {p.status === "active" && p.upcoming === 0 && (
                      <span className="flag abnormal">{t("ses.nothingPlanned")}</span>
                    )}
                    {p.nextAt && (
                      <span className="badge">{t("ses.next", { at: showTime(p.nextAt) })}</span>
                    )}
                    {p.status === "active" && (
                      <span className={p.unitsLeft > 0 ? "badge" : "flag abnormal"}>
                        {t("ses.paid.n", { n: p.unitsLeft })}
                      </span>
                    )}
                    {p.endedAt && <span className="muted">{showTime(p.endedAt)}</span>}
                    <IsolationFlags kinds={p.isolation} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      }
    >
      {picked === "new" ? (
        <ProgrammeForm
          stations={stations}
          onSaved={async (p) => {
            await changed();
            setStatus("active");
            onPick(p.id);
            setNotice(t("ses.programme.saved", { number: p.number }));
          }}
          onCancel={() => onPick(null)}
        />
      ) : picked ? (
        <ProgrammeCard
          key={picked}
          id={picked}
          stations={stations}
          notice={notice}
          onNotice={setNotice}
          onSession={onSession}
          onChanged={changed}
        />
      ) : (
        <Empty icon="sessions" big>
          {t("ses.programme.pick")}
        </Empty>
      )}
    </Split>
  );
}

/* ------------------------------------------------------------------ prescription */

interface Form {
  patient: { id: string; name: string } | null;
  kind: Kind;
  actCode: string;
  indication: string;
  weekdays: number[];
  everyWeeks: string;
  startTime: string;
  minutes: string;
  stationId: string;
  targetWeight: string;
  instructions: string;
  startsOn: string;
  reason: string;
}
const emptyForm = (): Form => ({
  patient: null,
  kind: "dialysis",
  actCode: "",
  indication: "",
  weekdays: [],
  everyWeeks: "1",
  startTime: "",
  minutes: "",
  stationId: "",
  targetWeight: "",
  instructions: "",
  startsOn: todayLocal(),
  reason: "",
});
const formOf = (p: Programme): Form => ({
  patient: p.patient ? { id: p.patient.id, name: p.patient.name } : null,
  kind: p.kind,
  actCode: p.act.code,
  indication: p.indication,
  weekdays: p.weekdays,
  everyWeeks: String(p.everyWeeks),
  startTime: p.startTime,
  minutes: String(p.durationMinutes),
  stationId: p.stationId ?? "",
  targetWeight: p.targetWeight === null ? "" : String(p.targetWeight),
  instructions: p.instructions ?? "",
  startsOn: p.startsOn,
  reason: "",
});

function ProgrammeForm({
  programme,
  stations,
  onSaved,
  onCancel,
}: {
  programme?: Programme;
  stations: Station[];
  onSaved: (p: Programme) => Promise<void>;
  onCancel: () => void;
}): ReactNode {
  const [draft, setDraft] = useDraft<Form>(programme ? `programme:${programme.id}` : "programme");
  const [acts, setActs] = useState<Act[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    api<Act[]>("/api/catalog/acts?category=other")
      .then((list) => setActs(list.filter((a) => a.active)))
      .catch(setError);
  }, []);
  const f = draft ?? (programme ? formOf(programme) : emptyForm());
  const set = (patch: Partial<Form>): void => setDraft({ ...f, ...patch });
  const usable = stations.filter(
    (s) => s.kind === f.kind && (s.status === "in_service" || s.id === f.stationId),
  );
  const why = !f.patient
    ? t("why.pickPatient")
    : !f.actCode
      ? t("why.sessionAct")
      : !f.indication.trim()
        ? t("why.indication")
        : f.weekdays.length === 0
          ? t("why.weekdays")
          : !f.startTime
            ? t("why.startTime")
            : !f.minutes.trim() || badNumber(f.minutes, 15, 720, 0)
              ? t("why.sessionMinutes")
              : badNumber(f.targetWeight, 1, 400, 1)
                ? t("why.weight")
                : !f.startsOn
                  ? t("why.due")
                  : programme && f.reason.trim().length < 5
                    ? t("why.reason", { n: 5 })
                    : null;
  const save = async (): Promise<void> => {
    setError(null);
    const body = {
      actCode: f.actCode,
      indication: f.indication,
      weekdays: f.weekdays,
      everyWeeks: Number(f.everyWeeks),
      startTime: f.startTime,
      durationMinutes: Number(f.minutes),
      stationId: f.stationId || null,
      targetWeight: f.kind === "dialysis" && f.targetWeight.trim() ? decimal(f.targetWeight) : null,
      instructions: f.instructions.trim() || null,
    };
    try {
      const saved = await api<Programme>(
        programme ? `/api/sessions/programmes/${programme.id}` : "/api/sessions/programmes",
        {
          method: programme ? "PUT" : "POST",
          body: programme
            ? { ...body, reason: f.reason }
            : { ...body, patientId: f.patient?.id, kind: f.kind, startsOn: f.startsOn },
        },
      );
      setDraft(null);
      await onSaved(saved);
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="form" data-programme-form>
      <h2>{t(programme ? "ses.programme.edit" : "ses.programme.new")}</h2>
      {!programme && (
        <>
          <div className="segmented" role="radiogroup" aria-label={t("ses.kind")}>
            {KINDS.map((k) => (
              <label key={k}>
                <input
                  type="radio"
                  name="programme-kind"
                  value={k}
                  checked={f.kind === k}
                  onChange={() => set({ kind: k, stationId: "", targetWeight: "" })}
                />
                {t(`ses.kind.${k}`)}
              </label>
            ))}
          </div>
          {f.patient ? (
            <p className="picked" data-picked-patient>
              <strong>{f.patient.name}</strong>{" "}
              <button className="ghost" onClick={() => set({ patient: null })}>
                {t("agenda.changePatient")}
              </button>
            </p>
          ) : (
            <PatientSearch
              label={t("ses.patient")}
              onPick={(id, name) => set({ patient: { id, name } })}
            />
          )}
        </>
      )}
      {f.kind === "chemotherapy" && <Callout tone="warn">{t("ses.noDose")}</Callout>}
      <div className="fields">
        <label className="full">
          {t("ses.act")} *
          <select
            value={f.actCode}
            onChange={(e) => set({ actCode: e.target.value })}
            data-field="actCode"
          >
            <option value="">{t("biomed.choose")}</option>
            {acts?.map((a) => (
              <option key={a.code} value={a.code}>
                {label(a.labelFr, a.labelAr)} · {a.code}
              </option>
            ))}
          </select>
        </label>
        <label className="full">
          {t("ses.indication")} *
          <textarea
            rows={2}
            maxLength={500}
            value={f.indication}
            onChange={(e) => set({ indication: e.target.value })}
            data-field="indication"
          />
        </label>
      </div>
      <fieldset className="multi" data-weekdays>
        <legend>{t("ses.weekdays")} *</legend>
        <div className="checks two">
          {[1, 2, 3, 4, 5, 6, 7].map((d) => (
            <label key={d}>
              <input
                type="checkbox"
                value={d}
                checked={f.weekdays.includes(d)}
                onChange={(e) =>
                  set({
                    weekdays: e.target.checked
                      ? [...f.weekdays, d].sort((a, b) => a - b)
                      : f.weekdays.filter((x) => x !== d),
                  })
                }
              />
              {weekday(d, "long")}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="fields">
        <label>
          {t("ses.everyWeeks")}
          <select
            value={f.everyWeeks}
            onChange={(e) => set({ everyWeeks: e.target.value })}
            data-field="everyWeeks"
          >
            {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n === 1 ? t("ses.everyWeek") : t("ses.everyWeeks.n", { n })}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("ses.startTime")} *
          <input
            type="time"
            value={f.startTime}
            onChange={(e) => set({ startTime: e.target.value })}
            data-field="startTime"
          />
        </label>
        <label>
          {t("ses.duration")} *
          <input
            inputMode="numeric"
            value={f.minutes}
            onChange={(e) => set({ minutes: e.target.value })}
            data-field="duration"
          />
        </label>
        <label>
          {t("ses.preferredStation")}
          <select
            value={f.stationId}
            onChange={(e) => set({ stationId: e.target.value })}
            data-field="stationId"
          >
            <option value="">{t("ses.anyStation")}</option>
            {usable.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        {f.kind === "dialysis" && (
          <label>
            {t("ses.targetWeight.kg")}
            <input
              inputMode="decimal"
              value={f.targetWeight}
              onChange={(e) => set({ targetWeight: e.target.value })}
              data-field="targetWeight"
            />
          </label>
        )}
        {!programme && (
          <label>
            {t("ses.startsOn")} *
            <input
              type="date"
              value={f.startsOn}
              onChange={(e) => set({ startsOn: e.target.value })}
              data-field="startsOn"
            />
          </label>
        )}
        <label className="full">
          {t("ses.instructions")}
          <textarea
            rows={2}
            maxLength={2000}
            value={f.instructions}
            onChange={(e) => set({ instructions: e.target.value })}
            data-field="instructions"
          />
        </label>
        {programme && (
          <label className="full">
            {t("ses.programme.why")} *
            <input
              maxLength={300}
              value={f.reason}
              onChange={(e) => set({ reason: e.target.value })}
              data-field="reason"
            />
          </label>
        )}
      </div>
      {programme && <p className="muted">{t("ses.programme.edit.help")}</p>}
      <ErrorBox error={error} />
      <div className="actions">
        <Btn className="primary" why={why} onClick={() => void save()} data-save-programme>
          {t("common.save")}
        </Btn>
        <button
          className="ghost"
          onClick={() => {
            setDraft(null);
            onCancel();
          }}
        >
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ fiche */

function ProgrammeCard({
  id,
  stations,
  notice,
  onNotice,
  onSession,
  onChanged,
}: {
  id: string;
  stations: Station[];
  notice: string;
  onNotice: (text: string) => void;
  onSession: (id: string) => void;
  onChanged: () => Promise<void>;
}): ReactNode {
  const live = useLive(
    useCallback(() => api<Detail>(`/api/sessions/programmes/${id}`), [id]),
    20_000,
  );
  const [editing, setEditing] = useState(false);
  const [closing, setClosing] = useState<"end" | "clear" | null>(null);
  const p = live.data;
  if (!p) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={6} />;
  const reload = async (message: string): Promise<void> => {
    onNotice(message);
    await Promise.all([live.reload(), onChanged()]);
  };
  if (editing)
    return (
      <ProgrammeForm
        programme={p}
        stations={stations}
        onSaved={async () => {
          setEditing(false);
          await reload(t("care.saved"));
        }}
        onCancel={() => setEditing(false)}
      />
    );
  const active = p.status === "active";
  const station = stations.find((s) => s.id === p.stationId);
  return (
    <div className="stack" data-programme-card={p.number} data-status={p.status}>
      <PatientBand name={p.patient?.name} id={p.patient?.identifier}>
        <IsolationFlags kinds={p.isolation} />
      </PatientBand>
      <Notice>{notice}</Notice>
      <ErrorBox error={live.error} />
      <div className="form">
        <h2>
          {t(`ses.kind.${p.kind}`)} <span className="code">{p.number}</span>{" "}
          <span className={active ? "badge go" : "flag"}>{t(`ses.programme.${p.status}`)}</span>
        </h2>
        {p.kind === "chemotherapy" && <Callout>{t("ses.noDose")}</Callout>}
        <dl className="answers">
          <Line label={t("ses.act")}>{label(p.act.labelFr, p.act.labelAr)}</Line>
          <Line label={t("ses.indication")}>{p.indication}</Line>
          <Line label={t("ses.rhythm")}>
            <span data-rhythm>{rhythm(p)}</span> · {t("emer.minutes", { n: p.durationMinutes })}
          </Line>
          <Line label={t("ses.preferredStation")}>{station?.name ?? t("ses.anyStation")}</Line>
          {p.targetWeight !== null && (
            <Line label={t("ses.targetWeight")}>{kg(p.targetWeight)}</Line>
          )}
          {p.instructions && <Line label={t("ses.instructions")}>{p.instructions}</Line>}
          <Line label={t("ses.startsOn")}>{showDate(p.startsOn)}</Line>
          <Line label={t("ses.prescribedBy")}>{p.prescribedBy}</Line>
          {p.endReason && <Line label={t("ses.endReason")}>{p.endReason}</Line>}
          <Line label={t("ses.paidLeft")}>
            <strong data-left={p.unitsLeft}>{p.unitsLeft}</strong>
            {p.awaiting > 0 ? ` · ${t("ses.awaiting.n", { n: p.awaiting })}` : ""}
          </Line>
        </dl>
        {active && can("session:prescribe") && (
          <div className="actions">
            <button onClick={() => setEditing(true)} data-edit-programme>
              {t("ses.programme.edit")}
            </button>
            <button onClick={() => setClosing("end")} data-end-programme>
              {t("ses.dialog.end")}
            </button>
          </div>
        )}
      </div>
      {active && can("session:plan") && (
        <>
          <PlanForm id={id} onDone={reload} onClear={() => setClosing("clear")} n={p.upcoming} />
          <SingleForm p={p} stations={stations} onDone={reload} />
          {can("order:place") && <RequestForm id={id} onDone={reload} />}
        </>
      )}
      {p.orders.length > 0 && (
        <div data-orders>
          <h3>{t("ses.orders")}</h3>
          <ul className="plain">
            {p.orders.map((o) => (
              <li key={o.orderNumber}>
                <span className="code">{o.orderNumber}</span>{" "}
                {t("ses.order.line", { used: o.used, n: o.quantity })}{" "}
                {o.refunded ? (
                  <span className="flag">{t("ses.order.refunded")}</span>
                ) : o.awaiting ? (
                  <span className="flag abnormal">{t("ses.awaiting")}</span>
                ) : null}
                {o.emergency && <span className="flag critical">{t("ses.order.emergency")}</span>}
                <span className="muted"> {showTime(o.placedAt)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <h3>{t("ses.sessions")}</h3>
        {p.sessions.length === 0 ? (
          <p className="muted">{t("ses.sessions.none")}</p>
        ) : (
          <SessionList sessions={p.sessions} picked={null} onPick={onSession} dated />
        )}
      </div>
      <LogList log={p.log} />
      <VoidDialog
        path={closing ? `/api/sessions/programmes/${id}/${closing}` : null}
        title={closing ? t(`ses.dialog.${closing}`) : ""}
        help={closing ? t(`ses.dialog.${closing}.help`) : ""}
        action={closing ? t(`ses.dialog.${closing}`) : ""}
        onClose={() => setClosing(null)}
        onDone={() => reload(t("care.saved"))}
      />
    </div>
  );
}

type Done = (message: string) => Promise<void>;

/** Place toutes les séances d'une période. Les jours impossibles sont listés avec leur raison. */
function PlanForm({
  id,
  n,
  onDone,
  onClear,
}: {
  id: string;
  n: number;
  onDone: Done;
  onClear: () => void;
}): ReactNode {
  const [f, setF] = useState(() => ({ from: todayLocal(), to: shiftDay(todayLocal(), 27) }));
  const [error, setError] = useState<unknown>(null);
  const [skipped, setSkipped] = useState<{ date: string; reason: string }[]>([]);
  const long = f.from && f.to && shiftDay(f.from, 183) < f.to;
  const why =
    !f.from || !f.to || f.from > f.to ? t("why.period") : long ? t("why.sixMonths") : null;
  const plan = async (): Promise<void> => {
    setError(null);
    try {
      const r = await api<{ planned: string[]; skipped: typeof skipped }>(
        `/api/sessions/programmes/${id}/plan`,
        { method: "POST", body: f },
      );
      setSkipped(r.skipped);
      await onDone(t("ses.planned.n", { n: r.planned.length }));
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="form" data-plan-form>
      <h3>{t("ses.plan.title")}</h3>
      <p className="muted">{t("ses.plan.help")}</p>
      <div className="fields">
        <label>
          {t("appt.from")}
          <input
            type="date"
            value={f.from}
            onChange={(e) => setF({ ...f, from: e.target.value })}
            data-field="planFrom"
          />
        </label>
        <label>
          {t("appt.to")}
          <input
            type="date"
            value={f.to}
            onChange={(e) => setF({ ...f, to: e.target.value })}
            data-field="planTo"
          />
        </label>
      </div>
      <ErrorBox error={error} />
      {skipped.length > 0 && (
        <Callout tone={skipped.every((s) => s.reason === "already") ? "info" : "warn"}>
          <p>{t("ses.skipped", { n: skipped.length })}</p>
          <ul className="plain" data-skipped>
            {skipped.map((s) => (
              <li key={s.date}>
                {showDate(s.date)} : {t(`ses.skipped.${s.reason}`)}
              </li>
            ))}
          </ul>
        </Callout>
      )}
      <div className="actions">
        <Btn className="primary" why={why} onClick={() => void plan()} data-plan>
          {t("ses.plan")}
        </Btn>
        {n > 0 && (
          <button onClick={onClear} data-clear>
            {t("ses.dialog.clear")} ({n})
          </button>
        )}
      </div>
    </div>
  );
}

function SingleForm({
  p,
  stations,
  onDone,
}: {
  p: Programme;
  stations: Station[];
  onDone: Done;
}): ReactNode {
  const usable = stations.filter((s) => s.kind === p.kind && s.status === "in_service");
  const [f, setF] = useState({ station: p.stationId ?? "", at: "" });
  const [error, setError] = useState<unknown>(null);
  const picked = usable.some((s) => s.id === f.station);
  const add = async (): Promise<void> => {
    setError(null);
    try {
      await api(`/api/sessions/programmes/${p.id}/sessions`, {
        method: "POST",
        body: {
          stationId: f.station,
          startsAt: instant(f.at),
          durationMinutes: p.durationMinutes,
        },
      });
      setF({ ...f, at: "" });
      await onDone(t("ses.planned.one"));
    } catch (e) {
      setError(e);
    }
  };
  return (
    <details data-single>
      <summary>{t("ses.single")}</summary>
      <div className="form">
        <div className="fields">
          <label>
            {t("ses.station")}
            <select
              value={picked ? f.station : ""}
              onChange={(e) => setF({ ...f, station: e.target.value })}
              data-field="singleStation"
            >
              <option value="">{t("biomed.choose")}</option>
              {usable.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("ses.when")}
            <input
              type="datetime-local"
              value={f.at}
              onChange={(e) => setF({ ...f, at: e.target.value })}
              data-field="singleAt"
            />
          </label>
        </div>
        <ErrorBox error={error} />
        <div className="actions">
          <Btn
            why={
              usable.length === 0
                ? t("why.noStation")
                : !picked
                  ? t("why.station")
                  : !f.at
                    ? t("why.when")
                    : null
            }
            onClick={() => void add()}
            data-add-single
          >
            {t("ses.single.add")}
          </Btn>
        </div>
      </div>
    </details>
  );
}

function RequestForm({ id, onDone }: { id: string; onDone: Done }): ReactNode {
  const [quantity, setQuantity] = useState("");
  const [error, setError] = useState<unknown>(null);
  const send = async (): Promise<void> => {
    setError(null);
    try {
      const r = await api<{ orderNumber: string }>(`/api/sessions/programmes/${id}/request`, {
        method: "POST",
        body: { quantity: Number(quantity) },
      });
      setQuantity("");
      await onDone(t("ses.requested", { number: r.orderNumber }));
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="form" data-request-form>
      <h3>{t("ses.request.title")}</h3>
      <p className="muted">{t("ses.request.help")}</p>
      <label>
        {t("ses.request.quantity")}
        <input
          inputMode="numeric"
          value={quantity}
          onChange={(e) => setQuantity(e.target.value)}
          data-field="quantity"
        />
      </label>
      <ErrorBox error={error} />
      <div className="actions">
        <Btn
          why={
            !quantity.trim() || badNumber(quantity, 1, 50, 0) ? t("why.quantity", { n: 50 }) : null
          }
          onClick={() => void send()}
          data-request
        >
          {t("ses.request")}
        </Btn>
      </div>
    </div>
  );
}
