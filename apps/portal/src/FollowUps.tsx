import { useCallback, useState, type ReactNode } from "react";
import { SlotPicker, shiftDay, usePractitioners, type Practitioner } from "./agenda.tsx";
import { api, can } from "./api.ts";
import { showDate, showTime, todayLocal } from "./care.tsx";
import { label, t } from "./i18n.ts";
import { Btn, Callout, Empty, ErrorBox, Notice, Skeleton, useDraft, useLiveFor } from "./ui.tsx";

/** « Patient à revoir » : demande du médecin, planification par la réception, suivi par le médecin. */

interface Department {
  code: string;
  nameFr: string;
  nameAr: string;
  active: boolean;
}
export interface FollowUp {
  id: string;
  patientId: string;
  departmentCode: string;
  practitionerId: string | null;
  earliest: string;
  latest: string;
  note: string | null;
  status: "open" | "booked" | "cancelled";
  requestedByName: string | null;
  requestedAt: string;
  closeReason: string | null;
  overdue: boolean;
  appointment: { startsAt: string; practitionerId: string; status: string } | null;
  patient: { name: string; identifier: string } | null;
}

const useFollowUps = (query: string, every: number) =>
  useLiveFor(
    useCallback(
      async () => (await api<{ followUps: FollowUp[] }>(`/api/follow-ups${query}`)).followUps,
      [query],
    ),
    every,
  );

/** Où en est la demande, en une phrase. */
function Progress({ f }: { f: FollowUp }): ReactNode {
  if (f.status === "cancelled")
    return (
      <span className="flag abnormal">{t("revoir.closed", { why: f.closeReason ?? "" })}</span>
    );
  if (f.appointment) {
    const missed =
      f.appointment.status === "no_show" ||
      (f.appointment.status === "booked" && Date.parse(f.appointment.startsAt) < Date.now());
    const at = showTime(f.appointment.startsAt);
    return (
      <span className={missed ? "flag abnormal" : "badge go"}>
        {t(missed ? "revoir.missed" : "revoir.booked", { at })}
      </span>
    );
  }
  return f.overdue ? (
    <span className="flag critical">{t("revoir.overdue")}</span>
  ) : (
    <span className="badge">{t("revoir.open")}</span>
  );
}

/* ------------------------------------------------------------------ médecin */

interface Draft {
  department: string;
  doctor: string;
  earliest: string;
  latest: string;
  note: string;
}

