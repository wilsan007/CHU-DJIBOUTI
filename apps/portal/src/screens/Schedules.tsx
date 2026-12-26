import { useCallback, useState, type ReactNode } from "react";
import { shiftDay, type Appointment, type Practitioner } from "../agenda.tsx";
import { api } from "../api.ts";
import { showDate, showTime, todayLocal } from "../care.tsx";
import { label, t, useLang } from "../i18n.ts";
import {
  Btn,
  Callout,
  Empty,
  ErrorBox,
  Notice,
  PageHead,
  Skeleton,
  Split,
  confirmAction,
  useDraft,
  useLive,
  useLiveFor,
} from "../ui.tsx";

interface Department {
  code: string;
  nameFr: string;
  nameAr: string;
  active: boolean;
}
interface User {
  id: string;
  username: string;
  roles: string[];
  status: string;
}
interface Rule {
  weekday: number;
  start: string;
  end: string;
  slotMinutes: number;
}
interface Week {
  rules: Rule[];
  absences: { id: number; from: string; to: string; reason: string | null }[];
}

/** La semaine de Djibouti commence le dimanche ; l'API numérote le lundi 1 et le dimanche 7. */
const WEEK = [7, 1, 2, 3, 4, 5, 6] as const;

export function Schedules(): ReactNode {
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState("");
  const live = useLive(
    useCallback(async () => {
      const [p, d, u] = await Promise.all([
        api<{ practitioners: Practitioner[] }>("/api/schedule/practitioners"),
        api<Department[]>("/api/catalog/departments"),
        api<{ users: User[] }>("/api/admin/users?status=active"),
      ]);
      return {
        people: p.practitioners,
        departments: d.filter((x) => x.active),
        doctors: u.users.filter((x) => x.roles.includes("doctor")),
      };
    }, []),
  );
  const data = live.data;
  const current = data?.people.find((p) => p.id === selected);
  const saved = async (message: string, id?: string): Promise<void> => {
    await live.reload();
    setNotice(message);
    if (id) {
      setSelected(id);
      setAdding(false);
    }
  };
  return (
    <section>
      <PageHead title={t("sched.title")} sub={t("sched.intro")} />
      <div className="stack">
        <ErrorBox error={live.error} />
        <Notice>{notice}</Notice>
        {!data && !live.error && <Skeleton rows={6} />}
        {data && (
          <Split
            picked={adding ? "new" : (current?.id ?? null)}
            list={
              <>
                <button
                  className={adding ? "" : "primary"}
                  onClick={() => {
                    setAdding(true);
                    setNotice("");
                  }}
                  data-add-practitioner
                >
                  {t("sched.add")}
                </button>
                {data.people.length === 0 && <Empty icon="schedules">{t("sched.empty")}</Empty>}
                <ul className="list">
                  {data.people.map((p) => (
                    <li key={p.id}>
                      <button
                        className={!adding && selected === p.id ? "row active" : "row"}
                        onClick={() => {
                          setAdding(false);
                          setNotice("");
                          setSelected(p.id);
                        }}
                        data-practitioner-row={p.id}
                      >
                        <strong>{p.displayName}</strong>
                        <span className="muted">
                          {p.departmentCode}
                          {!p.active && ` · ${t("cat.inactive")}`}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            }
          >
            {adding ? (
              <Identity
                key="new"
                departments={data.departments}
                accounts={data.doctors.filter((u) => !data.people.some((p) => p.id === u.id))}
                onSaved={saved}
              />
            ) : current ? (
              <div className="stack" key={current.id}>
                <Identity
                  practitioner={current}
                  departments={data.departments}
                  accounts={[]}
                  onSaved={saved}
                />
                {current.active ? (
                  <Agenda practitioner={current} onSaved={saved} />
                ) : (
                  <Callout>{t("sched.inactive")}</Callout>
                )}
              </div>
            ) : (
              <Empty icon="schedules" big>
                {t("sched.pick")}
              </Empty>
            )}
          </Split>
        )}
      </div>
    </section>
  );
}

/** Le médecin est choisi parmi les comptes existants : son identifiant technique ne se tape jamais. */
function Identity({
  practitioner,
  departments,
  accounts,
  onSaved,
}: {
  practitioner?: Practitioner;
  departments: Department[];
  accounts: User[];
  onSaved: (message: string, id?: string) => Promise<void>;
}): ReactNode {
  const [account, setAccount] = useState(practitioner?.id ?? "");
  const [name, setName] = useState(practitioner?.displayName ?? "");
  const [department, setDepartment] = useState(practitioner?.departmentCode ?? "");
  const [active, setActive] = useState(practitioner?.active ?? true);
  const [error, setError] = useState<unknown>(null);
  const save = async (): Promise<void> => {
    setError(null);
    try {
      await api(`/api/schedule/practitioners/${encodeURIComponent(account)}`, {
        method: "PUT",
        body: { displayName: name.trim(), departmentCode: department, active },
      });
      await onSaved(t("care.saved"), account);
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="card form" data-identity>
      <h2>{practitioner ? practitioner.displayName : t("sched.add")}</h2>
      {!practitioner && accounts.length === 0 && <Callout>{t("sched.noAccount")}</Callout>}
      <div className="fields">
        {!practitioner && (
          <label className="full">
            {t("sched.account")}
            <select
              value={account}
              onChange={(e) => {
                const u = accounts.find((x) => x.id === e.target.value);
                setAccount(e.target.value);
                if (u && !name) setName(u.username);
              }}
              data-account
            >
              <option value="">{t("sched.chooseAccount")}</option>
              {accounts.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.username}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {t("sched.name")}
          <input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} data-name />
        </label>
        <label>
          {t("reception.department")}
          <select
            value={department}
            onChange={(e) => setDepartment(e.target.value)}
            data-department
          >
            <option value="">{t("agenda.chooseDepartment")}</option>
            {departments.map((d) => (
              <option key={d.code} value={d.code}>
                {label(d.nameFr, d.nameAr)}
              </option>
            ))}
          </select>
        </label>
        {practitioner && (
          <label className="checks">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            {t("sched.active")}
          </label>
        )}
      </div>
      <ErrorBox error={error} />
      <div className="actions">
        <Btn
          className="primary"
          why={!account || !name.trim() || !department ? t("why.fields") : null}
          onClick={() => void save()}
          data-save-identity
        >
          {t("common.save")}
        </Btn>
      </div>
    </div>
  );
}

function Agenda({
  practitioner,
  onSaved,
}: {
  practitioner: Practitioner;
  onSaved: (message: string) => Promise<void>;
}): ReactNode {
  const url = `/api/schedule/practitioners/${encodeURIComponent(practitioner.id)}`;
  const live = useLive(useCallback(() => api<Week>(`${url}/availability`), [url]));
  if (!live.data) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={5} />;
  const done = async (message: string): Promise<void> => {
    await live.reload();
    await onSaved(message);
  };
  return (
    <>
      <WeekEditor id={practitioner.id} url={url} rules={live.data.rules} onSaved={done} />
      <Absences id={practitioner.id} url={url} absences={live.data.absences} onSaved={done} />
    </>
  );
}

const minutes = (time: string): number => {
  const [h = 0, m = 0] = time.split(":").map(Number);
  return h * 60 + m;
};

/** Semaine type : l'enregistrement remplace toute la semaine. */
function WeekEditor({
  id,
  url,
  rules,
  onSaved,
}: {
  id: string;
  url: string;
  rules: Rule[];
  onSaved: (message: string) => Promise<void>;
}): ReactNode {
  const lang = useLang();
  const [draft, setDraft] = useDraft<Rule[]>(`week:${id}`);
  const [error, setError] = useState<unknown>(null);
  const list = draft ?? rules;
  const dayName = (weekday: number): string =>
    new Intl.DateTimeFormat(lang === "ar" ? "ar" : "fr-FR", {
      weekday: "long",
      timeZone: "UTC",
    }).format(new Date(Date.UTC(2026, 0, 4 + weekday))); // 5 janvier 2026 : un lundi
  const change = (rule: Rule, patch: Partial<Rule>): void =>
    setDraft(list.map((r) => (r === rule ? { ...r, ...patch } : r)));
  const bad = list.some(
    (r) =>
      !r.start ||
      !r.end ||
      minutes(r.end) <= minutes(r.start) ||
      !Number.isInteger(r.slotMinutes) ||
      r.slotMinutes < 5 ||
      r.slotMinutes > 240,
  );
  const weekly = list.reduce(
    (n, r) =>
      n + Math.max(0, Math.floor((minutes(r.end) - minutes(r.start)) / (r.slotMinutes || 1))),
    0,
  );
  const save = async (): Promise<void> => {
    setError(null);
    try {
      await api(`${url}/availability`, { method: "PUT", body: { rules: list } });
      setDraft(null);
      await onSaved(t("sched.week.saved"));
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="card form" data-week>
      <h3>{t("sched.week")}</h3>
      <p className="muted">{t("sched.week.help")}</p>
      <ul className="plain">
        {WEEK.map((weekday) => {
          const mine = list.filter((r) => r.weekday === weekday);
          const name = dayName(weekday);
          return (
            <li key={weekday} className="week-day" data-weekday={weekday}>
              <strong>{name}</strong>
              <div>
                {mine.length === 0 && <span className="muted">{t("sched.closed")}</span>}
                {mine.map((r, i) => (
                  <div key={i} className="inline">
                    <label>
                      {t("sched.start")}
                      <input
                        type="time"
                        value={r.start}
                        onChange={(e) => change(r, { start: e.target.value })}
                      />
                    </label>
                    <label>
                      {t("sched.end")}
                      <input
                        type="time"
                        value={r.end}
                        onChange={(e) => change(r, { end: e.target.value })}
                      />
                    </label>
                    <label>
                      {t("sched.slot")}
                      <input
                        type="number"
                        min={5}
                        max={240}
                        step={5}
                        value={r.slotMinutes}
                        onChange={(e) => change(r, { slotMinutes: Number(e.target.value) })}
                      />
                    </label>
                    <button
                      className="ghost"
                      aria-label={`${t("common.remove")} : ${name} ${r.start}`}
                      onClick={() => setDraft(list.filter((x) => x !== r))}
                    >
                      {t("common.remove")}
                    </button>
                  </div>
                ))}
                <button
                  className="ghost"
                  aria-label={`${t("sched.addRange")} : ${name}`}
                  onClick={() =>
                    setDraft([
                      ...list,
                      {
                        weekday,
                        start: mine.at(-1)?.end ?? "08:00",
                        end: "",
                        slotMinutes: mine.at(-1)?.slotMinutes ?? 30,
                      },
                    ])
                  }
                  data-add-range
                >
                  {t("sched.addRange")}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="muted">{t("sched.week.total", { n: weekly })}</p>
      <ErrorBox error={error} />
      <div className="actions">
        <Btn
          className="primary"
          why={!draft ? t("why.nothingChanged") : bad ? t("why.range") : null}
          onClick={() => void save()}
          data-save-week
        >
          {t("sched.week.save")}
        </Btn>
        {draft && <button onClick={() => setDraft(null)}>{t("common.cancel")}</button>}
      </div>
    </div>
  );
}

function Absences({
  id,
  url,
  absences,
  onSaved,
}: {
  id: string;
  url: string;
  absences: Week["absences"];
  onSaved: (message: string) => Promise<void>;
}): ReactNode {
  const [from, setFrom] = useState(() => shiftDay(todayLocal(), 1));
  const [to, setTo] = useState(() => shiftDay(todayLocal(), 1));
  const [reason, setReason] = useState("");
  const [error, setError] = useState<unknown>(null);
  const valid = Boolean(from && to && to >= from);
  // Les patients déjà inscrits ne sont pas prévenus par l'absence : ils sont montrés avant l'enregistrement.
  const inPeriod = useCallback(
    async () =>
      valid
        ? (
            await api<{ appointments: Appointment[] }>(
              `/api/appointments?practitionerId=${encodeURIComponent(id)}&from=${from}&to=${to}&status=booked`,
            )
          ).appointments
        : [],
    [id, from, to, valid],
  );
  const live = useLiveFor(inPeriod, 10_000);
  const touched = live.data;
  const add = async (): Promise<void> => {
    setError(null);
    let count: number;
    try {
      // Relu à l'instant : un rendez-vous a pu être pris pendant que l'écran était ouvert.
      count = (await inPeriod()).length;
    } catch (e) {
      setError(e);
      return;
    }
    if (
      count > 0 &&
      !(await confirmAction(t("sched.absence.confirm", { n: count }), t("sched.absence.save")))
    )
      return;
    try {
      await api(`${url}/absences`, {
        method: "POST",
        body: { from, to, ...(reason.trim() ? { reason: reason.trim() } : {}) },
      });
      setReason("");
      await onSaved(t("sched.absence.saved"));
    } catch (e) {
      setError(e);
    }
  };
  const remove = async (absence: number): Promise<void> => {
    if (!(await confirmAction(t("sched.absence.remove"), t("common.remove")))) return;
    setError(null);
    try {
      await api(`${url}/absences/${absence}`, { method: "DELETE" });
      await onSaved(t("sched.absence.removed"));
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="card form" data-absences>
      <h3>{t("sched.absences")}</h3>
      <p className="muted">{t("sched.absences.help")}</p>
      {absences.length === 0 ? (
        <p className="muted">{t("sched.absences.none")}</p>
      ) : (
        <ul className="plain">
          {absences.map((a) => (
            <li key={a.id} className="item">
              <span className="grow">
                {t("common.period", { from: showDate(a.from), to: showDate(a.to) })}
                {a.reason && ` · ${a.reason}`}
              </span>
              <button className="ghost" onClick={() => void remove(a.id)}>
                {t("common.remove")}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="fields">
        <label>
          {t("appt.from")}
          <input
            type="date"
            value={from}
            onChange={(e) => {
              setFrom(e.target.value);
              if (to < e.target.value) setTo(e.target.value);
            }}
            data-absence-from
          />
        </label>
        <label>
          {t("appt.to")}
          <input
            type="date"
            value={to}
            min={from}
            onChange={(e) => setTo(e.target.value)}
            data-absence-to
          />
        </label>
        <label className="full">
          {t("sched.absence.reason")}
          <input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
        </label>
      </div>
      {touched && touched.length > 0 && (
        <Callout tone="warn">
          <p>{t("sched.absence.touched", { n: touched.length })}</p>
          <ul>
            {touched.slice(0, 20).map((a) => (
              <li key={a.id}>
                {showTime(a.startsAt)} · {a.patient?.name}
              </li>
            ))}
          </ul>
        </Callout>
      )}
      <ErrorBox error={error ?? live.error} />
      <div className="actions">
        <Btn
          className="primary"
          why={!valid ? t("why.period") : touched === null ? t("common.loading") : null}
          onClick={() => void add()}
          data-save-absence
        >
          {t("sched.absence.save")}
        </Btn>
      </div>
    </div>
  );
}
