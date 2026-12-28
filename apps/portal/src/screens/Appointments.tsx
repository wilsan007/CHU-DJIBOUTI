import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  DayName,
  DayPicker,
  PractitionerSelect,
  SlotGrid,
  SlotPicker,
  hour,
  shiftDay,
  usePractitioners,
  type Appointment,
  type Practitioner,
  type Slot,
} from "../agenda.tsx";
import { api } from "../api.ts";
import { FollowUpList } from "../FollowUps.tsx";
import { PatientSearch, showDate, showTime, todayLocal } from "../care.tsx";
import { label, t } from "../i18n.ts";
import {
  Btn,
  Empty,
  ErrorBox,
  Notice,
  PageHead,
  ScrollTable,
  Skeleton,
  Tabs,
  confirmAction,
  useLiveFor,
} from "../ui.tsx";

interface Department {
  code: string;
  nameFr: string;
  nameAr: string;
  active: boolean;
}
interface Waiting {
  id: string;
  patientId: string;
  departmentCode: string;
  practitionerId: string | null;
  earliest: string;
  latest: string;
  status: "waiting" | "offered";
  offeredSlot: string | null;
  offeredPractitionerId: string | null;
  expired: boolean;
  patient: { name: string; identifier: string } | null;
}
interface Picked {
  id: string;
  name: string;
  identifier: string;
}

/** Non venu : l'heure est passée et le patient n'a jamais été admis. */
const statusOf = (a: Appointment): string =>
  a.status === "booked" && Date.parse(a.startsAt) < Date.now() ? "missed" : a.status;

export function Appointments(): ReactNode {
  const [tab, setTab] = useState<"day" | "list" | "revoir" | "wait">("day");
  const [notice, setNotice] = useState("");
  const [departments, setDepartments] = useState<Department[]>([]);
  const people = usePractitioners();
  useEffect(() => {
    api<Department[]>("/api/catalog/departments")
      .then((d) => setDepartments(d.filter((x) => x.active)))
      .catch(() => undefined);
  }, []);
  const doctorName = (id: string | null): string =>
    people.list?.find((p) => p.id === id)?.displayName ?? t("agenda.former");
  const shared = { departments, people: people.list ?? [], doctorName, onNotice: setNotice };
  return (
    <section>
      <PageHead title={t("appt.title")} sub={t("appt.intro")} />
      <Tabs
        name={t("appt.title")}
        tabs={["day", "list", "revoir", "wait"] as const}
        current={tab}
        onPick={(x) => {
          setNotice("");
          setTab(x);
        }}
        label={(x) => t(`appt.tab.${x}`)}
      />
      <div className="stack">
        <ErrorBox error={people.error} />
        <Notice>{notice}</Notice>
        {!people.list && !people.error && <Skeleton rows={5} />}
        {people.list?.length === 0 && <Empty icon="appointments">{t("agenda.noAgenda")}</Empty>}
        {people.list && tab === "day" && people.list.length > 0 && <Day {...shared} />}
        {people.list && tab === "list" && <Booked {...shared} />}
        {people.list && tab === "revoir" && (
          <FollowUpList people={people.list} doctorName={doctorName} onNotice={setNotice} />
        )}
        {people.list && tab === "wait" && <Waitlist {...shared} />}
      </div>
    </section>
  );
}

interface Shared {
  departments: Department[];
  people: Practitioner[];
  doctorName: (id: string | null) => string;
  onNotice: (m: string) => void;
}

function DepartmentSelect({
  departments,
  value,
  onChange,
  all,
}: {
  departments: Department[];
  value: string;
  onChange: (code: string) => void;
  /** Texte de « tous les services » ; absent : un service est obligatoire. */
  all?: string;
}): ReactNode {
  return (
    <label>
      {t("reception.department")}
      <select value={value} onChange={(e) => onChange(e.target.value)} data-service>
        <option value="">{all ?? t("agenda.chooseDepartment")}</option>
        {departments.map((d) => (
          <option key={d.code} value={d.code}>
            {label(d.nameFr, d.nameAr)}
          </option>
        ))}
      </select>
    </label>
  );
}