export function FollowUpRequest({
  patientId,
  departmentCode = "",
}: {
  patientId: string;
  departmentCode?: string | undefined;
}): ReactNode {
  const live = useFollowUps(`?patientId=${patientId}`, 15_000);
  const people = usePractitioners();
  const departments = useLiveFor(
    useCallback(
      async () => (await api<Department[]>("/api/catalog/departments")).filter((d) => d.active),
      [],
    ),
  );
  const [draft, setDraft] = useDraft<Draft>(`revoir:${patientId}`);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const today = todayLocal();
  const d: Draft = draft ?? {
    department: departmentCode,
    doctor: "",
    earliest: today,
    latest: shiftDay(today, 30),
    note: "",
  };
  const set = (patch: Partial<Draft>): void => setDraft({ ...d, ...patch });
  const send = async (): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      await api("/api/follow-ups", {
        method: "POST",
        body: {
          patientId,
          departmentCode: d.department,
          earliest: d.earliest,
          latest: d.latest,
          ...(d.doctor ? { practitionerId: d.doctor } : {}),
          ...(d.note.trim() ? { note: d.note.trim() } : {}),
        },
      });
      setDraft(null);
      setNotice(t("revoir.sent"));
    } catch (e) {
      setError(e);
    }
    await live.reload();
  };
  return (
    <details className="card form" data-revoir open={draft !== null || notice !== "" || undefined}>
      <summary>
        {t("revoir.ask")}{" "}
        {live.data?.some((f) => f.status === "open") && (
          <span className="badge">{t("revoir.open")}</span>
        )}
      </summary>
      <p className="muted">{t("revoir.help")}</p>
      <Notice keep>{notice}</Notice>
      <ErrorBox error={live.error ?? people.error ?? departments.error} />
      {live.data && live.data.length > 0 && (
        <ul className="plain">
          {live.data.slice(0, 5).map((f) => (
            <li key={f.id} className="item" data-follow-up={f.status}>
              <span className="grow">
                {f.departmentCode} · {f.requestedByName} ·{" "}
                {t("common.period", { from: showDate(f.earliest), to: showDate(f.latest) })}
              </span>
              <Progress f={f} />
            </li>
          ))}
        </ul>
      )}
      <div className="fields">
        <label>
          {t("reception.department")}
          <select
            value={d.department}
            onChange={(e) => set({ department: e.target.value, doctor: "" })}
            data-revoir-service
          >
            <option value="">{t("agenda.chooseDepartment")}</option>
            {departments.data?.map((x) => (
              <option key={x.code} value={x.code}>
                {label(x.nameFr, x.nameAr)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("agenda.practitioner")}
          <select value={d.doctor} onChange={(e) => set({ doctor: e.target.value })}>
            <option value="">{t("appt.wait.any")}</option>
            {people.list
              ?.filter((p) => p.departmentCode === d.department)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.displayName}
                </option>
              ))}
          </select>
        </label>
        <label>
          {t("revoir.earliest")}
          <input
            type="date"
            min={today}
            value={d.earliest}
            onChange={(e) => set({ earliest: e.target.value })}
          />
        </label>
        <label>
          {t("revoir.latest")}
          <input
            type="date"
            min={d.earliest || today}
            value={d.latest}
            onChange={(e) => set({ latest: e.target.value })}
            data-revoir-latest
          />
        </label>
        <label className="full">
          {t("revoir.note")}
          <input
            value={d.note}
            maxLength={300}
            onChange={(e) => set({ note: e.target.value })}
            data-revoir-note
          />
        </label>
      </div>
      <ErrorBox error={error} />
      <div className="actions">
        <Btn
          className="primary"
          why={
            !d.department || !d.earliest || !d.latest
              ? t("why.fields")
              : d.latest < d.earliest
                ? t("why.period")
                : null
          }
          onClick={() => void send()}
          data-revoir-send
        >
          {t("revoir.send")}
        </Btn>
      </div>
    </details>
  );
}

/* ------------------------------------------------------------------ réception, et suivi du médecin */

export function FollowUpList({
  people,
  doctorName,
  onNotice,
}: {
  people: Practitioner[];
  doctorName: (id: string | null) => string;
  onNotice: (m: string) => void;
}): ReactNode {
  // Le médecin arrive sur ses propres demandes ; la réception, sur tout ce qui reste à planifier.
  const [mine, setMine] = useState(() => can("follow-up:request"));
  const live = useFollowUps(mine ? "?mine=true" : "", 10_000);
  const done = async (message: string): Promise<void> => {
    onNotice(message);
    await live.reload();
  };
  return (
    <div className="stack" data-tab-revoir>
      <p className="muted">{t(mine ? "revoir.mineHelp" : "revoir.listHelp")}</p>
      {can("follow-up:request") && (
        <label className="checks">
          <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
          {t("revoir.mine")}
        </label>
      )}
      <ErrorBox error={live.error} />
      {!live.data && !live.error && <Skeleton />}
      {live.data?.length === 0 && <Empty icon="appointments">{t("revoir.empty")}</Empty>}
      <ul className="list">
        {live.data?.map((f) => (
          <Item key={f.id} f={f} people={people} doctorName={doctorName} onDone={done} />
        ))}
      </ul>
    </div>
  );
}

