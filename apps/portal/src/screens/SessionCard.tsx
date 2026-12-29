import { useCallback, useEffect, useState, type ReactNode } from "react";
import { hour } from "../agenda.tsx";
import type { Allergy } from "../AllergyTools.tsx";
import { api, can } from "../api.ts";
import { nowLocal, showTime, VoidDialog } from "../care.tsx";
import { t } from "../i18n.ts";
import { IsolationFlags } from "../quality.tsx";
import {
  kg,
  LogList,
  SESSION_FLAG,
  type LogLine,
  type Programme,
  type Session,
  type Station,
} from "../sessions.tsx";
import {
  Allergies,
  Btn,
  Callout,
  decimal,
  ErrorBox,
  Notice,
  PatientBand,
  ScrollTable,
  Skeleton,
  useDraft,
  useLive,
} from "../ui.tsx";

/** Une séance : installation, surveillance, fin ; absence, déplacement, annulation. */

interface Measure {
  at: string;
  systolic: number | null;
  diastolic: number | null;
  pulse: number | null;
  temperature: number | null;
  note: string | null;
  by: string;
}
type Detail = Session & {
  report: string | null;
  programme: Programme;
  unitsLeft: number;
  awaiting: number;
  measures: Measure[];
  log: LogLine[];
};
export const localInput = (iso: string): string =>
  new Date(Date.parse(iso) + 3 * 3_600_000).toISOString().slice(0, 16);
export const instant = (local: string): string => `${local}:00+03:00`;

/** Nombre facultatif : vide accepté, texte refusé. `digits` : chiffres après la virgule. */
export const badNumber = (text: string, min: number, max: number, digits: number): boolean => {
  if (!text.trim()) return false;
  const n = decimal(text);
  return !(n >= min && n <= max) || Math.round(n * 10 ** digits) / 10 ** digits !== n;
};
const filled = (text: string): number | undefined => (text.trim() ? decimal(text) : undefined);

type Dialog = { path: string; key: string } | null;

