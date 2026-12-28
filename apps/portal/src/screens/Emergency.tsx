import { AllergyTools, type Allergy } from "../AllergyTools.tsx";
import { personOf, type Mission } from "../ambulance.tsx";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { DayPicker, SlotPicker, hour, type Appointment } from "../agenda.tsx";
import { usualText, type AppliedLimit } from "../ages.ts";
import { api, can, untilLoaded } from "../api.ts";
import {
  PatientSearch,
  RecordForm,
  RecordTable,
  VoidDialog,
  duration,
  showAge,
  nowLocal,
  showTime,
  todayLocal,
  warningsOf,
  type CareRow,
  type FieldSpec,
  type Person,
} from "../care.tsx";
import { label, t } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import { useChoice } from "../shell/windows.tsx";
import { Outline } from "../outline.tsx";
import {
  Allergies,
  Btn,
  Callout,
  Empty,
  ErrorBox,
  Notice,
  PageHead,
  PatientBand,
  ScrollTable,
  Skeleton,
  Split,
  Tabs,
  confirmAction,
  fdj,
  useDraft,
  useLive,
  useLiveFor,
} from "../ui.tsx";
import { ConsultationPanel, VITALS } from "./Consultation.tsx";
import { ImagingReports, Notifications, OrderForm, Results } from "./Doctor.tsx";
import { NewPatient, UnknownFields, unknownBody, type UnknownPerson } from "./Reception.tsx";

interface Level {
  code: string;
  rank: number;
  labelFr: string;
  labelAr: string;
  targetMinutes: number | null;
  validatedBy: string | null;
  active: boolean;
}
interface Box {
  code: string;
  labelFr: string;
  labelAr: string;
  active: boolean;
}
interface Stay {
  id: string;
  number: string;
  status: string;
  bedCode: string | null;
}
interface Seen {
  status: "draft" | "closed";
  practitionerName: string | null;
}
type Patient = Person & { kind: string };
interface Present {
  encounterId: string;
  patient: Patient | null;
  ticket: string | null;
  queueStatus: string | null;
  arrivedAt: string;
  waitingMinutes: number;
  overdue: boolean;
  boxCode: string | null;
  triage: { levelCode: string | null; complaint: string; at: string } | null;
  consultation: Seen | null;
  lastObservation: { at: string; unusual: boolean } | null;
  decision: { outcome: string; stay: Stay | null } | null;
}
interface Board {
  levels: Level[];
  boxes: Box[];
  patients: Present[];
}
interface Triage {
  id: string;
  levelCode: string | null;
  complaint: string;
  recordedAt: string;
  recordedByName: string | null;
}
interface Observation extends CareRow {
  note: string | null;
  observedAt: string;
  vitals: { kind: string; value: number; unit: string; unusual: boolean }[];
}
interface Decision extends CareRow {
  outcome: Outcome;
  note: string | null;
  destination: string | null;
  happenedAt: string;
  recordedAt: string;
  stay: Stay | null;
  appointment: Appointment | null;
}
interface Visit {
  encounterId: string;
  patient: Patient;
  arrivedAt: string;
  arrivalMode: string | null;
  boxCode: string | null;
  closedAt: string | null;
  /** Ce que l'ambulance a transmis. */
  broughtBy: {
    number: string;
    place: string;
    reason: string;
    vehicle: string | null;
    notes: { note: string; by: string; at: string }[];
  } | null;
  /** Ambulance demandée pour le transfert décidé ici. */
  transferMission: { number: string; status: string } | null;
  consultation: Seen | null;
  triages: Triage[];
  observations: Observation[];
  decisions: Decision[];
  previous: { encounterId: string; arrivedAt: string; outcome: string | null }[];
}
interface Act {
  code: string;
  labelFr: string;
  labelAr: string;
  tariff: number;
}
interface Payer {
  code: string;
  patientShare: number;
  nameFr: string;
  nameAr: string;
}

const MODES = ["walk", "ambulance", "police", "transfer", "other"] as const;
const OUTCOMES = [
  "home",
  "appointment",
  "hospitalized",
  "theatre",
  "transfer",
  "left",
  "death",
] as const;
type Outcome = (typeof OUTCOMES)[number];

export function Emergency(): ReactNode {
  const [tab, setTab] = useState<"board" | "register">("board");
  const [selected, setSelected] = useChoice<string>("emergency");
  const [notice, setNotice] = useState("");
  const [mission, setMission] = useState<Mission | null>(null);
  const live = useLive(
    useCallback(() => api<Board>("/api/emergency/board"), []),
    5000,
  );
  const board = live.data;
  const open = (id: string | null, from: Mission | null = null): void => {
    setNotice("");
    setMission(from);
    setSelected(id);
    setTab("board");
  };
  return (
    <section>
      <PageHead title={t("emer.title")} sub={t("emer.intro")}>
        <button className="primary" onClick={() => open("new")} data-new-arrival>
          <Icon name="plus" size={18} />
          {t("emer.arrival")}
        </button>
      </PageHead>
      <Tabs
        name={t("emer.title")}
        tabs={["board", "register"] as const}
        current={tab}
        onPick={setTab}
        label={(x) => t(`emer.tab.${x}`)}
      />
      <div className="stack">
        <ErrorBox error={live.error} />
        <Notice>{notice}</Notice>
        {can("lab:read") && <Notifications />}
        {tab === "register" ? (
          <Register levels={board?.levels ?? []} onOpen={open} />
        ) : (
          <>
            {board && (
              <Expected
                board={board}
                onRegister={(m) => open("new", m)}
                onLinked={(id) => {
                  open(id);
                  setNotice(t("emer.expected.linked"));
                  void live.reload();
                }}
              />
            )}
            {board && <Summary board={board} onOpen={open} />}
            <Split
              picked={selected}
              list={
                <>
                  <h2>
                    {t("emer.present")}{" "}
                    {board && <span className="badge">{board.patients.length}</span>}
                  </h2>
                  {!board && !live.error && <Skeleton />}
                  {board?.patients.length === 0 && (
                    <Empty icon="emergency">{t("emer.empty")}</Empty>
                  )}
                  <ul className="list">
                    {board?.patients.map((p) => (
                      <li key={p.encounterId}>
                        <Line
                          p={p}
                          board={board}
                          active={selected === p.encounterId}
                          onOpen={() => open(p.encounterId)}
                        />
                      </li>
                    ))}
                  </ul>
                </>
              }
            >
              {selected === "new" ? (
                <Arrival
                  key={mission?.id ?? "direct"}
                  mission={mission}
                  onDone={(id, message) => {
                    open(id);
                    setNotice(message);
                    void live.reload();
                  }}
                />
              ) : selected && board ? (
                <VisitPanel
                  key={selected}
                  id={selected}
                  board={board}
                  onOpen={open}
                  onChanged={async (message) => {
                    setNotice(message);
                    await live.reload();
                  }}
                />
              ) : (
                <Empty icon="emergency" big>
                  {t("emer.pick")}
                </Empty>
              )}
            </Split>
          </>
        )}
      </div>
    </section>
  );
}

