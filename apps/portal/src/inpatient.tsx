import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { api } from "./api.ts";
import { t, useLang } from "./i18n.ts";
import { Icon } from "./icons.tsx";
import { Btn } from "./ui.tsx";

/* ------------------------------------------------------------------ heures de Djibouti (UTC+3) */

const shifted = (iso: string): string =>
  new Date(new Date(iso).getTime() + 3 * 3600_000).toISOString();
export const localDay = (iso: string): string => shifted(iso).slice(0, 10);
export const localTime = (iso: string): string => shifted(iso).slice(11, 16);
/** AAAA-MM-JJ (format des échanges) → JJ/MM/AAAA (format lu au CHU). */
export const showDay = (day: string): string => day.split("-").reverse().join("/");
export const localStamp = (iso: string): string => `${showDay(localDay(iso))} · ${localTime(iso)}`;
export const today = (): string => localDay(new Date().toISOString());
export const instantAt = (date: string, time: string): string => `${date}T${time}:00+03:00`;
export const addDays = (date: string, n: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export const isTime = (s: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
/** « 8:00 », « 20h », « 830 » → 08:00, 20:00, 08:30. Une saisie incomprise revient telle quelle : elle sera refusée. */
export function parseTime(s: string): string {
  const x = s.trim().toLowerCase();
  const m = /^(\d{1,2})[h:](\d{0,2})$/.exec(x) ?? /^(\d{1,2}?)(\d{2})?$/.exec(x);
  if (!m) return s.trim();
  return `${(m[1] ?? "").padStart(2, "0")}:${(m[2] || "00").padStart(2, "0")}`;
}

/**
 * Heure sur 24 heures. Le champ natif suit la langue du navigateur et peut afficher AM/PM : une prise de 20:00 ne doit pas
 * pouvoir se lire 8:00.
 */
export function TimeInput({
  value,
  onChange,
  placeholder = "--:--",
}: {
  value: string;
  onChange: (time: string) => void;
  /** Ce que vaut un champ vide. Jamais un exemple d'heure : il passerait pour une saisie. */
  placeholder?: string;
}): ReactNode {
  return (
    <input
      inputMode="numeric"
      autoComplete="off"
      dir="ltr"
      maxLength={5}
      placeholder={placeholder}
      data-time
      value={value}
      aria-invalid={value.length >= 5 && !isTime(value) ? true : undefined}
      onChange={(e) =>
        onChange(/^\d{4}$/.test(e.target.value) ? parseTime(e.target.value) : e.target.value)
      }
      onBlur={() => {
        if (value) onChange(parseTime(value));
      }}
    />
  );
}

/** Jour affiché, avec le précédent et le suivant. La date se lit aussi en toutes lettres. */
export function DayPicker({
  date,
  onChange,
}: {
  date: string;
  onChange: (d: string) => void;
}): ReactNode {
  const lang = useLang();
  return (
    <div className="day-picker">
      <button aria-label={t("plan.prevDay")} onClick={() => onChange(addDays(date, -1))}>
        <Icon name="back" size={18} />
      </button>
      <input
        type="date"
        aria-label={t("plan.date")}
        value={date}
        onChange={(e) => {
          if (e.target.value) onChange(e.target.value);
        }}
      />
      <button aria-label={t("plan.nextDay")} onClick={() => onChange(addDays(date, 1))}>
        <Icon name="forward" size={18} />
      </button>
      <p className="muted">
        {new Date(`${date}T12:00:00Z`).toLocaleDateString(
          lang === "ar" ? "ar-DJ-u-nu-latn" : "fr-FR",
          { weekday: "long", day: "numeric", month: "long", year: "numeric" },
        )}
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ actions */

/** Lance une action : son erreur reste affichée jusqu'à la réussite, son message de réussite remplace le précédent. */
export function useRun(after?: () => Promise<unknown> | void) {
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  /** Rend `true` si l'action a réussi : l'appelant peut alors vider son formulaire. */
  const run = async (action: () => Promise<string | void>): Promise<boolean> => {
    setError(null);
    setNotice("");
    try {
      setNotice((await action()) ?? "");
      await after?.();
      return true;
    } catch (e) {
      setError(e);
      return false;
    }
  };
  return { error, notice, run };
}

export async function printHtml(path: string): Promise<void> {
  const r = await api<{ html: string }>(path);
  window.open(URL.createObjectURL(new Blob([r.html], { type: "text/html" })), "_blank");
}

/** Action qui exige un motif écrit : le champ ne s'ouvre qu'à la demande. */
export function WithReason({
  action,
  label = t("common.reason"),
  onConfirm,
  danger,
  primary,
}: {
  action: string;
  label?: string;
  onConfirm: (reason: string) => Promise<boolean>;
  danger?: boolean;
  primary?: boolean;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  if (!open)
    return (
      <button
        className={primary ? "primary" : danger ? "ghost quiet-danger" : "ghost"}
        onClick={() => setOpen(true)}
      >
        {action}
      </button>
    );
  return (
    <div className="reason-box">
      <label>
        {label}
        <input autoFocus value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="actions">
        <Btn
          className="primary"
          why={text.trim().length < 3 ? t("why.reason", { n: 3 }) : null}
          onClick={() =>
            void onConfirm(text.trim()).then((ok) => {
              if (!ok) return;
              setOpen(false);
              setText("");
            })
          }
        >
          {action}
        </Btn>
        <button className="ghost" onClick={() => setOpen(false)}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ période et soignants disponibles */

export interface Period {
  date: string;
  from: string;
  to: string;
}
export const validPeriod = (p: Period): boolean =>
  Boolean(p.date && isTime(p.from) && isTime(p.to) && p.from !== p.to);
/** Une fin plus tôt que le début tombe le lendemain : une opération de nuit passe minuit. */
const endDay = (p: Period): string => (p.to < p.from ? addDays(p.date, 1) : p.date);
export const periodBody = (p: Period): { startsAt: string; endsAt: string } => ({
  startsAt: instantAt(p.date, p.from),
  endsAt: instantAt(endDay(p), p.to),
});

export function PeriodFields({
  value,
  onChange,
}: {
  value: Period;
  onChange: (p: Period) => void;
}): ReactNode {
  return (
    <div className="inline period">
      <label>
        {t("plan.date")}
        <input
          type="date"
          min={today()}
          value={value.date}
          onChange={(e) => onChange({ ...value, date: e.target.value })}
        />
      </label>
      <label>
        {t("plan.from")}
        <TimeInput value={value.from} onChange={(from) => onChange({ ...value, from })} />
      </label>
      <label>
        {t("plan.to")}
        <TimeInput value={value.to} onChange={(to) => onChange({ ...value, to })} />
      </label>
      {validPeriod(value) && value.to < value.from && (
        <span className="badge">{t("plan.nextMorning")}</span>
      )}
    </div>
  );
}

export interface Carer {
  userId: string | null;
  name: string;
  category: string;
  jobTitle: string;
  /** Ce qui l'occupe à ces heures ; `null` si la personne est libre. */
  busy: string | null;
}

/** Soignants et leur disponibilité à ces heures. Relu à chaque changement de période. */
export function useCarers(
  kind: "round" | "operation" | "rehab",
  department: string,
  period: Period,
  ref?: string,
): { carers: Carer[]; error: unknown } {
  const [carers, setCarers] = useState<Carer[]>([]);
  const [error, setError] = useState<unknown>(null);
  const { date, from, to } = period;
  const load = useCallback(async () => {
    const period = { date, from, to };
    if (!validPeriod(period)) return [];
    const { startsAt, endsAt } = periodBody(period);
    const q = new URLSearchParams({
      kind,
      department,
      from: startsAt,
      to: endsAt,
      ...(ref ? { ref } : {}),
    });
    return (await api<{ staff: Carer[] }>(`/api/staff/availability?${q.toString()}`)).staff;
  }, [kind, department, date, from, to, ref]);
  useEffect(() => {
    let stale = false;
    const timer = setTimeout(() => {
      load()
        .then((list) => {
          if (stale) return;
          setCarers(list);
          setError(null);
        })
        .catch((e: unknown) => {
          if (!stale) setError(e);
        });
    }, 200);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [load]);
  return { carers, error };
}

/** Choix d'un soignant : une personne déjà prise ne peut pas être choisie, et l'écran dit par quoi elle est prise. */
export function CarerSelect({
  label,
  carers,
  categories,
  value,
  onChange,
  allowBusy,
}: {
  label: string;
  carers: Carer[];
  categories: readonly string[];
  value: string;
  onChange: (userId: string) => void;
  /** Urgence vitale : une personne prise ailleurs reste choisissable, son conflit reste affiché. */
  allowBusy?: boolean;
}): ReactNode {
  const id = useId();
  const fit = carers.filter((c) => categories.includes(c.category));
  const picked = fit.find((c) => c.userId === value);
  return (
    <div className="field">
      <label>
        {label}
        <select
          value={value}
          aria-describedby={picked?.busy ? id : undefined}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">{t("plan.choose")}</option>
          {fit.map((c, i) => (
            <option
              key={c.userId ?? `none-${i}`}
              value={c.userId ?? ""}
              disabled={!c.userId || (c.busy !== null && !allowBusy)}
            >
              {c.busy ? `${c.name} — ${c.busy}` : `${c.name} · ${c.jobTitle}`}
            </option>
          ))}
        </select>
      </label>
      {picked?.busy && (
        <small id={id} className="field-error">
          {picked.busy}
        </small>
      )}
    </div>
  );
}
export const isFree = (carers: Carer[], userId: string): boolean =>
  carers.some((c) => c.userId === userId && c.busy === null);
