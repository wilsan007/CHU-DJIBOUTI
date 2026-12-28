import { useCallback, useState, type ReactNode } from "react";
import { api } from "./api.ts";
import { t } from "./i18n.ts";
import {
  instantAt,
  isTime,
  localDay,
  localStamp,
  localTime,
  TimeInput,
  today,
} from "./inpatient.tsx";
import { useLive } from "./ui.tsx";

/** Pannes et fiches papier (P6-08) : ce que partagent l'écran « Panne » et la feuille de soins. */

export const FORMS = ["admission", "record", "order", "receipt"] as const;
export type Form = (typeof FORMS)[number];
export type Kind =
  | "record"
  | "administration"
  | "prescription"
  | "note"
  | "bed"
  | "admission"
  | "order"
  | "payment"
  | "void";

export interface Outage {
  id: string;
  startedAt: string;
  endedAt: string;
  note: string | null;
  declaredBy: string | null;
  closedAt: string | null;
  closedBy: string | null;
  closingNote: string | null;
}
export interface Entry {
  id: string;
  outageId: string;
  sheet: string;
  line: number;
  kind: Kind;
  status: "started" | "done" | "abandoned";
  occurredAt: string;
  amount: number | null;
  reference: string | null;
  note: string | null;
  recordedBy: { id: string; name: string | null };
  recordedAt: string;
  patient: { name: string; identifier: string } | null;
}
export interface OutageDetail extends Outage {
  entries: Entry[];
  missingReceipts: string[];
}
export const outageName = (o: Outage): string =>
  `${localStamp(o.startedAt)} – ${localStamp(o.endedAt)}`;

export const useOutages = () =>
  useLive(
    useCallback(
      async () => (await api<{ outages: Outage[] }>("/api/downtime/outages")).outages,
      [],
    ),
    30_000,
  );

/* ------------------------------------------------------------------ date et heure réelles */

export interface Moment {
  date: string;
  time: string;
}
export const momentOf = (iso: string): Moment => ({ date: localDay(iso), time: localTime(iso) });
export const momentIso = (m: Moment): string | null =>
  m.date && isTime(m.time) ? instantAt(m.date, m.time) : null;

export function MomentFields({
  dateLabel,
  timeLabel,
  value,
  onChange,
  name,
}: {
  dateLabel: string;
  timeLabel: string;
  value: Moment;
  onChange: (m: Moment) => void;
  name: string;
}): ReactNode {
  return (
    <div className="care-grid" data-moment={name}>
      <label>
        {dateLabel}
        <input
          type="date"
          max={today()}
          value={value.date}
          onChange={(e) => onChange({ ...value, date: e.target.value })}
        />
      </label>
      <label>
        {timeLabel}
        <TimeInput value={value.time} onChange={(time) => onChange({ ...value, time })} />
      </label>
    </div>
  );
}

/* ------------------------------------------------------------------ mention « saisi après une panne » */

interface Mark {
  entityId: string;
  sheet: string;
  line: number;
  recordedAt: string;
}
/** Soins de ce séjour ressaisis depuis une fiche papier, par identifiant du soin. */
export function usePaperMarks(stayId: string): Map<string, Mark> {
  const live = useLive(
    useCallback(
      async () => (await api<{ marks: Mark[] }>(`/api/downtime/marks?stayId=${stayId}`)).marks,
      [stayId],
    ),
    30_000,
  );
  return new Map(live.data?.map((m) => [m.entityId, m]));
}
export function PaperMark({ mark }: { mark: Mark | undefined }): ReactNode {
  const [open, setOpen] = useState(false);
  if (!mark) return null;
  return (
    <span className="paper-mark">
      <button
        className="badge"
        aria-expanded={open}
        data-paper-mark={mark.sheet}
        onClick={() => setOpen(!open)}
      >
        {t("down.mark")}
      </button>
      {open && (
        <small className="muted">
          {t("down.mark.detail", {
            sheet: mark.sheet,
            line: mark.line,
            at: localStamp(mark.recordedAt),
          })}
        </small>
      )}
    </span>
  );
}