type ExpectedMission = Mission & { notes: { note: string; by: string; at: string }[] };
/** Ambulances en route ou à la porte : inscrire la personne avec ce que l'équipage a transmis, ou relier son passage. */
function Expected({
  board,
  onRegister,
  onLinked,
}: {
  board: Board;
  onRegister: (m: Mission) => void;
  onLinked: (encounterId: string) => void;
}): ReactNode {
  const live = useLive(
    useCallback(
      async () => (await api<{ missions: ExpectedMission[] }>("/api/emergency/expected")).missions,
      [],
    ),
    5000,
  );
  const [visit, setVisit] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  if (!live.data?.length) return <ErrorBox error={live.error} />;
  const link = async (m: Mission): Promise<void> => {
    setError(null);
    try {
      const id = visit[m.id] as string;
      await api(`/api/emergency/visits/${id}/ambulance`, {
        method: "POST",
        body: { missionId: m.id },
      });
      onLinked(id);
      await live.reload();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="card" data-expected>
      <h2>
        {t("emer.expected")} <span className="badge go">{live.data.length}</span>
      </h2>
      <ErrorBox error={error ?? live.error} />
      <ul className="plain">
        {live.data.map((m) => (
          <li key={m.id} data-expected-mission={m.number}>
            <p>
              <strong>{m.reason}</strong>{" "}
              <span className={m.status === "arrived" ? "flag abnormal" : "badge"}>
                {t(`amb.status.${m.status}`)}
              </span>{" "}
              {m.urgent && <span className="flag critical">{t("amb.urgent")}</span>}
            </p>
            <p className="muted">
              {[
                personOf(m),
                m.people > 1 ? t("emer.expected.count", { done: m.registered, n: m.people }) : null,
                m.place,
                m.vehicle?.name,
                m.number,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {m.notes.map((n) => (
              <p key={n.at + n.note} data-crew-note>
                {n.note} <span className="muted">{showTime(n.at)}</span>
              </p>
            ))}
            <div className="actions">
              <button className="primary" onClick={() => onRegister(m)} data-expected-register>
                {t("emer.arrival.save")}
              </button>
            </div>
            {board.patients.length > 0 && (
              <details>
                <summary>{t("emer.expected.already")}</summary>
                <div className="form">
                  <label>
                    {t("emer.expected.visit")}
                    <select
                      value={visit[m.id] ?? ""}
                      onChange={(e) => setVisit({ ...visit, [m.id]: e.target.value })}
                      data-expected-visit
                    >
                      <option value="">{t("biomed.choose")}</option>
                      {board.patients.map((p) => (
                        <option key={p.encounterId} value={p.encounterId}>
                          {[p.patient?.name, p.ticket].filter(Boolean).join(" · ")}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="actions">
                    <Btn
                      why={visit[m.id] ? null : t("why.pickPatient")}
                      onClick={() => void link(m)}
                      data-expected-link
                    >
                      {t("emer.expected.link")}
                    </Btn>
                  </div>
                </div>
              </details>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Ce qui attend une action, et l'occupation des box. */
function Summary({ board, onOpen }: { board: Board; onOpen: (id: string) => void }): ReactNode {
  const { patients } = board;
  const counts = {
    untriaged: patients.filter((p) => !p.triage && !p.decision).length,
    unseen: patients.filter((p) => p.triage && !p.consultation && !p.decision).length,
    overdue: patients.filter((p) => p.overdue).length,
    bed: patients.filter((p) => p.decision).length,
  };
  return (
    <div className="card summary" data-summary>
      <ul className="readouts counts">
        {(["untriaged", "unseen", "overdue", "bed"] as const).map((k) => (
          <li
            key={k}
            data-count={k}
            className={counts[k] === 0 ? "quiet" : k === "overdue" ? "late" : undefined}
          >
            <span>{t(`emer.count.${k}`)}</span>
            <strong className="reading">{counts[k]}</strong>
          </li>
        ))}
      </ul>
      <div className="boxes">
        <h2 data-box-count>
          {t("emer.boxes.count", {
            taken: board.boxes.filter((b) => patients.some((p) => p.boxCode === b.code)).length,
            total: board.boxes.length,
          })}
        </h2>
        {board.boxes.length === 0 ? (
          <p className="muted">{t("emer.boxes.none")}</p>
        ) : (
          <div className="bedmap">
            {board.boxes.map((b) => {
              const p = patients.find((x) => x.boxCode === b.code);
              return (
                <div key={b.code} className={p ? "bed taken" : "bed"} data-box={b.code}>
                  <h3>{label(b.labelFr, b.labelAr)}</h3>
                  {p ? (
                    <button className="ghost" onClick={() => onOpen(p.encounterId)}>
                      {p.patient?.name ?? p.ticket}
                    </button>
                  ) : (
                    <p className="muted">{t("emer.box.free")}</p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
      {!board.levels.some((l) => l.active) ? (
        <Callout tone="warn">{t("emer.scale.none")}</Callout>
      ) : (
        board.levels.some((l) => l.active && !l.validatedBy) && (
          <Callout tone="warn">{t("emer.scale.unvalidated")}</Callout>
        )
      )}
    </div>
  );
}

function LevelBadge({ level }: { level: Level | undefined }): ReactNode {
  if (!level) return <span className="badge">{t("emer.noLevel")}</span>;
  return (
    <span className={level.rank === 1 ? "flag critical" : "badge go"} data-level={level.code}>
      {label(level.labelFr, level.labelAr)}
    </span>
  );
}

function Line({
  p,
  board,
  active,
  onOpen,
}: {
  p: Present;
  board: Board;
  active: boolean;
  onOpen: () => void;
}): ReactNode {
  const box = board.boxes.find((b) => b.code === p.boxCode);
  return (
    <button
      className={active ? "row active" : "row"}
      aria-current={active ? "true" : undefined}
      onClick={onOpen}
      data-visit={p.encounterId}
    >
      <span className="row-top">
        <strong>{p.patient?.name}</strong>
        <span className="code">{p.ticket ?? p.patient?.identifier}</span>
      </span>
      {p.triage && <span className="muted clip">{p.triage.complaint}</span>}
      <span className="row-flags">
        {p.triage ? (
          <LevelBadge level={board.levels.find((l) => l.code === p.triage?.levelCode)} />
        ) : (
          !p.decision && <span className="flag abnormal">{t("emer.toTriage")}</span>
        )}
        <span className="muted">{duration(p.waitingMinutes)}</span>
        {p.overdue && <span className="flag critical">{t("emer.overdue")}</span>}
        {box && <span className="badge">{label(box.labelFr, box.labelAr)}</span>}
        {p.lastObservation?.unusual && (
          <span className="flag abnormal">{t("emer.unusualVitals")}</span>
        )}
        {p.consultation && !p.decision && (
          <span className="badge">{t(`emer.seen.${p.consultation.status}`)}</span>
        )}
        {p.decision && (
          <span className="badge go">
            {t(`emer.waiting.${p.decision.outcome === "theatre" ? "theatre" : "bed"}`)}
          </span>
        )}
        {p.patient?.kind === "provisional" && (
          <span className="flag abnormal">{t("patient.unconfirmed")}</span>
        )}
        {p.queueStatus === "left" && <span className="flag abnormal">{t("emer.leftQueue")}</span>}
      </span>
    </button>
  );
}

/* ------------------------------------------------------------------ arrivée */

type Kind = "known" | "new" | "unknown";

/** Arrivée enregistrée par les urgences : patient connu, nouveau dossier, ou personne non identifiée. */
function Arrival({
  mission,
  onDone,
}: {
  /** Ambulance qui amène la personne : ce que l'équipage a transmis remplit le formulaire. */
  mission: Mission | null;
  onDone: (id: string, message: string) => void;
}): ReactNode {
  // La deuxième personne d'une même ambulance n'est pas celle décrite à l'appel.
  const told = mission && mission.registered === 0 ? mission : null;
  const [kind, setKind] = useState<Kind>(told && !told.patient ? "unknown" : "known");
  const [patient, setPatient] = useState<{ id: string; name: string } | null>(
    told?.patient ? { id: told.patient.id, name: told.patient.name } : null,
  );
  const [unknown, setUnknown] = useState<UnknownPerson>({
    sex: told?.sex ?? "",
    age: told && told.estimatedAge !== null ? String(told.estimatedAge) : "",
    note: told?.personNote ?? "",
  });
  const [draft, setDraft] =
    useDraft<Parameters<typeof NewPatient>[0]["draft"]>("emergency-patient");
  const [mode, setMode] = useState(
    mission ? (mission.kind === "incoming" ? "transfer" : "ambulance") : "",
  );
  const [payers, setPayers] = useState<Payer[]>([]);
  const [acts, setActs] = useState<Act[] | null>(null);
  const [payer, setPayer] = useState("");
  const [act, setAct] = useState("");
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    return untilLoaded(
      () =>
        Promise.all([
          api<Payer[]>("/api/catalog/payers"),
          api<Act[]>("/api/catalog/acts?department=URG&category=consultation"),
        ]).then(([p, a]) => {
          setPayers(p);
          // Sans couverture connue, le patient paie lui-même : jamais une assurance choisie à sa place.
          setPayer((p.find((x) => x.patientShare === 1) ?? p[0])?.code ?? "");
          setActs(a);
          setAct(a[0]?.code ?? "");
        }),
      setError,
    );
  }, []);
  const pick = async (id: string): Promise<void> => {
    try {
      const b = await api<{ name: string }>(`/api/patients/${id}/banner`);
      setPatient({ id, name: b.name });
    } catch (e) {
      setError(e);
    }
  };
  const age = unknownBody(unknown);
  const save = async (): Promise<void> => {
    setError(null);
    try {
      const r = await api<{ encounterId: string; ticket: string | null }>(
        "/api/emergency/arrivals",
        {
          method: "POST",
          body: {
            ...(kind === "unknown" ? { unknown: age } : { patientId: patient?.id }),
            payerCode: payer,
            actCode: act,
            ...(mode ? { arrivalMode: mode } : {}),
            ...(mission ? { missionId: mission.id } : {}),
          },
        },
      );
      onDone(r.encounterId, t("emer.arrival.done", { ticket: r.ticket ?? "" }));
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="card form" data-arrival>
      <h2>{t("emer.arrival")}</h2>
      <p className="muted">{t("emer.arrival.help")}</p>
      {mission && (
        <Callout tone="info">
          {t("emer.arrival.mission", { number: mission.number, reason: mission.reason })}
        </Callout>
      )}
      <div className="segmented" role="radiogroup" aria-label={t("emer.arrival.who")}>
        {(["known", "new", "unknown"] as const).map((k) => (
          <label key={k}>
            <input
              type="radio"
              name="arrival-kind"
              value={k}
              checked={kind === k}
              onChange={() => {
                setKind(k);
                setPatient(null);
              }}
            />
            {t(`emer.arrival.${k}`)}
          </label>
        ))}
      </div>
      {kind === "unknown" ? (
        <UnknownFields value={unknown} onChange={setUnknown} />
      ) : patient ? (
        <p className="picked">
          <strong>{patient.name}</strong>{" "}
          <button className="ghost" onClick={() => setPatient(null)}>
            {t("agenda.changePatient")}
          </button>
        </p>
      ) : kind === "known" ? (
        <PatientSearch label={t("reception.search")} living onPick={(id) => void pick(id)} />
      ) : (
        <NewPatient
          draft={draft}
          onDraft={setDraft}
          onCreated={(p) => void pick(p.id)}
          onCancel={() => {
            setDraft(null);
            setKind("known");
          }}
        />
      )}
      <div className="fields">
        <label>
          {t("emer.mode")}
          <select value={mode} onChange={(e) => setMode(e.target.value)} data-field="arrivalMode">
            <option value="">{t("forms.unanswered")}</option>
            {MODES.map((m) => (
              <option key={m} value={m}>
                {t(`emer.mode.${m}`)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("reception.payer")}
          <select value={payer} onChange={(e) => setPayer(e.target.value)}>
            {payers.map((p) => (
              <option key={p.code} value={p.code}>
                {label(p.nameFr, p.nameAr)}
              </option>
            ))}
          </select>
        </label>
        <label className="full">
          {t("reception.act")}
          <select value={act} onChange={(e) => setAct(e.target.value)}>
            {acts?.map((a) => (
              <option key={a.code} value={a.code}>
                {label(a.labelFr, a.labelAr)} · {fdj(a.tariff)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {acts?.length === 0 && <Callout tone="warn">{t("emer.noAct")}</Callout>}
      <ErrorBox error={error} />
      <div className="actions">
        <Btn
          className="primary"
          why={
            kind !== "unknown" && !patient
              ? t("why.pickPatient")
              : age === null && kind === "unknown"
                ? t("why.age")
                : !act || !payer
                  ? t("why.fields")
                  : null
          }
          onClick={() => void save()}
          data-save-arrival
        >
          {t("emer.arrival.save")}
        </Btn>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ dossier du passage */

function VisitPanel({
  id,
  board,
  onChanged,
  onOpen,
}: {
  id: string;
  board: Board;
  onChanged: (message: string) => Promise<void>;
  onOpen: (id: string) => void;
}): ReactNode {
  const live = useLive(useCallback(() => api<Visit>(`/api/emergency/visits/${id}`), [id]));
  const visit = live.data;
  const patientId = visit?.patient.id;
  const banner = useLive(
    useCallback(
      () =>
        patientId
          ? api<{ age: number | null; ageEstimated?: boolean; allergies: Allergy[] }>(
              `/api/patients/${patientId}/banner`,
            )
          : Promise.resolve(null),
      [patientId],
    ),
  );
  const [voiding, setVoiding] = useState<string | null>(null);
  if (!visit) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={6} />;
  const done = async (message = t("care.saved")): Promise<void> => {
    await Promise.all([live.reload(), onChanged(message)]);
  };
  const isOpen = visit.closedAt === null;
  const current = visit.decisions.find((d) => !d.voidedAt);
  const entry = {
    id: visit.encounterId,
    ticket: "",
    status: "in_consultation",
    priority: 0,
    waitingMinutes: 0,
    patientId: visit.patient.id,
    encounterId: visit.encounterId,
  };
  return (
    <div className="stack" data-visit-panel={isOpen ? "open" : "closed"}>
      <PatientBand
        name={visit.patient.name}
        id={visit.patient.identifier}
        deceasedAt={visit.patient.deceasedAt}
        meta={[
          showAge(banner.data),
          t("emer.arrivedAt", { at: showTime(visit.arrivedAt) }),
          visit.arrivalMode ? t(`emer.mode.${visit.arrivalMode}`) : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      >
        <Allergies list={banner.data?.allergies} />
        <Outline />
      </PatientBand>
      <Journey visit={visit} decided={current !== undefined} />
      <ErrorBox error={live.error ?? banner.error} />
      {visit.patient.kind === "provisional" && <Callout tone="warn">{t("emer.identity")}</Callout>}
      {visit.closedAt && !current && <Callout tone="warn">{t("emer.closedWithout")}</Callout>}
      {current && (
        <Outcome
          d={current}
          waiting={isOpen}
          declared={Boolean(visit.patient.deceasedAt)}
          onVoid={setVoiding}
        />
      )}
      {current?.outcome === "transfer" && <TransferAmbulance visit={visit} onSaved={done} />}
      {visit.broughtBy && (
        <div className="card" data-brought-by={visit.broughtBy.number}>
          <h3>{t("emer.brought")}</h3>
          <p>{visit.broughtBy.reason}</p>
          <p className="muted">
            {[visit.broughtBy.place, visit.broughtBy.vehicle, visit.broughtBy.number]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {visit.broughtBy.notes.length > 0 && (
            <ul className="plain">
              {visit.broughtBy.notes.map((n) => (
                <li key={n.at + n.note}>
                  {n.note}{" "}
                  <span className="muted">
                    {showTime(n.at)} · {n.by}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {isOpen && (
        <>
          {!current && <TriageForm visit={visit} levels={board.levels} onSaved={done} />}
          <BoxChoice visit={visit} board={board} onSaved={done} />
        </>
      )}
      <Triages list={visit.triages} levels={board.levels} />
      <Surveillance
        visit={visit}
        open={isOpen}
        onSaved={done}
        onVoid={(x) => setVoiding(`/api/emergency/observations/${x}/void`)}
      />
      <AllergyTools
        patientId={visit.patient.id}
        list={banner.data?.allergies}
        onChanged={banner.reload}
      />
      {isOpen && (
        <details className="card" data-medical open={visit.consultation?.status === "draft"}>
          <summary>{t("emer.exam")}</summary>
          {can("lab:read") && <Results patientId={visit.patient.id} />}
          {can("imaging:read") && <ImagingReports patientId={visit.patient.id} />}
          <ConsultationPanel
            patientId={visit.patient.id}
            encounterId={visit.encounterId}
            departmentCode="URG"
          />
        </details>
      )}
      {isOpen && can("order:place") && (
        <details className="card" data-orders>
          <summary>{t("emer.orders")}</summary>
          <OrderForm entry={entry} onSent={(m) => void done(m)} />
        </details>
      )}
      {isOpen && !current && <DecisionForm visit={visit} onSaved={done} />}
      {visit.previous.length > 0 && (
        <div className="card">
          <h3>{t("emer.previous")}</h3>
          <ul className="plain">
            {visit.previous.map((v) => (
              <li key={v.encounterId}>
                <button className="ghost" onClick={() => onOpen(v.encounterId)}>
                  {showTime(v.arrivedAt)}
                </button>{" "}
                {v.outcome ? t(`emer.out.${v.outcome}`) : t("emer.noOutcome")}
              </li>
            ))}
          </ul>
        </div>
      )}
      <VoidDialog path={voiding} onClose={() => setVoiding(null)} onDone={() => done()} />
    </div>
  );
}

/** Où en est le passage : tri, examen, décision. Chaque étape porte son état en toutes lettres (lecteurs d'écran) et en signe. */
function Journey({ visit, decided }: { visit: Visit; decided: boolean }): ReactNode {
  const done = {
    triage: visit.triages.length > 0,
    exam: visit.consultation?.status === "closed",
    decision: decided,
  };
  const steps = ["triage", "exam", "decision"] as const;
  // Un passage fermé n'a plus d'étape en cours ; un examen peut commencer avant le tri.
  const now = visit.closedAt
    ? undefined
    : visit.consultation?.status === "draft"
      ? "exam"
      : steps.find((s) => !done[s]);
  return (
    <ol className="journey" aria-label={t("emer.journey")} data-journey>
      {steps.map((s, i) => {
        const state = done[s] ? "done" : s === now ? "now" : "todo";
        return (
          <li key={s} data-state={state} aria-current={s === now ? "step" : undefined}>
            <span className="journey-mark" aria-hidden="true">
              {done[s] ? <Icon name="check" size={16} /> : i + 1}
            </span>
            <span>
              {t(`emer.step.${s}`)} <small>{t(`emer.step.${state}`)}</small>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

interface TriageDraft {
  level: string;
  complaint: string;
  mode: string;
}

function TriageForm({
  visit,
  levels,
  onSaved,
}: {
  visit: Visit;
  levels: Level[];
  onSaved: () => Promise<void>;
}): ReactNode {
  const active = levels.filter((l) => l.active);
  const again = visit.triages.length > 0;
  const [draft, setDraft] = useDraft<TriageDraft>(`triage:${visit.encounterId}`);
  const [error, setError] = useState<unknown>(null);
  const v = draft ?? {
    level: "",
    // Premier tri : le motif transmis par l'ambulance, à relire et à corriger.
    complaint: again ? "" : (visit.broughtBy?.reason ?? ""),
    mode: visit.arrivalMode ?? "",
  };
  const set = (patch: Partial<TriageDraft>): void => setDraft({ ...v, ...patch });
  const save = async (): Promise<void> => {
    setError(null);
    try {
      await api(`/api/emergency/visits/${visit.encounterId}/triages`, {
        method: "POST",
        body: {
          complaint: v.complaint.trim(),
          ...(v.level ? { levelCode: v.level } : {}),
          ...(v.mode ? { arrivalMode: v.mode } : {}),
        },
      });
      setDraft(null);
      await onSaved();
    } catch (e) {
      setError(e);
    }
  };
  const form = (
    <div className="form" data-triage-form>
      {active.length > 0 && (
        <fieldset className="levels">
          <legend>{t("emer.level")} *</legend>
          {active.map((l) => (
            <label key={l.code} data-pick-level={l.code}>
              <input
                type="radio"
                name={`level-${visit.encounterId}`}
                checked={v.level === l.code}
                onChange={() => set({ level: l.code })}
              />
              <span>
                {label(l.labelFr, l.labelAr)}
                {l.validatedBy && l.targetMinutes !== null && (
                  <small>{t("emer.level.target", { n: l.targetMinutes })}</small>
                )}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="fields">
        <label className="full">
          {t("emer.complaint")} *
          <textarea
            rows={2}
            maxLength={500}
            value={v.complaint}
            onChange={(e) => set({ complaint: e.target.value })}
            data-field="complaint"
          />
        </label>
        <label>
          {t("emer.mode")}
          <select value={v.mode} onChange={(e) => set({ mode: e.target.value })}>
            <option value="">{t("forms.unanswered")}</option>
            {MODES.map((m) => (
              <option key={m} value={m}>
                {t(`emer.mode.${m}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <ErrorBox error={error} />
      <div className="actions">
        <Btn
          className="primary"
          why={
            active.length > 0 && !v.level
              ? t("why.level")
              : v.complaint.trim()
                ? null
                : t("why.complaint")
          }
          onClick={() => void save()}
          data-save-triage
        >
          {t("emer.triage.save")}
        </Btn>
      </div>
    </div>
  );
  return again ? (
    <details className="card" data-retriage>
      <summary>{t("emer.triage.again")}</summary>
      {form}
    </details>
  ) : (
    <div className="card">
      <h3>{t("emer.triage")}</h3>
      {form}
    </div>
  );
}

function Triages({ list, levels }: { list: Triage[]; levels: Level[] }): ReactNode {
  if (list.length === 0) return null;
  return (
    <div className="card" data-triages>
      <h3>{t("emer.triages")}</h3>
      <ul className="plain">
        {list.map((x) => (
          <li key={x.id}>
            <LevelBadge level={levels.find((l) => l.code === x.levelCode)} /> {x.complaint}
            <br />
            <span className="muted">
              {showTime(x.recordedAt)} · {x.recordedByName ?? "—"}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function BoxChoice({
  visit,
  board,
  onSaved,
}: {
  visit: Visit;
  board: Board;
  onSaved: () => Promise<void>;
}): ReactNode {
  const [error, setError] = useState<unknown>(null);
  const move = async (code: string): Promise<void> => {
    setError(null);
    try {
      await api(`/api/emergency/visits/${visit.encounterId}/box`, {
        method: "PUT",
        body: { boxCode: code || null },
      });
    } catch (e) {
      setError(e);
      return;
    }
    await onSaved();
  };
  const taken = (code: string): boolean =>
    board.patients.some((p) => p.boxCode === code && p.encounterId !== visit.encounterId);
  return (
    <div className="card form">
      <label>
        {t("emer.box")}
        <select
          value={visit.boxCode ?? ""}
          onChange={(e) => void move(e.target.value)}
          data-box-choice
        >
          <option value="">{t("emer.box.none")}</option>
          {board.boxes.map((b) => (
            <option key={b.code} value={b.code} disabled={taken(b.code)}>
              {label(b.labelFr, b.labelAr)}
              {taken(b.code) ? ` · ${t("emer.box.taken")}` : ""}
            </option>
          ))}
        </select>
      </label>
      <ErrorBox error={error} />
    </div>
  );
}

const OBSERVATION: FieldSpec[] = [
  { key: "observedAt", label: "emer.observedAt", type: "datetime", required: true },
  ...VITALS.map((k): FieldSpec => ({ key: k, label: `consult.vital.${k}`, type: "number" })),
  { key: "note", label: "emer.note", type: "text" },
];

/**
 * Dernière valeur de chaque constante, avec sa courbe depuis l'arrivée. Une valeur plus ancienne que le dernier relevé porte
 * son heure : elle ne doit pas passer pour actuelle. Les relevés annulés n'entrent jamais ici.
 */
function LatestVitals({ list }: { list: Observation[] }): ReactNode {
  const kept = list
    .filter((o) => !o.voidedAt)
    .sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
  const last = kept.at(-1);
  if (!last) return null;
  return (
    <div className="stack" data-latest-vitals>
      <p className="muted">{t("emer.latest", { at: showTime(last.observedAt) })}</p>
      <ul className="readouts vitals">
        {VITALS.map((kind) => {
          const series = kept.flatMap((o) =>
            o.vitals.filter((v) => v.kind === kind).map((v) => ({ ...v, at: o.observedAt })),
          );
          const v = series.at(-1);
          if (!v) return null;
          return (
            <li key={kind} className={v.unusual ? "unusual" : undefined} data-latest={kind}>
              <span>{t(`consult.vital.${kind}`)}</span>
              <strong className="reading">{v.value.toLocaleString("fr-FR")}</strong>
              {v.unusual && <span className="flag abnormal">{t("emer.unusualValue")}</span>}
              {v.at !== last.observedAt && <small className="muted">{showTime(v.at)}</small>}
              <Spark values={series.map((x) => x.value)} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Allure d'une constante, sans échelle : le tableau dessous porte les valeurs. */
function Spark({ values }: { values: number[] }): ReactNode {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const span = Math.max(...values) - min || 1;
  const at = (v: number, i: number): string =>
    `${(3 + (i / (values.length - 1)) * 94).toFixed(1)} ${(21 - ((v - min) / span) * 18).toFixed(1)}`;
  return (
    <svg className="spark" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
      <path d={`M${values.map(at).join("L")}`} />
    </svg>
  );
}

/** Surveillance répétée : constantes et transmissions, tant que le patient est aux urgences. */
function Surveillance({
  visit,
  open,
  onSaved,
  onVoid,
}: {
  visit: Visit;
  open: boolean;
  onSaved: () => Promise<void>;
  onVoid: (id: string) => void;
}): ReactNode {
  const rows = visit.observations.map((o) => ({
    ...o,
    ...Object.fromEntries(o.vitals.map((v) => [v.kind, v.value])),
  }));
  const save = async (values: Record<string, unknown>): Promise<string | null> => {
    const { observedAt, note, ...rest } = values;
    const vitals = Object.entries(rest).map(([kind, value]) => ({ kind, value }));
    const send = (confirm: boolean): Promise<unknown> =>
      api(`/api/emergency/visits/${visit.encounterId}/observations`, {
        method: "POST",
        body: { observedAt, note, vitals, confirm },
      });
    try {
      await send(false);
    } catch (e) {
      const kinds = warningsOf(e, "value_needs_confirmation", "kinds");
      if (!kinds) throw e;
      const limits =
        (e as { details?: { limits?: AppliedLimit[] } }).details?.limits?.filter(Boolean) ?? [];
      const names = kinds
        .map((k) => {
          const l = limits.find((x) => x.kind === k);
          return `${t(`consult.vital.${k}`)}${l ? ` (${usualText(l)})` : ""}`;
        })
        .join(", ");
      if (!(await confirmAction(t("emer.unusual", { names }), t("consult.vital.confirm"))))
        return null;
      await send(true);
    }
    await onSaved();
    return t("care.saved");
  };
  return (
    <div className="card" data-surveillance>
      <h3>{t("emer.surveillance")}</h3>
      <LatestVitals list={visit.observations} />
      <RecordTable
        rows={rows}
        fields={OBSERVATION}
        {...(open ? { onVoid } : {})}
        extra={{
          head: t("emer.watch"),
          cell: (r) =>
            (r.vitals as Observation["vitals"])
              .filter((v) => v.unusual)
              .map((v) => t(`consult.vital.${v.kind}`))
              .join(", ") || "—",
        }}
      />
      {open && (
        <details open={visit.observations.length === 0}>
          <summary>{t("emer.observe")}</summary>
          <RecordForm
            draftKey={`observation:${visit.encounterId}`}
            fields={OBSERVATION}
            initial={() => ({ observedAt: nowLocal() })}
            submit={t("emer.observe.save")}
            onSubmit={save}
          />
        </details>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ décision */

function Outcome({
  d,
  waiting,
  declared,
  onVoid,
}: {
  d: Decision;
  /** Décès inscrit au registre : la décision ne s'annule plus d'ici. */
  declared: boolean;
  waiting: boolean;
  onVoid: (path: string) => void;
}): ReactNode {
  return (
    <div className="card" data-decision={d.outcome}>
      <h3>
        {t("emer.decision")} : {t(`emer.out.${d.outcome}`)}
      </h3>
      <p className="muted">
        {showTime(d.happenedAt)} · {d.recordedByName ?? "—"}
      </p>
      {d.destination && <p>{t("emer.to", { place: d.destination })}</p>}
      {d.appointment && (
        <p>
          {t(d.appointment.status === "cancelled" ? "emer.rdvCancelled" : "emer.rdvAt", {
            date: showTime(d.appointment.startsAt).slice(0, 10),
            time: hour(d.appointment.startsAt),
          })}
        </p>
      )}
      {d.stay && (
        <p>
          {t("emer.stay", { number: d.stay.number })} ·{" "}
          {d.stay.bedCode
            ? t("emer.stay.bed", { bed: d.stay.bedCode })
            : t(`emer.stay.${waiting ? "waiting" : "closed"}`)}
        </p>
      )}
      {d.note && <p>{d.note}</p>}
      {d.outcome === "death" && declared ? (
        <p className="muted">{t("deaths.voidByAdmin")}</p>
      ) : (
        can("emergency:decide") &&
        !d.stay?.bedCode && (
          <button
            className="quiet-danger"
            onClick={() => onVoid(`/api/emergency/decisions/${d.id}/void`)}
            data-void-decision
          >
            {t("emer.decision.void")}
          </button>
        )
      )}
    </div>
  );
}
/** Transfert décidé : l'ambulance se demande d'ici, avec le patient et la destination de la décision. */
function TransferAmbulance({
  visit,
  onSaved,
}: {
  visit: Visit;
  onSaved: (message: string) => Promise<void>;
}): ReactNode {
  const [note, setNote] = useState("");
  const [urgent, setUrgent] = useState("");
  const [error, setError] = useState<unknown>(null);
  const m = visit.transferMission;
  const asked = m && m.status !== "cancelled" && m.status !== "no_transport";
  const send = async (): Promise<void> => {
    setError(null);
    try {
      const saved = await api<Mission>(
        `/api/emergency/visits/${visit.encounterId}/transfer-ambulance`,
        { method: "POST", body: { urgent: urgent === "yes", note } },
      );
      await onSaved(t("amb.called", { number: saved.number }));
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="card form" data-transfer-ambulance={m?.status ?? "none"}>
      <h3>{t("emer.transfer.ambulance")}</h3>
      {m && (
        <p>
          <span className="code">{m.number}</span> · {t(`amb.status.${m.status}`)}
        </p>
      )}
      {!asked && can("emergency:write") && (
        <>
          <div className="fields">
            <label className="full">
              {t("emer.transfer.note")} *
              <textarea
                rows={2}
                maxLength={500}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                data-transfer-note
              />
            </label>
            <label>
              {t("amb.urgency")} *
              <select
                value={urgent}
                onChange={(e) => setUrgent(e.target.value)}
                data-transfer-urgent
              >
                <option value="">{t("biomed.choose")}</option>
                <option value="yes">{t("amb.urgent")}</option>
                <option value="no">{t("amb.notUrgent")}</option>
              </select>
            </label>
          </div>
          <ErrorBox error={error} />
          <div className="actions">
            <Btn
              why={!note.trim() ? t("why.transferNote") : urgent ? null : t("why.urgent")}
              onClick={() => void send()}
              data-transfer-ask
            >
              {t("emer.transfer.ask")}
            </Btn>
          </div>
        </>
      )}
    </div>
  );
}

interface DecisionDraft {
  outcome: Outcome | "";
  note: string;
  destination: string;
  act: string;
  vital: boolean;
  why: string;
  at: string;
  /** Médico-légal : « oui », « non », ou vide tant que ce n'est pas dit. */
  legal: string;
}
const NO_DECISION: DecisionDraft = {
  outcome: "",
  note: "",
  destination: "",
  act: "",
  vital: false,
  why: "",
  at: "",
  legal: "",
};

function DecisionForm({
  visit,
  onSaved,
}: {
  visit: Visit;
  onSaved: (message: string) => Promise<void>;
}): ReactNode {
  const [draft, setDraft] = useDraft<DecisionDraft>(`decision:${visit.encounterId}`);
  const [slot, setSlot] = useState<{ practitionerId: string; startsAt: string } | null>(null);
  const [version, setVersion] = useState(0);
  const [theatreActs, setTheatreActs] = useState<Act[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const v = draft ?? NO_DECISION;
  const set = (patch: Partial<DecisionDraft>): void => setDraft({ ...v, ...patch });
  // L'infirmier note seulement un départ sans attendre ; le reste est une décision médicale.
  const choices = can("emergency:decide") ? OUTCOMES : (["left"] as const);
  const theatre = v.outcome === "theatre";
  useEffect(() => {
    if (!theatre || theatreActs) return;
    return untilLoaded(
      () => api<Act[]>("/api/catalog/acts?department=BLOC").then(setTheatreActs),
      setError,
    );
  }, [theatre, theatreActs]);
  const stay = theatre || v.outcome === "hospitalized";
  const why = !v.outcome
    ? t("why.outcome")
    : v.outcome === "appointment" && !slot
      ? t("why.slot")
      : theatre && !v.act
        ? t("why.operation")
        : stay && v.vital && v.why.trim().length < 10
          ? t("why.emergencyWhy")
          : v.outcome === "transfer" && !v.destination.trim()
            ? t("why.destination")
            : v.outcome === "death" && !v.at
              ? t("why.deathTime")
              : null;
  const save = async (): Promise<void> => {
    setError(null);
    const ok = await confirmAction(
      t(v.outcome === "death" ? "deaths.confirm" : "emer.decide.confirm", {
        outcome: t(`emer.out.${v.outcome}`),
        name: visit.patient.name,
      }),
      t("emer.decide.save"),
    );
    if (!ok) return;
    try {
      const r = await api<{ consultationOpen: boolean }>(
        `/api/emergency/visits/${visit.encounterId}/decisions`,
        {
          method: "POST",
          body: {
            outcome: v.outcome,
            ...(v.note.trim() ? { note: v.note.trim() } : {}),
            ...(v.outcome === "appointment" ? slot : {}),
            ...(theatre ? { acts: [v.act] } : {}),
            ...(stay && v.vital ? { vitalEmergency: v.why.trim() } : {}),
            ...(v.outcome === "transfer" ? { destination: v.destination.trim() } : {}),
            ...(v.outcome === "death"
              ? {
                  happenedAt: `${v.at}:00+03:00`,
                  ...(v.legal ? { medicoLegal: v.legal === "true" } : {}),
                }
              : {}),
          },
        },
      );
      setDraft(null);
      await onSaved(
        [
          t(stay ? (v.vital ? "emer.done.vital" : "emer.done.stay") : "emer.done.out"),
          r.consultationOpen ? t("emer.done.consultation") : "",
        ]
          .filter(Boolean)
          .join(" "),
      );
    } catch (e) {
      setError(e);
      // Créneau pris entre-temps : la grille se relit, le patient et la note restent.
      setSlot(null);
      setVersion((n) => n + 1);
    }
  };
  return (
    <div className="card form" data-decision-form>
      <h3>{t("emer.decide")}</h3>
      <fieldset className="levels">
        <legend>{t("emer.decide.which")}</legend>
        {choices.map((o) => (
          <label key={o} data-outcome={o}>
            <input
              type="radio"
              name={`outcome-${visit.encounterId}`}
              checked={v.outcome === o}
              onChange={() => set({ outcome: o })}
            />
            <span>{t(`emer.out.${o}`)}</span>
          </label>
        ))}
      </fieldset>
      {!can("emergency:decide") && <p className="muted">{t("emer.decide.nurse")}</p>}
      {v.outcome === "appointment" && (
        <SlotPicker picked={slot} onPick={setSlot} version={version} />
      )}
      {theatre && (
        <label>
          {t("emer.operation")} *
          <select value={v.act} onChange={(e) => set({ act: e.target.value })} data-field="act">
            <option value="">{t("emer.operation.choose")}</option>
            {theatreActs?.map((a) => (
              <option key={a.code} value={a.code}>
                {label(a.labelFr, a.labelAr)} · {fdj(a.tariff)}
              </option>
            ))}
          </select>
        </label>
      )}
      {theatre && theatreActs?.length === 0 && (
        <Callout tone="warn">{t("emer.operation.none")}</Callout>
      )}
      {stay && (
        <>
          <p className="muted">{t("emer.stay.help")}</p>
          <div className={v.vital ? "emergency on" : "emergency"}>
            <label className="checks">
              <input
                type="checkbox"
                checked={v.vital}
                onChange={(e) => set({ vital: e.target.checked })}
                data-emergency
              />
              {t("emer.vital")}
            </label>
            {v.vital && (
              <label>
                {t("doctor.emergency.why")}
                <input
                  value={v.why}
                  onChange={(e) => set({ why: e.target.value })}
                  data-emergency-why
                />
              </label>
            )}
          </div>
        </>
      )}
      {v.outcome === "transfer" && (
        <label>
          {t("emer.destination")} *
          <input
            value={v.destination}
            maxLength={200}
            onChange={(e) => set({ destination: e.target.value })}
            data-field="destination"
          />
        </label>
      )}
      {v.outcome === "death" && (
        <label>
          {t("emer.deathTime")} *
          <input
            type="datetime-local"
            max={nowLocal()}
            value={v.at}
            onChange={(e) => set({ at: e.target.value })}
            data-field="at"
          />
        </label>
      )}
      {v.outcome === "death" && (
        <>
          <label>
            {t("deaths.legal")}
            <select
              value={v.legal}
              onChange={(e) => set({ legal: e.target.value })}
              data-field="legal"
            >
              <option value="">{t("deaths.legal.unknown")}</option>
              <option value="true">{t("common.yes")}</option>
              <option value="false">{t("common.no")}</option>
            </select>
          </label>
          <Callout tone="warn">{t("deaths.effects")}</Callout>
        </>
      )}
      {v.outcome && (
        <label>
          {t("emer.decide.note")}
          <textarea
            rows={3}
            value={v.note}
            onChange={(e) => set({ note: e.target.value })}
            data-field="decisionNote"
          />
        </label>
      )}
      <ErrorBox error={error} />
      <div className="actions">
        <Btn className="primary" why={why} onClick={() => void save()} data-save-decision>
          {t("emer.decide.save")}
        </Btn>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ registre */

interface RegisterLine {
  encounterId: string;
  patient: Patient | null;
  arrivedAt: string;
  closedAt: string | null;
  levelCode: string | null;
  outcome: string | null;
  decidedBy: string | null;
}

function Register({
  levels,
  onOpen,
}: {
  levels: Level[];
  onOpen: (id: string) => void;
}): ReactNode {
  const [date, setDate] = useState(todayLocal);
  const live = useLiveFor(
    useCallback(
      async () =>
        (await api<{ visits: RegisterLine[] }>(`/api/emergency/register?date=${date}`)).visits,
      [date],
    ),
    15_000,
  );
  return (
    <div className="stack" data-register>
      <DayPicker date={date} onChange={setDate} />
      <ErrorBox error={live.error} />
      {!live.data && !live.error && <Skeleton />}
      {live.data?.length === 0 && <Empty icon="emergency">{t("emer.register.empty")}</Empty>}
      {live.data && live.data.length > 0 && (
        <ScrollTable>
          <table className="table">
            <thead>
              <tr>
                <th>{t("emer.register.arrival")}</th>
                <th>{t("doctor.patient")}</th>
                <th>{t("emer.level")}</th>
                <th>{t("emer.register.outcome")}</th>
                <th>{t("emer.register.leftAt")}</th>
                <th>{t("care.by")}</th>
              </tr>
            </thead>
            <tbody>
              {live.data.map((v) => {
                const level = levels.find((l) => l.code === v.levelCode);
                return (
                  <tr key={v.encounterId}>
                    <td>{hour(v.arrivedAt)}</td>
                    <td>
                      <button className="ghost" onClick={() => onOpen(v.encounterId)}>
                        {v.patient?.name}
                      </button>{" "}
                      <span className="code">{v.patient?.identifier}</span>
                    </td>
                    <td>{level ? label(level.labelFr, level.labelAr) : "—"}</td>
                    <td>
                      {v.outcome
                        ? t(`emer.out.${v.outcome}`)
                        : t(v.closedAt ? "emer.noOutcome" : "emer.stillHere")}
                    </td>
                    <td>{v.closedAt ? showTime(v.closedAt) : "—"}</td>
                    <td>{v.decidedBy ?? "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScrollTable>
      )}
    </div>
  );
}