function PatientChoice({
  picked,
  onPick,
}: {
  picked: Picked | null;
  onPick: (p: Picked | null) => void;
}): ReactNode {
  const [error, setError] = useState<unknown>(null);
  const load = async (id: string): Promise<void> => {
    setError(null);
    try {
      const b = await api<{ name: string; identifier: string }>(`/api/patients/${id}/banner`);
      onPick({ id, name: b.name, identifier: b.identifier });
    } catch (e) {
      setError(e);
    }
  };
  return (
    <>
      <ErrorBox error={error} />
      {picked ? (
        <p className="picked" data-picked-patient>
          <strong>{picked.name}</strong> <span className="code">{picked.identifier}</span>{" "}
          <button className="ghost" onClick={() => onPick(null)}>
            {t("agenda.changePatient")}
          </button>
        </p>
      ) : (
        <PatientSearch label={t("reception.search")} onPick={(id) => void load(id)} />
      )}
    </>
  );
}

/* ------------------------------------------------------------------ jour */

function Day({ departments, people, doctorName, onNotice }: Shared): ReactNode {
  const [department, setDepartment] = useState("");
  const [chosen, setChosen] = useState("");
  const [date, setDate] = useState(todayLocal);
  const [slot, setSlot] = useState<string | null>(null);
  const [open, setOpen] = useState<Appointment | null>(null);
  const [patient, setPatient] = useState<Picked | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<unknown>(null);
  const list = people.filter((p) => !department || p.departmentCode === department);
  const who = list.some((p) => p.id === chosen) ? chosen : (list[0]?.id ?? "");
  const live = useLiveFor(
    useCallback(async () => {
      if (!who) return { slots: [], booked: [] };
      const id = encodeURIComponent(who);
      const [s, a] = await Promise.all([
        api<{ slots: Slot[] }>(`/api/schedule/practitioners/${id}/slots?date=${date}`),
        api<{ appointments: Appointment[] }>(`/api/appointments?practitionerId=${id}&date=${date}`),
      ]);
      return {
        slots: s.slots,
        booked: a.appointments.filter((x) => x.status !== "cancelled"),
      };
    }, [who, date]),
    15_000,
  );
  const reset = (): void => {
    setSlot(null);
    setOpen(null);
    setError(null);
  };
  const book = async (): Promise<void> => {
    if (!slot || !patient) return;
    setError(null);
    onNotice("");
    try {
      await api("/api/appointments", {
        method: "POST",
        body: {
          patientId: patient.id,
          practitionerId: who,
          startsAt: slot,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        },
      });
      onNotice(
        t("appt.booked", {
          name: patient.name,
          date: showDate(date),
          time: hour(slot),
          doctor: doctorName(who),
        }),
      );
      setPatient(null);
      setReason("");
      reset();
    } catch (e) {
      // Créneau pris entre-temps : le patient et le motif restent, seule l'heure est à rechoisir.
      setSlot(null);
      await live.reload();
      setError(e);
      return;
    }
    await live.reload();
  };
  const data = live.data;
  return (
    <div className="stack" data-tab-day>
      <div className="agenda-bar">
        <DepartmentSelect
          departments={departments.filter((d) => people.some((p) => p.departmentCode === d.code))}
          value={department}
          onChange={(d) => {
            setDepartment(d);
            reset();
          }}
          all={t("agenda.allDepartments")}
        />
        <PractitionerSelect
          list={list}
          value={who}
          onChange={(id) => {
            setChosen(id);
            reset();
          }}
        />
        <DayPicker
          date={date}
          onChange={(d) => {
            setDate(d);
            reset();
          }}
        />
      </div>
      <h2>
        <DayName date={date} />
        {data && <span className="badge">{t("appt.count", { n: data.booked.length })}</span>}
      </h2>
      <ErrorBox error={live.error} />
      {!data && !live.error && <Skeleton rows={3} />}
      {data && (
        <SlotGrid
          slots={data.slots}
          picked={slot}
          booked={data.booked}
          onPick={(s) => {
            setOpen(null);
            setError(null);
            setSlot(s);
          }}
          onOpen={(a) => {
            setSlot(null);
            setOpen(a);
          }}
        />
      )}
      {/* Rendez-vous hors des horaires actuels (la semaine type a changé depuis) : ils restent dus. */}
      {data &&
        data.booked
          .filter((a) => !data.slots.some((s) => s.startsAt === a.startsAt))
          .map((a) => (
            <button key={a.id} className="row" onClick={() => setOpen(a)}>
              <strong>{hour(a.startsAt)}</strong> {a.patient?.name}{" "}
              <span className="flag abnormal">{t("appt.outside")}</span>
            </button>
          ))}
      {open && (
        <AppointmentCard
          key={open.id}
          appointment={open}
          doctorName={doctorName}
          onDone={async (m) => {
            onNotice(m);
            setOpen(null);
            await live.reload();
          }}
          onClose={() => setOpen(null)}
        />
      )}
      {!open && (slot || patient || error !== null) && (
        <div className="card form" data-booking>
          <h3>
            {slot
              ? t("appt.bookAt", { time: hour(slot), doctor: doctorName(who) })
              : t("appt.pickAgain")}
          </h3>
          <PatientChoice picked={patient} onPick={setPatient} />
          <label>
            {t("appt.reason")}
            <input
              value={reason}
              maxLength={300}
              onChange={(e) => setReason(e.target.value)}
              data-reason
            />
          </label>
          <ErrorBox error={error} />
          <div className="actions">
            <Btn
              className="primary"
              why={!slot ? t("why.slot") : !patient ? t("why.pickPatient") : null}
              onClick={() => void book()}
              data-book
            >
              {t("appt.book")}
            </Btn>
          </div>
        </div>
      )}
    </div>
  );
}

