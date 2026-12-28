import { useCallback, useEffect, useState, type ReactNode } from "react";
import { MISSION_FLAG, personOf, type Mission } from "../ambulance.tsx";
import { api, saveCsv } from "../api.ts";
import { PatientSearch, VoidDialog, showTime, todayLocal } from "../care.tsx";
import { t } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import {
  Btn,
  Callout,
  Empty,
  ErrorBox,
  Notice,
  PageHead,
  Skeleton,
  Split,
  Tabs,
  useDraft,
  useLive,
  useLiveFor,
} from "../ui.tsx";
import { AmbulanceVehicles, type Vehicle } from "./AmbulanceVehicles.tsx";

/** P5-07 : appels, départs, suivi et arrivées des ambulances ; véhicules ; registre. */

interface Board {
  vehicles: Vehicle[];
  missions: Mission[];
}
type Detail = Mission & {
  arrivals: (string | null)[];
  events: { kind: string; note: string | null; vehicle: string | null; by: string; at: string }[];
};
const TABS = ["missions", "vehicles", "register"] as const;

export function Ambulance(): ReactNode {
  const [tab, setTab] = useState<(typeof TABS)[number]>("missions");
  const [picked, setPicked] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const live = useLive(
    useCallback(() => api<Board>("/api/ambulance/board"), []),
    5000,
  );
  const open = (id: string | null): void => {
    setNotice("");
    setPicked(id);
    setTab("missions");
  };
  const board = live.data;
  const waiting = board?.missions.filter((m) => m.status === "called").length ?? 0;
  return (
    <section>
      <PageHead title={t("nav.ambulance")} sub={t("amb.sub")}>
        <button className="primary" onClick={() => open("new")} data-new-call>
          <Icon name="plus" size={18} />
          {t("amb.new")}
        </button>
      </PageHead>
      <Tabs
        name={t("nav.ambulance")}
        tabs={TABS}
        current={tab}
        onPick={(x) => {
          setPicked(null);
          setTab(x);
        }}
        label={(x) => t(`amb.tab.${x}`)}
      />
      <div className="stack">
        <ErrorBox error={live.error} />
        <Notice>{notice}</Notice>
        {tab === "vehicles" && (
          <AmbulanceVehicles vehicles={board?.vehicles ?? null} onChanged={live.reload} />
        )}
        {tab === "register" && <Register />}
        {tab === "missions" && (
          <>
            {board && <Fleet vehicles={board.vehicles} onOpen={open} />}
            <Split
              picked={picked}
              list={
                <>
                  <h2>
                    {t("amb.open")}{" "}
                    {board && (
                      <span className={waiting > 0 ? "badge go" : "badge"}>
                        {board.missions.length}
                      </span>
                    )}
                  </h2>
                  {!board && !live.error && <Skeleton rows={4} />}
                  {board?.missions.length === 0 && <Empty icon="ambulance">{t("amb.none")}</Empty>}
                  <MissionList missions={board?.missions ?? []} picked={picked} onPick={open} />
                </>
              }
            >
              {picked === "new" ? (
                <CallForm
                  onSaved={(m) => {
                    open(m.id);
                    setNotice(t("amb.called", { number: m.number }));
                    void live.reload();
                  }}
                />
              ) : picked ? (
                <MissionCard
                  key={picked}
                  id={picked}
                  vehicles={board?.vehicles ?? []}
                  onChanged={live.reload}
                />
              ) : (
                <Empty icon="ambulance" big>
                  {t("amb.pick")}
                </Empty>
              )}
            </Split>
          </>
        )}
      </div>
    </section>
  );
}