function Item({
  f,
  people,
  doctorName,
  onDone,
}: {
  f: FollowUp;
  people: Practitioner[];
  doctorName: (id: string | null) => string;
  onDone: (message: string) => Promise<void>;
}): ReactNode {
  const [mode, setMode] = useState<"book" | "close" | null>(null);
  const [slot, setSlot] = useState<{ practitionerId: string; startsAt: string } | null>(null);
  const [version, setVersion] = useState(0);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<unknown>(null);
  const run = async (path: string, body: unknown, message: string): Promise<void> => {
    setError(null);
    try {
      await api(`/api/follow-ups/${f.id}/${path}`, { method: "POST", body });
    } catch (e) {
      // Créneau pris entre-temps : la grille se relit, la demande reste ouverte.
      setError(e);
      setSlot(null);
      setVersion((n) => n + 1);
      return;
    }
    setMode(null);
    await onDone(message);
  };
  const service = people.filter((p) => p.departmentCode === f.departmentCode);
  const tomorrow = shiftDay(todayLocal(), 1);
  const day = slot && showTime(slot.startsAt);
  const iso = slot && new Date(Date.parse(slot.startsAt) + 3 * 3_600_000).toISOString();
  const outside = iso && (iso.slice(0, 10) < f.earliest || iso.slice(0, 10) > f.latest);
  return (
    <li className="request" data-follow-up={f.status} data-patient={f.patient?.identifier}>
      <span className="row-top">
        <strong>{f.patient?.name}</strong>
        <span className="code">{f.patient?.identifier}</span>
      </span>
      <p className="muted">
        {f.departmentCode} · {f.practitionerId ? doctorName(f.practitionerId) : t("appt.wait.any")}{" "}
        · {t("common.period", { from: showDate(f.earliest), to: showDate(f.latest) })}
      </p>
      <p className="muted">
        {t("revoir.by", { name: f.requestedByName ?? "", at: showTime(f.requestedAt) })}
      </p>
      {f.note && <p>{f.note}</p>}
      <p>
        <Progress f={f} />
      </p>
      {f.status === "open" && (
        <div className="actions">
          <button
            className="primary"
            aria-pressed={mode === "book"}
            onClick={() => setMode("book")}
            data-plan
          >
            {t("revoir.plan")}
          </button>
          <button
            className="quiet-danger"
            aria-pressed={mode === "close"}
            onClick={() => setMode("close")}
            data-close
          >
            {t("revoir.close")}
          </button>
        </div>
      )}
      {f.status === "open" && mode === "book" && service.length === 0 && (
        <Callout tone="warn">{t("revoir.noAgenda")}</Callout>
      )}
      {f.status === "open" && mode === "book" && service.length > 0 && (
        <>
          <SlotPicker
            department={f.departmentCode}
            suggested={f.practitionerId}
            from={f.earliest > tomorrow ? f.earliest : tomorrow}
            picked={slot}
            onPick={setSlot}
            version={version}
          />
          {outside && <Callout tone="warn">{t("revoir.outside")}</Callout>}
          <Btn
            className="primary"
            why={slot ? null : t("why.slot")}
            onClick={() =>
              slot &&
              void run(
                "book",
                slot,
                t("revoir.done", { name: f.patient?.name ?? "", at: day ?? "" }),
              )
            }
            data-plan-save
          >
            {t("appt.book")}
          </Btn>
        </>
      )}
      {f.status === "open" && mode === "close" && (
        <>
          <label>
            {t("revoir.closeWhy")}
            <input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
          </label>
          <Btn
            className="primary danger"
            why={reason.trim().length < 3 ? t("why.reason", { n: 3 }) : null}
            onClick={() => void run("cancel", { reason: reason.trim() }, t("revoir.closeDone"))}
            data-close-save
          >
            {t("revoir.close.save")}
          </Btn>
        </>
      )}
      <ErrorBox error={error} />
    </li>
  );
}

/** Rappel à la réception : des patients attendent une date. Rien à planifier : rien à l'écran. */
export function FollowUpReminder(): ReactNode {
  const live = useFollowUps("", 30_000);
  const n = live.data?.length ?? 0;
  if (n === 0) return null;
  const late = live.data?.filter((f) => f.overdue).length ?? 0;
  return (
    <div data-revoir-reminder>
      <Callout tone={late > 0 ? "warn" : "info"}>
        {t("revoir.reminder", { n })} {late > 0 && <strong>{t("revoir.late", { n: late })}</strong>}
      </Callout>
    </div>
  );
}