export function SessionCard({
  id,
  stations,
  onChanged,
  onProgramme,
}: {
  id: string;
  stations: Station[];
  onChanged: () => Promise<void>;
  onProgramme?: (id: string) => void;
}): ReactNode {
  const live = useLive(
    useCallback(() => api<Detail>(`/api/sessions/${id}`), [id]),
    15_000,
  );
  const [banner, setBanner] = useState<{ allergies: Allergy[] } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const [dialog, setDialog] = useState<Dialog>(null);
  const [moving, setMoving] = useState(false);
  const s = live.data;
  const patientId = s?.patient?.id;
  useEffect(() => {
    if (!patientId) return;
    api<{ allergies: Allergy[] }>(`/api/patients/${patientId}/banner`)
      .then(setBanner)
      .catch(setError);
  }, [patientId]);
  if (!s) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={6} />;

  const post = async (path: string, body: unknown, message: string): Promise<boolean> => {
    setError(null);
    setNotice("");
    try {
      await api(`/api/sessions/${id}/${path}`, { method: "POST", body });
      setNotice(message);
      await Promise.all([live.reload(), onChanged()]);
      return true;
    } catch (e) {
      setError(e);
      return false;
    }
  };
  const ask = (path: string, key: string): void => setDialog({ path, key });
  const open = s.status === "planned" || s.status === "in_progress";
  const early = Date.parse(s.startsAt) > Date.now();
  return (
    <div className="stack" data-session-card={s.number} data-status={s.status}>
      <PatientBand name={s.patient?.name} id={s.patient?.identifier} meta="">
        <Allergies list={banner?.allergies} />
        <IsolationFlags kinds={s.programme.isolation} />
      </PatientBand>
      <Notice>{notice}</Notice>
      <ErrorBox error={error ?? live.error} />
      <div className="form">
        <h2>
          {t(`ses.kind.${s.kind}`)} <span className="code">{s.number}</span>{" "}
          <span className={SESSION_FLAG[s.status]}>{t(`ses.status.${s.status}`)}</span>
        </h2>
        {s.kind === "chemotherapy" && open && <Callout>{t("ses.noDose")}</Callout>}
        {s.status === "planned" && s.station.status !== "in_service" && (
          <Callout tone="warn">{t("ses.toMove.help", { station: s.station.name })}</Callout>
        )}
        <dl className="answers">
          <Line label={t("ses.when")}>
            <bdi>
              {showTime(s.startsAt)} – {hour(s.endsAt)}
            </bdi>
          </Line>
          <Line label={t("ses.station")}>{s.station.name}</Line>
          <Line label={t("ses.indication")}>{s.programme.indication}</Line>
          {s.programme.instructions && (
            <Line label={t("ses.instructions")}>{s.programme.instructions}</Line>
          )}
          {s.kind === "dialysis" && s.programme.targetWeight !== null && (
            <Line label={t("ses.targetWeight")}>{kg(s.programme.targetWeight)}</Line>
          )}
          {s.startedAt && (
            <Line label={t("ses.started")}>
              {showTime(s.startedAt)} · {s.startedBy}
            </Line>
          )}
          {s.finishedAt && (
            <Line label={t("ses.finished")}>
              {showTime(s.finishedAt)} · {s.finishedBy}
            </Line>
          )}
          {(s.weightBefore !== null || s.weightAfter !== null) && (
            <Line label={t("ses.weights")}>
              {kg(s.weightBefore)} → {kg(s.weightAfter)}
            </Line>
          )}
          {s.interruptReason && <Line label={t("ses.interrupted")}>{s.interruptReason}</Line>}
          {s.closeReason && <Line label={t("common.reason")}>{s.closeReason}</Line>}
          {s.report && (
            <Line label={t("ses.report")}>
              <span className="report-text" data-report>
                {s.report}
              </span>
            </Line>
          )}
          {open && (
            <Line label={t("ses.paidLeft")}>
              <strong data-left={s.unitsLeft}>{s.unitsLeft}</strong>
              {s.awaiting > 0 ? ` · ${t("ses.awaiting.n", { n: s.awaiting })}` : ""}
            </Line>
          )}
        </dl>
        {onProgramme && (
          <div className="actions">
            <button
              className="ghost"
              onClick={() => onProgramme(s.programmeId)}
              data-open-programme
            >
              {t("ses.openProgramme", { number: s.programme.number })}
            </button>
          </div>
        )}
      </div>

      {s.status === "planned" && can("session:run") && <Start s={s} onSend={post} />}
      {s.status === "in_progress" && (
        <>
          {can("session:run") && <Measures s={s} onSend={post} />}
          {can("session:run") && <Finish s={s} onSend={post} />}
        </>
      )}
      {s.measures.length > 0 && <MeasureTable measures={s.measures} />}

      {moving && (
        <Move
          s={s}
          stations={stations}
          onCancel={() => setMoving(false)}
          onSend={async (body) => {
            if (await post("move", body, t("ses.moved"))) setMoving(false);
          }}
        />
      )}
      {can("session:plan") && (
        <div className="actions" data-session-tools>
          {open && !moving && (
            <button onClick={() => setMoving(true)} data-move>
              {t(s.status === "planned" ? "ses.move" : "ses.changeStation")}
            </button>
          )}
          {s.status === "planned" && (
            <>
              <Btn
                why={early ? t("why.notYet") : null}
                onClick={() => ask("absent", "absent")}
                data-absent
              >
                {t("ses.absent")}
              </Btn>
              <button onClick={() => ask("cancel", "cancel")} data-cancel>
                {t("ses.cancel")}
              </button>
            </>
          )}
          {s.status === "in_progress" && can("session:run") && (
            <button className="ghost" onClick={() => ask("undo-start", "undo")} data-undo-start>
              {t("ses.undo")}
            </button>
          )}
          {s.status === "absent" && (
            <button onClick={() => void post("reinstate", {}, t("ses.reinstated"))} data-reinstate>
              {t("ses.reinstate")}
            </button>
          )}
        </div>
      )}
      {can("session:plan") && <AddNote onSend={post} />}
      <LogList log={s.log} />
      <VoidDialog
        path={dialog ? `/api/sessions/${id}/${dialog.path}` : null}
        title={dialog ? t(`ses.dialog.${dialog.key}`) : ""}
        help={dialog ? t(`ses.dialog.${dialog.key}.help`) : ""}
        action={dialog ? t(`ses.dialog.${dialog.key}`) : ""}
        onClose={() => setDialog(null)}
        onDone={async () => {
          setNotice(t("care.saved"));
          await Promise.all([live.reload(), onChanged()]);
        }}
      />
    </div>
  );
}