/** Où en est chaque véhicule. */
function Fleet({
  vehicles,
  onOpen,
}: {
  vehicles: Vehicle[];
  onOpen: (id: string) => void;
}): ReactNode {
  const used = vehicles.filter((v) => v.status !== "retired");
  return (
    <div className="card" data-fleet>
      <h2>{t("amb.fleet")}</h2>
      {used.length === 0 ? (
        <p className="muted">{t("amb.fleet.none")}</p>
      ) : (
        <div className="bedmap">
          {used.map((v) => (
            <div key={v.id} className={v.mission ? "bed taken" : "bed"} data-vehicle={v.name}>
              <h3>{v.name}</h3>
              {v.mission ? (
                <button
                  className="ghost"
                  onClick={() => v.mission && onOpen(v.mission.id)}
                  data-status={v.mission.status}
                >
                  {t(`amb.status.${v.mission.status}`)}
                </button>
              ) : (
                <p className="muted">
                  {v.status === "in_service"
                    ? t("amb.free")
                    : `${t("amb.vehicle.out_of_service")} : ${v.reason ?? ""}`}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function MissionList({
  missions,
  picked,
  onPick,
}: {
  missions: Mission[];
  picked: string | null;
  onPick: (id: string) => void;
}): ReactNode {
  return (
    <ul className="list">
      {missions.map((m) => (
        <li key={m.id} data-mission={m.number}>
          <button
            className={picked === m.id ? "row active" : "row"}
            aria-current={picked === m.id ? "true" : undefined}
            onClick={() => onPick(m.id)}
          >
            <span className="row-top">
              <strong>{m.place}</strong>
              <span className="code">{m.number}</span>
            </span>
            <span className="muted clip">{m.reason}</span>
            <span className="row-flags">
              <span className={MISSION_FLAG[m.status]} data-status={m.status}>
                {t(`amb.status.${m.status}`)}
              </span>
              {m.urgent && !m.closedAt && <span className="flag critical">{t("amb.urgent")}</span>}
              {m.vehicle && <span className="badge">{m.vehicle.name}</span>}
              <span className="muted">
                {m.plannedFor && !m.closedAt
                  ? t("amb.plannedAt", { at: showTime(m.plannedFor) })
                  : showTime(m.calledAt)}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------ appel */

interface Call {
  kind: Mission["kind"];
  urgent: "" | "yes" | "no";
  plannedFor: string;
  place: string;
  arrival: "emergency" | "other";
  destination: string;
  reason: string;
  callerName: string;
  callerPhone: string;
  patient: { id: string; name: string } | null;
  sex: string;
  age: string;
  note: string;
  people: string;
}
const NO_CALL: Call = {
  kind: "rescue",
  urgent: "",
  plannedFor: "",
  place: "",
  arrival: "emergency",
  destination: "",
  reason: "",
  callerName: "",
  callerPhone: "",
  patient: null,
  sex: "",
  age: "",
  note: "",
  people: "1",
};
const localInput = (iso: string): string =>
  new Date(Date.parse(iso) + 3 * 3_600_000).toISOString().slice(0, 16);
const callOf = (m: Mission): Call => ({
  kind: m.kind,
  urgent: m.urgent ? "yes" : "no",
  plannedFor: m.plannedFor ? localInput(m.plannedFor) : "",
  place: m.place,
  arrival: m.toEmergency ? "emergency" : "other",
  destination: m.destination ?? "",
  reason: m.reason,
  callerName: m.callerName ?? "",
  callerPhone: m.callerPhone ?? "",
  patient: m.patient ? { id: m.patient.id, name: m.patient.name } : null,
  sex: m.sex ?? "",
  age: m.estimatedAge === null ? "" : String(m.estimatedAge),
  note: m.personNote ?? "",
  people: String(m.people),
});

function CallForm({
  mission,
  onSaved,
  onCancel,
}: {
  mission?: Mission;
  onSaved: (m: Mission) => void;
  onCancel?: () => void;
}): ReactNode {
  const [draft, setDraft] = useDraft<Call>(mission ? `call:${mission.id}` : "call");
  const [error, setError] = useState<unknown>(null);
  const f = draft ?? (mission ? callOf(mission) : NO_CALL);
  const set = (patch: Partial<Call>): void => setDraft({ ...f, ...patch });
  const outgoing = f.kind === "outgoing";
  const toEmergency = !outgoing && f.arrival === "emergency";
  const text = (
    key: "place" | "destination" | "callerName" | "callerPhone" | "note",
    max: number,
  ) => ({
    value: f[key],
    maxLength: max,
    onChange: (e: { target: { value: string } }) => set({ [key]: e.target.value }),
    "data-field": key,
  });
  const why = !f.urgent
    ? t("why.urgent")
    : !f.place.trim()
      ? t("why.place")
      : !f.reason.trim()
        ? t("why.callReason")
        : !toEmergency && !f.destination.trim()
          ? t("why.goingTo")
          : f.age && !(/^\d{1,3}$/.test(f.age.trim()) && Number(f.age) <= 120)
            ? t("why.age")
            : !/^\d{1,2}$/.test(f.people.trim()) || Number(f.people) < 1 || Number(f.people) > 20
              ? t("why.people")
              : null;
  const save = async (): Promise<void> => {
    setError(null);
    const or = (v: string): string | null => v.trim() || null;
    try {
      const saved = await api<Mission>(
        mission ? `/api/ambulance/missions/${mission.id}` : "/api/ambulance/missions",
        {
          method: mission ? "PUT" : "POST",
          body: {
            kind: f.kind,
            urgent: f.urgent === "yes",
            plannedFor: f.plannedFor ? `${f.plannedFor}:00+03:00` : null,
            place: f.place,
            toEmergency,
            destination: toEmergency ? null : or(f.destination),
            reason: f.reason,
            callerName: or(f.callerName),
            callerPhone: or(f.callerPhone),
            patientId: f.patient?.id ?? null,
            sex: f.patient ? null : or(f.sex),
            estimatedAge: f.patient || !f.age.trim() ? null : Number(f.age),
            personNote: f.patient ? null : or(f.note),
            people: Number(f.people),
          },
        },
      );
      setDraft(null);
      onSaved(saved);
    } catch (e) {
      setError(e);
    }
  };
  const pick = async (id: string): Promise<void> => {
    try {
      const b = await api<{ name: string }>(`/api/patients/${id}/banner`);
      set({ patient: { id, name: b.name } });
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="form" data-call-form>
      <h2>{t(mission ? "amb.correct" : "amb.new")}</h2>
      {!mission && (
        <div className="segmented" role="radiogroup" aria-label={t("amb.kind")}>
          {(["rescue", "incoming", "outgoing"] as const).map((k) => (
            <label key={k}>
              <input
                type="radio"
                name="call-kind"
                value={k}
                checked={f.kind === k}
                onChange={() => set({ kind: k })}
              />
              {t(`amb.kind.${k}`)}
            </label>
          ))}
        </div>
      )}
      <div className="fields">
        <label className="full">
          {t(outgoing ? "amb.place.outgoing" : "amb.place")} *
          <input {...text("place", 300)} />
        </label>
        <label className="full">
          {t("amb.reason")} *
          <textarea
            rows={2}
            maxLength={500}
            value={f.reason}
            onChange={(e) => set({ reason: e.target.value })}
            data-field="reason"
          />
        </label>
        <label>
          {t("amb.urgency")} *
          <select
            value={f.urgent}
            onChange={(e) => set({ urgent: e.target.value as Call["urgent"] })}
            data-field="urgent"
          >
            <option value="">{t("biomed.choose")}</option>
            <option value="yes">{t("amb.urgent")}</option>
            <option value="no">{t("amb.notUrgent")}</option>
          </select>
        </label>
        <label>
          {t("amb.plannedFor")}
          <input
            type="datetime-local"
            value={f.plannedFor}
            onChange={(e) => set({ plannedFor: e.target.value })}
            data-field="plannedFor"
          />
        </label>
        {!outgoing && (
          <label>
            {t("amb.arrival")}
            <select
              value={f.arrival}
              onChange={(e) => set({ arrival: e.target.value as Call["arrival"] })}
              data-field="arrival"
            >
              <option value="emergency">{t("amb.arrival.emergency")}</option>
              <option value="other">{t("amb.arrival.other")}</option>
            </select>
          </label>
        )}
        {!toEmergency && (
          <label>
            {t("amb.destination")} *
            <input {...text("destination", 200)} />
          </label>
        )}
        <label>
          {t("amb.callerName")}
          <input {...text("callerName", 120)} />
        </label>
        <label>
          {t("amb.callerPhone")}
          <input type="tel" {...text("callerPhone", 40)} />
        </label>
        <label>
          {t("amb.people")}
          <input
            inputMode="numeric"
            value={f.people}
            onChange={(e) => set({ people: e.target.value })}
            data-field="people"
          />
        </label>
      </div>
      <h3>{t("amb.person")}</h3>
      {f.patient ? (
        <p className="picked">
          <strong>{f.patient.name}</strong>{" "}
          {!mission?.transferEncounterId && (
            <button className="ghost" onClick={() => set({ patient: null })}>
              {t("agenda.changePatient")}
            </button>
          )}
        </p>
      ) : (
        <>
          <PatientSearch label={t("amb.person.search")} onPick={(id) => void pick(id)} />
          <p className="muted">{t("amb.person.help")}</p>
          <div className="fields">
            <label>
              {t("reception.sex")}
              <select value={f.sex} onChange={(e) => set({ sex: e.target.value })} data-field="sex">
                <option value="">{t("forms.unanswered")}</option>
                <option value="female">{t("reception.sex.female")}</option>
                <option value="male">{t("reception.sex.male")}</option>
              </select>
            </label>
            <label>
              {t("reception.estimatedAge")}
              <input
                inputMode="numeric"
                value={f.age}
                onChange={(e) => set({ age: e.target.value })}
                data-field="age"
              />
            </label>
            <label className="full">
              {t("reception.unknown.note")}
              <input {...text("note", 300)} />
            </label>
          </div>
        </>
      )}
      <ErrorBox error={error} />
      <div className="actions">
        <Btn className="primary" why={why} onClick={() => void save()} data-save-call>
          {t(mission ? "common.save" : "amb.save")}
        </Btn>
        {onCancel && (
          <button
            className="ghost"
            onClick={() => {
              setDraft(null);
              onCancel();
            }}
          >
            {t("common.cancel")}
          </button>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ mission */

const NEXT = { dispatched: "on_site", on_site: "transporting", transporting: "arrived" } as const;

function MissionCard({
  id,
  vehicles,
  onChanged,
}: {
  id: string;
  vehicles: Vehicle[];
  onChanged: () => Promise<void>;
}): ReactNode {
  const live = useLive(
    useCallback(() => api<Detail>(`/api/ambulance/missions/${id}`), [id]),
    15_000,
  );
  const [mode, setMode] = useState<"" | "correct" | "reassign">("");
  const [closing, setClosing] = useState<"" | "cancel" | "no-transport">("");
  const [note, setNote] = useState("");
  const [at, setAt] = useState("");
  const [km, setKm] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const m = live.data;
  if (!m) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={6} />;
  const refresh = async (message: string): Promise<void> => {
    setError(null);
    setMode("");
    setNotice(message);
    await Promise.all([live.reload(), onChanged()]);
  };
  const post = async (path: string, body: object, message: string): Promise<boolean> => {
    setError(null);
    setNotice("");
    try {
      await api(`/api/ambulance/missions/${id}/${path}`, { method: "POST", body });
      await refresh(message);
      return true;
    } catch (e) {
      setError(e);
      return false;
    }
  };
  if (mode === "correct")
    return (
      <CallForm
        mission={m}
        onSaved={() => void refresh(t("amb.corrected"))}
        onCancel={() => setMode("")}
      />
    );
  const active = m.status in NEXT;
  const next = active ? NEXT[m.status as keyof typeof NEXT] : null;
  const step = async (): Promise<void> => {
    if (
      await post(
        "progress",
        {
          status: next,
          ...(at ? { at: `${at}:00+03:00` } : {}),
          ...(next === "arrived" && km.trim() ? { distanceKm: Number(km) } : {}),
        },
        t("amb.stepped"),
      )
    ) {
      setAt("");
      setKm("");
    }
  };
  return (
    <div className="stack" data-mission-card={m.number} data-status={m.status}>
      <div>
        <div className="row-top">
          <h2>{m.place}</h2>
          <span className={MISSION_FLAG[m.status]}>{t(`amb.status.${m.status}`)}</span>
        </div>
        <p className="muted">
          <span className="code">{m.number}</span> · {t(`amb.kind.${m.kind}`)} ·{" "}
          {t(m.urgent ? "amb.urgent" : "amb.notUrgent")}
          {m.plannedFor ? ` · ${t("amb.plannedAt", { at: showTime(m.plannedFor) })}` : ""}
        </p>
        <p>{m.reason}</p>
        <dl className="answers">
          <div>
            <dt>{t("amb.person")}</dt>
            <dd>
              {personOf(m)}
              {m.people > 1 ? ` · ${t("amb.people.n", { n: m.people })}` : ""}
            </dd>
          </div>
          <div>
            <dt>{t("amb.destination")}</dt>
            <dd>{m.toEmergency ? t("amb.arrival.emergency") : m.destination}</dd>
          </div>
          {(m.callerName || m.callerPhone) && (
            <div>
              <dt>{t("amb.caller")}</dt>
              <dd>
                {m.callerName}{" "}
                {m.callerPhone && (
                  <a href={`tel:${m.callerPhone.replace(/[^\d+]/g, "")}`} dir="ltr">
                    {m.callerPhone}
                  </a>
                )}
              </dd>
            </div>
          )}
          {m.vehicle && (
            <>
              <div>
                <dt>{t("amb.vehicle")}</dt>
                <dd>
                  {m.vehicle.name} · <span dir="ltr">{m.vehicle.plate}</span>
                </dd>
              </div>
              <div>
                <dt>{t("amb.crew")}</dt>
                <dd data-crew>
                  {m.crew.map((c) => `${c.name} (${t(`amb.duty.${c.duty}`)})`).join(", ")}
                </dd>
              </div>
            </>
          )}
          {m.distanceKm !== null && (
            <div>
              <dt>{t("amb.distance")}</dt>
              <dd>{m.distanceKm}</dd>
            </div>
          )}
          {m.closeReason && (
            <div>
              <dt>{t("common.reason")}</dt>
              <dd>{m.closeReason}</dd>
            </div>
          )}
          {m.arrivals.length > 0 && (
            <div>
              <dt>{t("amb.registered")}</dt>
              <dd data-registered>{m.arrivals.map((a) => a ?? "—").join(", ")}</dd>
            </div>
          )}
        </dl>
        {!m.closedAt && (
          <div className="actions">
            <button onClick={() => setMode("correct")} data-correct>
              {t("amb.correct")}
            </button>
            {active && (
              <button onClick={() => setMode(mode === "reassign" ? "" : "reassign")} data-reassign>
                {t("amb.reassign")}
              </button>
            )}
            {(m.status === "called" || m.status === "dispatched") && (
              <button
                className="quiet-danger"
                onClick={() => setClosing("cancel")}
                data-cancel-mission
              >
                {t("amb.cancel")}
              </button>
            )}
          </div>
        )}
        {m.status === "arrived" && m.toEmergency && m.registered < m.people && (
          <Callout tone="warn">{t("amb.toRegister")}</Callout>
        )}
      </div>
      <Notice>{notice}</Notice>
      <ErrorBox error={error ?? live.error} />
      {m.status === "called" && (
        <DepartureForm
          vehicles={vehicles}
          onSend={(body) => post("dispatch", body, t("amb.left"))}
        />
      )}
      {mode === "reassign" && active && (
        <DepartureForm
          vehicles={vehicles}
          mission={m}
          onSend={(body) => post("reassign", body, t("amb.reassigned"))}
        />
      )}
      {next && mode !== "reassign" && (
        <div className="form" data-step={next}>
          <h3>{t(`amb.next.${next}`)}</h3>
          <div className="fields">
            <label>
              {t("amb.at")}
              <input
                type="datetime-local"
                value={at}
                onChange={(e) => setAt(e.target.value)}
                data-step-at
              />
            </label>
            {next === "arrived" && (
              <label>
                {t("amb.distance")}
                <input
                  inputMode="numeric"
                  value={km}
                  onChange={(e) => setKm(e.target.value)}
                  data-distance
                />
              </label>
            )}
          </div>
          <div className="actions">
            <Btn
              className="primary"
              why={
                km.trim() && !(/^\d{1,4}$/.test(km.trim()) && Number(km) <= 5000)
                  ? t("why.distance")
                  : null
              }
              onClick={() => void step()}
              data-next
            >
              {t(`amb.do.${next}`)}
            </Btn>
            {m.status === "on_site" && (
              <button onClick={() => setClosing("no-transport")} data-no-transport>
                {t("amb.noTransport")}
              </button>
            )}
          </div>
        </div>
      )}
      <div className="form">
        <h3>{t("amb.log")}</h3>
        <ul className="plain" data-log>
          {m.events.map((e, i) => (
            <li key={i} data-event={e.kind}>
              <p>
                <strong>{t(`amb.event.${e.kind}`)}</strong>
                {e.kind !== "note" && e.vehicle ? ` · ${e.vehicle}` : ""}
                {e.note ? ` : ${e.note}` : ""}
              </p>
              <p className="muted">
                {showTime(e.at)} · {e.by}
              </p>
            </li>
          ))}
        </ul>
        {m.status !== "cancelled" && (
          <>
            <label>
              {t("amb.note")}
              <textarea
                rows={2}
                maxLength={1000}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                data-note
              />
            </label>
            <div className="actions">
              <Btn
                why={note.trim() ? null : t("why.note")}
                onClick={() =>
                  void post("notes", { note }, t("amb.noted")).then((ok) => {
                    if (ok) setNote("");
                  })
                }
                data-add-note
              >
                {t("amb.addNote")}
              </Btn>
            </div>
          </>
        )}
      </div>
      <VoidDialog
        path={closing ? `/api/ambulance/missions/${id}/${closing}` : null}
        title={t(closing === "cancel" ? "amb.cancel" : "amb.noTransport")}
        help={t(closing === "cancel" ? "amb.cancel.help" : "amb.noTransport.help")}
        action={t(closing === "cancel" ? "amb.cancel" : "amb.noTransport")}
        onClose={() => setClosing("")}
        onDone={() => refresh(t(closing === "cancel" ? "amb.cancelled" : "amb.noTransportDone"))}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ départ */

interface Candidate {
  id: string;
  name: string;
  category: string;
  jobTitle: string;
  onLeave: boolean;
  onDuty: boolean;
  mission: string | null;
}
interface Seat {
  who: string;
  name: string;
  duty: string;
}
const DUTIES = ["driver", "nurse", "physician", "attendant"] as const;
const OTHER = "other";

/** Véhicule et équipage : ce qui n'est pas disponible reste visible, avec sa raison, mais ne se choisit pas. */
function DepartureForm({
  vehicles,
  mission,
  onSend,
}: {
  vehicles: Vehicle[];
  mission?: Mission;
  onSend: (body: object) => Promise<boolean>;
}): ReactNode {
  const live = useLive(
    useCallback(
      async () => (await api<{ members: Candidate[] }>("/api/ambulance/crew")).members,
      [],
    ),
    15_000,
  );
  const [vehicle, setVehicle] = useState(mission?.vehicle?.id ?? "");
  const [seats, setSeats] = useState<Seat[]>(
    mission
      ? mission.crew.map((c) => ({
          who: c.memberId ?? OTHER,
          name: c.memberId ? "" : c.name,
          duty: c.duty,
        }))
      : [{ who: "", name: "", duty: "driver" }],
  );
  const [at, setAt] = useState("");
  const [reason, setReason] = useState("");
  const members = live.data ?? [];
  const seat = (i: number, patch: Partial<Seat>): void =>
    setSeats(seats.map((s, j) => (i === j ? { ...s, ...patch } : s)));
  const own = (number: string | null): boolean => number !== null && number === mission?.number;
  const choices = vehicles.filter((v) => v.status !== "retired");
  const chosen = seats.map((s) => s.who).filter((w) => w && w !== OTHER);
  const why = !vehicle
    ? t(choices.length === 0 ? "amb.fleet.none" : "why.vehicle")
    : seats.some((s) => !s.who || (s.who === OTHER && !s.name.trim()))
      ? t("why.crew")
      : !seats.some((s) => s.duty === "driver")
        ? t("why.driver")
        : new Set(chosen).size !== chosen.length
          ? t("why.crewTwice")
          : mission && reason.trim().length < 5
            ? t("why.reason", { n: 5 })
            : null;
  const option = (c: Candidate): ReactNode => (
    <option key={c.id} value={c.id} disabled={c.onLeave || (c.mission !== null && !own(c.mission))}>
      {[
        c.name,
        c.jobTitle,
        c.onLeave ? t("amb.onLeave") : null,
        c.mission && !own(c.mission) ? t("amb.onMission", { number: c.mission }) : null,
      ]
        .filter(Boolean)
        .join(" · ")}
    </option>
  );
  return (
    <div className="form" data-departure>
      <h3>{t(mission ? "amb.reassign" : "amb.departure")}</h3>
      <ErrorBox error={live.error} />
      <label>
        {t("amb.vehicle")} *
        <select value={vehicle} onChange={(e) => setVehicle(e.target.value)} data-pick-vehicle>
          <option value="">{t("biomed.choose")}</option>
          {choices.map((v) => (
            <option
              key={v.id}
              value={v.id}
              disabled={
                v.status !== "in_service" || (v.mission !== null && !own(v.mission?.number ?? null))
              }
            >
              {[
                v.name,
                v.equipment,
                v.status !== "in_service" ? t(`amb.vehicle.${v.status}`) : null,
                v.mission && !own(v.mission.number)
                  ? t("amb.onMission", { number: v.mission.number })
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </option>
          ))}
        </select>
      </label>
      {seats.map((s, i) => (
        <fieldset key={i} className="multi" data-seat={i}>
          <legend>{t("amb.seat", { n: i + 1 })}</legend>
          <div className="fields">
            <label>
              {t("amb.duty")}
              <select
                value={s.duty}
                onChange={(e) => seat(i, { duty: e.target.value })}
                data-seat-duty
              >
                {DUTIES.map((d) => (
                  <option key={d} value={d}>
                    {t(`amb.duty.${d}`)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("amb.member")} *
              <select
                value={s.who}
                onChange={(e) => seat(i, { who: e.target.value })}
                data-seat-who
              >
                <option value="">{t("biomed.choose")}</option>
                <option value={OTHER}>{t("amb.member.other")}</option>
                {members.some((c) => c.onDuty) && (
                  <optgroup label={t("amb.onDuty")}>
                    {members.filter((c) => c.onDuty).map(option)}
                  </optgroup>
                )}
                {members.some((c) => !c.onDuty) && (
                  <optgroup label={t("amb.offDuty")}>
                    {members.filter((c) => !c.onDuty).map(option)}
                  </optgroup>
                )}
              </select>
            </label>
            {s.who === OTHER && (
              <label>
                {t("amb.member.name")} *
                <input
                  maxLength={120}
                  value={s.name}
                  onChange={(e) => seat(i, { name: e.target.value })}
                  data-seat-name
                />
              </label>
            )}
            {seats.length > 1 && (
              <div className="actions full">
                <button
                  className="ghost"
                  onClick={() => setSeats(seats.filter((_, j) => j !== i))}
                  data-seat-remove
                >
                  {t("common.remove")}
                </button>
              </div>
            )}
          </div>
        </fieldset>
      ))}
      <div className="actions">
        <Btn
          why={seats.length >= 8 ? t("why.crewFull") : null}
          onClick={() => setSeats([...seats, { who: "", name: "", duty: "nurse" }])}
          data-seat-add
        >
          {t("amb.seat.add")}
        </Btn>
      </div>
      {mission ? (
        <label>
          {t("common.reason")} *
          <input
            maxLength={300}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            data-reassign-reason
          />
        </label>
      ) : (
        <label>
          {t("amb.at")}
          <input
            type="datetime-local"
            value={at}
            onChange={(e) => setAt(e.target.value)}
            data-departure-at
          />
        </label>
      )}
      <div className="actions">
        <Btn
          className="primary"
          why={why}
          onClick={() =>
            void onSend({
              vehicleId: vehicle,
              crew: seats.map((s) => ({
                duty: s.duty,
                ...(s.who === OTHER ? { name: s.name } : { memberId: s.who }),
              })),
              ...(mission ? { reason } : at ? { at: `${at}:00+03:00` } : {}),
            })
          }
          data-send
        >
          {t(mission ? "amb.reassign.save" : "amb.departure.save")}
        </Btn>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ registre */

function Register(): ReactNode {
  const [from, setFrom] = useState(todayLocal);
  const [to, setTo] = useState(todayLocal);
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const bad = !from || !to || from > to;
  const live = useLiveFor(
    useCallback(
      async () =>
        bad
          ? null
          : api<{ missions: Mission[]; more: boolean }>(
              `/api/ambulance/missions?from=${from}&to=${to}`,
            ),
      [from, to, bad],
    ),
    30_000,
  );
  useEffect(() => setPicked(null), [from, to]);
  const missions = live.data?.missions ?? [];
  return (
    <Split
      picked={picked}
      list={
        <div className="stack" data-register>
          <div className="fields">
            <label>
              {t("appt.from")}
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} data-from />
            </label>
            <label>
              {t("appt.to")}
              <input type="date" value={to} onChange={(e) => setTo(e.target.value)} data-to />
            </label>
          </div>
          <div className="actions">
            <Btn
              why={
                bad ? t("why.period") : missions.length === 0 ? t("why.noMissionToExport") : null
              }
              onClick={() => {
                setError(null);
                saveCsv(
                  `/api/ambulance/missions?from=${from}&to=${to}&format=csv`,
                  `ambulances-${from}-${to}.csv`,
                ).catch(setError);
              }}
              data-export
            >
              {t("amb.export")}
            </Btn>
          </div>
          <ErrorBox error={error ?? live.error} />
          {!bad && !live.data && !live.error && <Skeleton rows={4} />}
          {live.data && missions.length === 0 && (
            <Empty icon="ambulance">{t("amb.register.none")}</Empty>
          )}
          {live.data?.more && <Callout tone="warn">{t("amb.register.more")}</Callout>}
          <MissionList missions={missions} picked={picked} onPick={setPicked} />
        </div>
      }
    >
      {picked ? (
        <MissionCard key={picked} id={picked} vehicles={[]} onChanged={live.reload} />
      ) : (
        <Empty icon="ambulance" big>
          {t("amb.pick")}
        </Empty>
      )}
    </Split>
  );
}
