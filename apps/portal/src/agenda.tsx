import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api } from "./api.ts";
import { showDate, showTime, todayLocal } from "./care.tsx";
import { t, useLang } from "./i18n.ts";
import { Icon } from "./icons.tsx";
import { Empty, ErrorBox, Skeleton, useLive, useLiveFor } from "./ui.tsx";

/** Pièces communes aux agendas : choix du praticien, du jour et du créneau (rendez-vous, sortie des urgences). */

export interface Practitioner {
  id: string;
  displayName: string;
  departmentCode: string;
  active: boolean;
}
export interface Slot {
  startsAt: string;
  endsAt: string;
  status: string;
}
export interface Appointment {
  id: string;
  patientId: string;
  practitionerId: string;
  departmentCode: string;
  startsAt: string;
  status: string;
  reason: string | null;
  cancelReason: string | null;
  patient?: { name: string; identifier: string };
}

export const hour = (iso: string): string => showTime(iso).slice(11);
export const shiftDay = (date: string, days: number): string => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
/** « lundi 04/01/2027 » dans la langue de l'écran. */
export function DayName({ date }: { date: string }): ReactNode {
  const lang = useLang();
  const day = new Intl.DateTimeFormat(lang === "ar" ? "ar" : "fr-FR", {
    weekday: "long",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));
  return (
    <>
      {day} <bdi>{showDate(date)}</bdi>
    </>
  );
}

export function DayPicker({
  date,
  onChange,
  min,
}: {
  date: string;
  onChange: (date: string) => void;
  min?: string;
}): ReactNode {
  return (
    <div className="day-picker">
      <button
        className="icon-btn"
        aria-label={t("agenda.previous")}
        title={min && date <= min ? t("agenda.pastDay") : t("agenda.previous")}
        disabled={Boolean(min && date <= min)}
        onClick={() => onChange(shiftDay(date, -1))}
      >
        <Icon name="back" />
      </button>
      <label>
        {t("agenda.date")}
        <input
          type="date"
          value={date}
          min={min}
          onChange={(e) => e.target.value && onChange(e.target.value)}
          data-day
        />
      </label>
      <button
        className="icon-btn next"
        aria-label={t("agenda.next")}
        title={t("agenda.next")}
        onClick={() => onChange(shiftDay(date, 1))}
      >
        <Icon name="back" />
      </button>
    </div>
  );
}

/** Praticiens ouverts à la réservation ; `department` vide : tous les services. */
export function usePractitioners(department = ""): {
  list: Practitioner[] | null;
  error: unknown;
} {
  const live = useLive(
    useCallback(
      async () =>
        (
          await api<{ practitioners: Practitioner[] }>(
            `/api/schedule/practitioners${department ? `?department=${encodeURIComponent(department)}` : ""}`,
          )
        ).practitioners.filter((p) => p.active),
      [department],
    ),
  );
  return { list: live.data, error: live.error };
}

export function PractitionerSelect({
  list,
  value,
  onChange,
}: {
  list: Practitioner[];
  value: string;
  onChange: (id: string) => void;
}): ReactNode {
  return (
    <label>
      {t("agenda.practitioner")}
      <select value={value} onChange={(e) => onChange(e.target.value)} data-practitioner>
        {list.length === 0 && <option value="">{t("agenda.noPractitioner")}</option>}
        {list.map((p) => (
          <option key={p.id} value={p.id}>
            {p.displayName} · {p.departmentCode}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Créneaux d'un jour. Un créneau libre est un bouton ; les autres disent pourquoi ils ne se réservent pas. */
export function SlotGrid({
  slots,
  picked,
  onPick,
  booked = [],
  onOpen,
}: {
  slots: readonly Slot[];
  picked: string | null;
  onPick: (startsAt: string) => void;
  /** Rendez-vous du jour : leur créneau montre le patient. */
  booked?: readonly Appointment[];
  onOpen?: (a: Appointment) => void;
}): ReactNode {
  if (slots.length === 0) return <Empty icon="appointments">{t("agenda.noSlots")}</Empty>;
  const now = Date.now();
  return (
    <ul className="slot-grid">
      {slots.map((s) => {
        const taken = booked.find((a) => a.startsAt === s.startsAt);
        const status = taken ? "booked" : Date.parse(s.startsAt) <= now ? "past" : s.status;
        const text = (
          <>
            <strong>{hour(s.startsAt)}</strong>
            <span>{taken?.patient?.name ?? t(`agenda.slot.${status}`)}</span>
          </>
        );
        return (
          <li key={s.startsAt} data-slot={status}>
            {status === "free" ? (
              <button aria-pressed={picked === s.startsAt} onClick={() => onPick(s.startsAt)}>
                {text}
              </button>
            ) : taken && onOpen ? (
              <button className="taken" onClick={() => onOpen(taken)}>
                {text}
              </button>
            ) : (
              <span className="closed">{text}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Choix complet d'un créneau libre : praticien, jour, heure. `version` : à changer pour relire la grille. */
export function SlotPicker({
  practitionerId,
  department,
  suggested,
  from,
  picked,
  onPick,
  version = 0,
}: {
  /** Fixé (report d'un rendez-vous) ; absent : la personne choisit. */
  practitionerId?: string;
  /** Limite le choix aux praticiens de ce service. */
  department?: string;
  /** Praticien proposé d'abord. */
  suggested?: string | null;
  /** Premier jour affiché ; par défaut demain. */
  from?: string;
  picked: { practitionerId: string; startsAt: string } | null;
  onPick: (slot: { practitionerId: string; startsAt: string } | null) => void;
  version?: number;
}): ReactNode {
  const people = usePractitioners(department);
  const [chosen, setChosen] = useState(suggested ?? "");
  const [date, setDate] = useState(() => from ?? shiftDay(todayLocal(), 1));
  const who =
    practitionerId ??
    (people.list?.some((p) => p.id === chosen) ? chosen : (people.list?.[0]?.id ?? ""));
  const live = useLiveFor(
    useCallback(
      async () =>
        who
          ? (
              await api<{ slots: Slot[] }>(
                `/api/schedule/practitioners/${encodeURIComponent(who)}/slots?date=${date}`,
              )
            ).slots
          : [],
      [who, date],
    ),
  );
  const { reload } = live;
  useEffect(() => {
    if (version > 0) void reload();
  }, [version, reload]);
  if (!people.list) return people.error ? <ErrorBox error={people.error} /> : <Skeleton rows={3} />;
  if (!practitionerId && people.list.length === 0)
    return <Empty icon="appointments">{t("agenda.noAgenda")}</Empty>;
  return (
    <div className="stack" data-slot-picker>
      <div className="agenda-bar">
        {!practitionerId && (
          <PractitionerSelect
            list={people.list}
            value={who}
            onChange={(id) => {
              setChosen(id);
              onPick(null);
            }}
          />
        )}
        <DayPicker
          date={date}
          min={todayLocal()}
          onChange={(d) => {
            setDate(d);
            onPick(null);
          }}
        />
      </div>
      <p className="muted">
        <DayName date={date} />
      </p>
      <ErrorBox error={live.error} />
      {live.data ? (
        <SlotGrid
          slots={live.data}
          picked={picked?.startsAt ?? null}
          onPick={(startsAt) => onPick({ practitionerId: who, startsAt })}
        />
      ) : (
        !live.error && <Skeleton rows={2} />
      )}
    </div>
  );
}