export const Line = ({ label, children }: { label: string; children: ReactNode }): ReactNode => (
  <div>
    <dt>{label}</dt>
    <dd>{children}</dd>
  </div>
);

type Send = (path: string, body: unknown, message: string) => Promise<boolean>;

function Start({ s, onSend }: { s: Detail; onSend: Send }): ReactNode {
  const [weight, setWeight] = useState("");
  const [at, setAt] = useState("");
  const otherDay = localInput(s.startsAt).slice(0, 10) !== nowLocal().slice(0, 10);
  const why =
    s.station.status !== "in_service"
      ? t("why.stationDown")
      : otherDay
        ? t("why.otherDay")
        : s.unitsLeft === 0
          ? t(s.awaiting > 0 ? "why.sessionAwaiting" : "why.sessionUnpaid")
          : badNumber(weight, 1, 400, 1)
            ? t("why.weight")
            : null;
  return (
    <div className="form" data-start-form>
      <h3>{t("ses.start.title")}</h3>
      <div className="fields">
        {s.kind === "dialysis" && (
          <label>
            {t("ses.weightBefore")}
            <input
              inputMode="decimal"
              value={weight}
              onChange={(e) => setWeight(e.target.value)}
              data-field="weightBefore"
            />
          </label>
        )}
        <label>
          {t("amb.at")}
          <input
            type="datetime-local"
            max={nowLocal()}
            value={at}
            onChange={(e) => setAt(e.target.value)}
            data-field="startAt"
          />
        </label>
      </div>
      <div className="actions">
        <Btn
          className="primary"
          why={why}
          onClick={() =>
            void onSend(
              "start",
              { weightBefore: filled(weight), ...(at ? { at: instant(at) } : {}) },
              t("ses.startedNotice"),
            )
          }
          data-start
        >
          {t("ses.start")}
        </Btn>
      </div>
    </div>
  );
}