/** Un rendez-vous : le reporter chez le même praticien, ou l'annuler avec un motif. */
function AppointmentCard({
  appointment: a,
  doctorName,
  onDone,
  onClose,
}: {
  appointment: Appointment;
  doctorName: Shared["doctorName"];
  onDone: (message: string) => Promise<void>;
  onClose: () => void;
}): ReactNode {
  const [mode, setMode] = useState<"move" | "cancel" | null>(null);
  const [slot, setSlot] = useState<{ practitionerId: string; startsAt: string } | null>(null);
  const [version, setVersion] = useState(0);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<unknown>(null);
  const run = async (path: string, body: unknown, message: string): Promise<void> => {
    setError(null);
    try {
      await api(`/api/appointments/${a.id}/${path}`, { method: "POST", body });
    } catch (e) {
      setError(e);
      setSlot(null);
      setVersion((n) => n + 1);
      return;
    }
    await onDone(message);
  };
  const status = statusOf(a);
  return (
    <div className="card form" data-appointment={a.id}>
      <h3>
        {a.patient?.name} <span className="code">{a.patient?.identifier}</span>
      </h3>
      <p>
        {showTime(a.startsAt)} · {doctorName(a.practitionerId)} ·{" "}
        <span className="badge">{t(`appt.status.${status}`)}</span>
      </p>
      {a.reason && <p className="muted">{a.reason}</p>}
      {a.cancelReason && <p className="muted">{t("care.voided", { why: a.cancelReason })}</p>}
      <div className="actions">
        {a.status === "booked" && (
          <>
            <button aria-pressed={mode === "move"} onClick={() => setMode("move")} data-move>
              {t("appt.move")}
            </button>
            <button
              className="quiet-danger"
              aria-pressed={mode === "cancel"}
              onClick={() => setMode("cancel")}
              data-cancel
            >
              {t("appt.cancel")}
            </button>
          </>
        )}
        <button className="ghost" onClick={onClose}>
          {t("common.close")}
        </button>
      </div>
      {mode === "move" && (
        <>
          <SlotPicker
            practitionerId={a.practitionerId}
            picked={slot}
            onPick={setSlot}
            version={version}
          />
          <Btn
            className="primary"
            why={slot ? null : t("why.slot")}
            onClick={() =>
              slot &&
              void run(
                "reschedule",
                { startsAt: slot.startsAt },
                t("appt.moved", { at: showTime(slot.startsAt) }),
              )
            }
            data-move-save
          >
            {t("appt.move.save")}
          </Btn>
        </>
      )}
      {mode === "cancel" && (
        <>
          <label>
            {t("common.reason")}
            <input
              value={reason}
              maxLength={300}
              onChange={(e) => setReason(e.target.value)}
              data-cancel-reason
            />
          </label>
          <Btn
            className="primary danger"
            why={reason.trim().length < 3 ? t("why.reason", { n: 3 }) : null}
            onClick={() => void run("cancel", { reason: reason.trim() }, t("appt.cancelled"))}
            data-cancel-save
          >
            {t("appt.cancel.save")}
          </Btn>
        </>
      )}
      <ErrorBox error={error} />
    </div>
  );
}

/* ------------------------------------------------------------------ rendez-vous pris */