const NO_MEASURE = { systolic: "", diastolic: "", pulse: "", temperature: "", note: "", at: "" };
function Measures({ s, onSend }: { s: Detail; onSend: Send }): ReactNode {
  const [draft, setDraft] = useDraft<typeof NO_MEASURE>(`session-measure:${s.id}`);
  const f = draft ?? NO_MEASURE;
  const field = (key: keyof typeof NO_MEASURE) => ({
    value: f[key],
    onChange: (e: { target: { value: string } }) => setDraft({ ...f, [key]: e.target.value }),
    "data-measure": key,
  });
  const why =
    badNumber(f.systolic, 20, 350, 0) ||
    badNumber(f.diastolic, 10, 250, 0) ||
    badNumber(f.pulse, 10, 350, 0) ||
    badNumber(f.temperature, 25, 45, 1)
      ? t("why.measure")
      : Boolean(f.systolic.trim()) !== Boolean(f.diastolic.trim())
        ? t("why.twoPressures")
        : f.systolic.trim() && decimal(f.diastolic) >= decimal(f.systolic)
          ? t("why.pressureOrder")
          : ![f.systolic, f.pulse, f.temperature, f.note].some((x) => x.trim())
            ? t("why.oneMeasure")
            : null;
  return (
    <div className="form" data-measure-form>
      <h3>{t("ses.measure")}</h3>
      <div className="fields">
        <label>
          {t("ses.systolic")}
          <input inputMode="numeric" {...field("systolic")} />
        </label>
        <label>
          {t("ses.diastolic")}
          <input inputMode="numeric" {...field("diastolic")} />
        </label>
        <label>
          {t("ses.pulse")}
          <input inputMode="numeric" {...field("pulse")} />
        </label>
        <label>
          {t("ses.temperature")}
          <input inputMode="decimal" {...field("temperature")} />
        </label>
        <label>
          {t("amb.at")}
          <input type="datetime-local" max={nowLocal()} {...field("at")} />
        </label>
        <label className="full">
          {t("ses.measure.note")}
          <input maxLength={1000} {...field("note")} />
        </label>
      </div>
      <div className="actions">
        <Btn
          why={why}
          onClick={() =>
            void onSend(
              "measures",
              {
                systolic: filled(f.systolic),
                diastolic: filled(f.diastolic),
                pulse: filled(f.pulse),
                temperature: filled(f.temperature),
                ...(f.note.trim() ? { note: f.note } : {}),
                ...(f.at ? { at: instant(f.at) } : {}),
              },
              t("ses.measured"),
            ).then((ok) => ok && setDraft(null))
          }
          data-add-measure
        >
          {t("ses.measure.add")}
        </Btn>
      </div>
    </div>
  );
}

function MeasureTable({ measures }: { measures: Measure[] }): ReactNode {
  const show = (n: number | null): string => (n === null ? "—" : String(n));
  return (
    <ScrollTable name={t("ses.measures")}>
      <table className="table" data-measures>
        <thead>
          <tr>
            {["time", "pressure", "pulse", "temperature", "note", "by"].map((c) => (
              <th key={c} scope="col">
                {t(`ses.col.${c}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {measures.map((m, i) => (
            <tr key={`${m.at}-${i}`}>
              <td className="nowrap">{hour(m.at)}</td>
              <td className="nowrap">
                <bdi>{m.systolic === null ? "—" : `${m.systolic}/${m.diastolic}`}</bdi>
              </td>
              <td>{show(m.pulse)}</td>
              <td>{show(m.temperature)}</td>
              <td>{m.note ?? "—"}</td>
              <td>{m.by}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollTable>
  );
}

const NO_END = { weight: "", report: "", interrupted: false, reason: "", at: "" };
function Finish({ s, onSend }: { s: Detail; onSend: Send }): ReactNode {
  const [draft, setDraft] = useDraft<typeof NO_END>(`session-end:${s.id}`);
  const f = draft ?? NO_END;
  const set = (patch: Partial<typeof NO_END>): void => setDraft({ ...f, ...patch });
  const why = !f.report.trim()
    ? t("why.report")
    : badNumber(f.weight, 1, 400, 1)
      ? t("why.weight")
      : f.interrupted && f.reason.trim().length < 5
        ? t("why.interrupted")
        : null;
  return (
    <div className="form" data-finish-form>
      <h3>{t("ses.finish.title")}</h3>
      <div className="fields">
        {s.kind === "dialysis" && (
          <label>
            {t("ses.weightAfter")}
            <input
              inputMode="decimal"
              value={f.weight}
              onChange={(e) => set({ weight: e.target.value })}
              data-field="weightAfter"
            />
          </label>
        )}
        <label>
          {t("amb.at")}
          <input
            type="datetime-local"
            max={nowLocal()}
            value={f.at}
            onChange={(e) => set({ at: e.target.value })}
            data-field="endAt"
          />
        </label>
        <label className="full">
          {t("ses.report")} *
          <textarea
            rows={3}
            maxLength={4000}
            value={f.report}
            onChange={(e) => set({ report: e.target.value })}
            data-field="report"
          />
        </label>
      </div>
      <label className="checks">
        <input
          type="checkbox"
          checked={f.interrupted}
          onChange={(e) => set({ interrupted: e.target.checked })}
          data-field="interrupted"
        />
        {t("ses.interrupted.check")}
      </label>
      {f.interrupted && (
        <label>
          {t("ses.interrupted.why")} *
          <input
            maxLength={300}
            value={f.reason}
            onChange={(e) => set({ reason: e.target.value })}
            data-field="interruptReason"
          />
        </label>
      )}
      <div className="actions">
        <Btn
          className="primary"
          why={why}
          onClick={() =>
            void onSend(
              "finish",
              {
                report: f.report,
                weightAfter: filled(f.weight),
                ...(f.interrupted ? { interruptReason: f.reason } : {}),
                ...(f.at ? { at: instant(f.at) } : {}),
              },
              t("ses.finishedNotice"),
            ).then((ok) => ok && setDraft(null))
          }
          data-finish
        >
          {t("ses.finish")}
        </Btn>
      </div>
    </div>
  );
}

function Move({
  s,
  stations,
  onSend,
  onCancel,
}: {
  s: Detail;
  stations: Station[];
  onSend: (body: unknown) => Promise<void>;
  onCancel: () => void;
}): ReactNode {
  const running = s.status === "in_progress";
  const usable = stations.filter(
    (x) => x.kind === s.kind && x.status === "in_service" && !(running && x.id === s.station.id),
  );
  const [f, setF] = useState({
    station: usable.some((x) => x.id === s.station.id) ? s.station.id : "",
    at: localInput(s.startsAt),
    reason: "",
  });
  const changed = f.station !== s.station.id || f.at !== localInput(s.startsAt);
  const why = !f.station
    ? t(usable.length === 0 ? "why.noStation" : "why.station")
    : !f.at
      ? t("why.when")
      : !changed
        ? t("why.sameSlot")
        : f.reason.trim().length < 5
          ? t("why.reason", { n: 5 })
          : null;
  return (
    <div className="form" data-move-form>
      <h3>{t(running ? "ses.changeStation" : "ses.move")}</h3>
      <div className="fields">
        <label>
          {t("ses.station")} *
          <select
            value={f.station}
            onChange={(e) => setF({ ...f, station: e.target.value })}
            data-field="station"
          >
            <option value="">{t("biomed.choose")}</option>
            {usable.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
        {!running && (
          <label>
            {t("ses.when")} *
            <input
              type="datetime-local"
              value={f.at}
              onChange={(e) => setF({ ...f, at: e.target.value })}
              data-field="moveAt"
            />
          </label>
        )}
        <label className="full">
          {t("common.reason")} *
          <input
            maxLength={300}
            value={f.reason}
            onChange={(e) => setF({ ...f, reason: e.target.value })}
            data-field="moveReason"
          />
        </label>
      </div>
      <div className="actions">
        <Btn
          className="primary"
          why={why}
          onClick={() =>
            void onSend({
              stationId: f.station,
              reason: f.reason,
              ...(running ? {} : { startsAt: instant(f.at) }),
            })
          }
          data-save-move
        >
          {t("common.save")}
        </Btn>
        <button className="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}

function AddNote({ onSend }: { onSend: Send }): ReactNode {
  const [note, setNote] = useState("");
  return (
    <div className="form">
      <label>
        {t("ses.note")}
        <input maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} data-note />
      </label>
      <div className="actions">
        <Btn
          why={note.trim() ? null : t("why.analysisNote")}
          onClick={() =>
            void onSend("notes", { note }, t("care.saved")).then((ok) => ok && setNote(""))
          }
          data-add-note
        >
          {t("ses.note.add")}
        </Btn>
      </div>
    </div>
  );
}