function Booked({ departments, doctorName, onNotice }: Shared): ReactNode {
  const [department, setDepartment] = useState("");
  const [from, setFrom] = useState(todayLocal);
  const [to, setTo] = useState(() => shiftDay(todayLocal(), 7));
  const [patient, setPatient] = useState<Picked | null>(null);
  const [open, setOpen] = useState<Appointment | null>(null);
  const query = patient
    ? `patientId=${patient.id}`
    : `from=${from}&to=${to}${department ? `&department=${encodeURIComponent(department)}` : ""}`;
  const live = useLiveFor(
    useCallback(
      async () =>
        (await api<{ appointments: Appointment[] }>(`/api/appointments?${query}`)).appointments,
      [query],
    ),
    15_000,
  );
  return (
    <div className="stack" data-tab-list>
      <PatientChoice
        picked={patient}
        onPick={(p) => {
          setPatient(p);
          setOpen(null);
        }}
      />
      {!patient && (
        <div className="agenda-bar">
          <DepartmentSelect
            departments={departments}
            value={department}
            onChange={setDepartment}
            all={t("agenda.allDepartments")}
          />
          <label>
            {t("appt.from")}
            <input
              type="date"
              value={from}
              onChange={(e) => e.target.value && setFrom(e.target.value)}
            />
          </label>
          <label>
            {t("appt.to")}
            <input
              type="date"
              value={to}
              min={from}
              onChange={(e) => e.target.value && setTo(e.target.value)}
            />
          </label>
        </div>
      )}
      <ErrorBox error={live.error} />
      {open && (
        <AppointmentCard
          key={open.id}
          appointment={open}
          doctorName={doctorName}
          onDone={async (m) => {
            onNotice(m);
            setOpen(null);
            await live.reload();
          }}
          onClose={() => setOpen(null)}
        />
      )}
      {!live.data && !live.error && <Skeleton />}
      {live.data?.length === 0 && <Empty icon="appointments">{t("appt.none")}</Empty>}
      {live.data && live.data.length > 0 && (
        <ScrollTable>
          <table className="table">
            <thead>
              <tr>
                <th>{t("agenda.date")}</th>
                <th>{t("doctor.patient")}</th>
                <th>{t("agenda.practitioner")}</th>
                <th>{t("common.status")}</th>
                <th>{t("care.action")}</th>
              </tr>
            </thead>
            <tbody>
              {live.data.map((a) => (
                <tr key={a.id} data-appt-row={a.id}>
                  <td className="nowrap">{showTime(a.startsAt)}</td>
                  <td>
                    {a.patient?.name} <span className="code">{a.patient?.identifier}</span>
                  </td>
                  <td>{doctorName(a.practitionerId)}</td>
                  <td>{t(`appt.status.${statusOf(a)}`)}</td>
                  <td>
                    <button className="ghost" onClick={() => setOpen(a)}>
                      {t("doctor.open")}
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

/* ------------------------------------------------------------------ liste d'attente */

function Waitlist({ departments, people, doctorName, onNotice }: Shared): ReactNode {
  const [filter, setFilter] = useState("");
  const [patient, setPatient] = useState<Picked | null>(null);
  const [department, setDepartment] = useState("");
  const [doctor, setDoctor] = useState("");
  const [earliest, setEarliest] = useState(todayLocal);
  const [latest, setLatest] = useState(() => shiftDay(todayLocal(), 30));
  const [error, setError] = useState<unknown>(null);
  const [leaving, setLeaving] = useState<{ id: string; reason: string } | null>(null);
  const live = useLiveFor(
    useCallback(
      async () =>
        (
          await api<{ waitlist: Waiting[] }>(
            `/api/waitlist${filter ? `?department=${encodeURIComponent(filter)}` : ""}`,
          )
        ).waitlist,
      [filter],
    ),
    10_000,
  );
  const run = async (path: string, body: unknown, message: string): Promise<boolean> => {
    setError(null);
    onNotice("");
    let ok = true;
    try {
      await api(path, { method: "POST", body });
      onNotice(message);
    } catch (e) {
      ok = false;
      setError(e);
    }
    await live.reload();
    return ok;
  };
  const add = async (): Promise<void> => {
    const ok = await run(
      "/api/waitlist",
      {
        patientId: patient?.id,
        departmentCode: department,
        earliest,
        latest,
        ...(doctor ? { practitionerId: doctor } : {}),
      },
      t("appt.wait.added"),
    );
    if (ok) setPatient(null);
  };
  const accept = async (w: Waiting): Promise<void> => {
    if (!w.offeredSlot) return;
    const at = showTime(w.offeredSlot);
    if (
      await confirmAction(
        t("appt.wait.confirm", { name: w.patient?.name ?? "", at }),
        t("appt.wait.accept"),
      )
    )
      await run(`/api/waitlist/${w.id}/accept`, {}, t("appt.wait.accepted", { at }));
  };
  return (
    <div className="stack" data-tab-wait>
      <details className="card form" data-wait-form>
        <summary>{t("appt.wait.add")}</summary>
        <p className="muted">{t("appt.wait.help")}</p>
        <PatientChoice picked={patient} onPick={setPatient} />
        <div className="fields">
          <DepartmentSelect
            departments={departments}
            value={department}
            onChange={(d) => {
              setDepartment(d);
              setDoctor("");
            }}
          />
          <label>
            {t("agenda.practitioner")}
            <select value={doctor} onChange={(e) => setDoctor(e.target.value)}>
              <option value="">{t("appt.wait.any")}</option>
              {people
                .filter((p) => p.departmentCode === department)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.displayName}
                  </option>
                ))}
            </select>
          </label>
          <label>
            {t("appt.wait.earliest")}
            <input
              type="date"
              value={earliest}
              onChange={(e) => setEarliest(e.target.value)}
              data-earliest
            />
          </label>
          <label>
            {t("appt.wait.latest")}
            <input
              type="date"
              value={latest}
              min={earliest}
              onChange={(e) => setLatest(e.target.value)}
              data-latest
            />
          </label>
        </div>
        <div className="actions">
          <Btn
            className="primary"
            why={
              !patient
                ? t("why.pickPatient")
                : !department || !earliest || !latest
                  ? t("why.fields")
                  : null
            }
            onClick={() => void add()}
            data-wait-save
          >
            {t("appt.wait.save")}
          </Btn>
        </div>
      </details>
      <ErrorBox error={error ?? live.error} />
      <DepartmentSelect
        departments={departments}
        value={filter}
        onChange={setFilter}
        all={t("agenda.allDepartments")}
      />
      {!live.data && !live.error && <Skeleton />}
      {live.data?.length === 0 && <Empty icon="appointments">{t("appt.wait.empty")}</Empty>}
      <ul className="list">
        {live.data?.map((w) => (
          <li key={w.id} className="request" data-wait={w.expired ? "expired" : w.status}>
            <span className="row-top">
              <strong>{w.patient?.name}</strong>
              <span className="code">{w.patient?.identifier}</span>
            </span>
            <span className="muted">
              {w.departmentCode} ·{" "}
              {w.practitionerId ? doctorName(w.practitionerId) : t("appt.wait.any")} ·{" "}
              {t("common.period", { from: showDate(w.earliest), to: showDate(w.latest) })}
            </span>
            {w.offeredSlot && (
              <span className={w.expired ? "flag abnormal" : "badge go"}>
                {t(w.expired ? "appt.wait.expired" : "appt.wait.offer", {
                  at: showTime(w.offeredSlot),
                  doctor: doctorName(w.offeredPractitionerId),
                })}
              </span>
            )}
            <div className="actions">
              {w.offeredSlot && !w.expired && (
                <button className="primary" onClick={() => void accept(w)} data-accept>
                  {t("appt.wait.accept")}
                </button>
              )}
              {leaving?.id === w.id ? (
                <>
                  <label>
                    {t("common.reason")}
                    <input
                      value={leaving.reason}
                      maxLength={300}
                      onChange={(e) => setLeaving({ id: w.id, reason: e.target.value })}
                    />
                  </label>
                  <Btn
                    className="primary danger"
                    why={leaving.reason.trim().length < 3 ? t("why.reason", { n: 3 }) : null}
                    onClick={() =>
                      void run(
                        `/api/waitlist/${w.id}/cancel`,
                        { reason: leaving.reason.trim() },
                        t("appt.wait.left"),
                      ).then(() => setLeaving(null))
                    }
                  >
                    {t("appt.wait.leave")}
                  </Btn>
                </>
              ) : (
                <button
                  className="quiet-danger"
                  onClick={() => setLeaving({ id: w.id, reason: "" })}
                >
                  {t("appt.wait.leave")}
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
