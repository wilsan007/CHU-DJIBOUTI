import { useCallback, type ReactNode } from "react";
import { hour } from "./agenda.tsx";
import { api } from "./api.ts";
import { showTime, type Person } from "./care.tsx";
import { getLang, label, t } from "./i18n.ts";
import { IsolationFlags } from "./quality.tsx";
import { ErrorBox, ScrollTable, Skeleton, useLive } from "./ui.tsx";

/** Ce que l'écran des séances, le dossier du médecin et la direction partagent (P5-03). */

export type Kind = "dialysis" | "chemotherapy";
export const KINDS = ["dialysis", "chemotherapy"] as const;
export type SessionStatus = "planned" | "in_progress" | "done" | "absent" | "cancelled";
export interface Station {
  id: string;
  kind: Kind;
  name: string;
  note: string | null;
  status: "in_service" | "out_of_service" | "retired";
  statusReason: string | null;
}
export interface Session {
  id: string;
  number: string;
  programmeId: string;
  kind: Kind;
  patient: Person | null;
  station: { id: string; name: string; status: Station["status"] };
  startsAt: string;
  endsAt: string;
  status: SessionStatus;
  startedAt: string | null;
  startedBy: string | null;
  finishedAt: string | null;
  finishedBy: string | null;
  weightBefore: number | null;
  weightAfter: number | null;
  report?: string | null;
  interruptReason: string | null;
  closeReason: string | null;
}
export interface Programme {
  id: string;
  number: string;
  patient: Person | null;
  kind: Kind;
  act: { code: string; labelFr: string; labelAr: string | null };
  indication: string;
  weekdays: number[];
  everyWeeks: number;
  startTime: string;
  durationMinutes: number;
  stationId: string | null;
  targetWeight: number | null;
  instructions: string | null;
  startsOn: string;
  status: "active" | "ended";
  endReason: string | null;
  endedAt: string | null;
  prescribedBy: string;
  isolation: string[];
  nextAt: string | null;
  upcoming: number;
}
export interface LogLine {
  kind: string;
  note: string | null;
  by: string;
  at: string;
}

export const SESSION_FLAG: Record<SessionStatus, string> = {
  planned: "badge",
  in_progress: "badge go",
  done: "flag ok",
  absent: "flag abnormal",
  cancelled: "flag",
};
/** Jour de la semaine, 1 = lundi, dans la langue de l'écran. */
export const weekday = (n: number, width: "short" | "long" = "short"): string =>
  new Intl.DateTimeFormat(getLang() === "ar" ? "ar" : "fr-FR", {
    weekday: width,
    timeZone: "UTC",
  }).format(new Date(Date.UTC(2024, 0, n)));
export const rhythm = (p: Pick<Programme, "weekdays" | "everyWeeks" | "startTime">): string =>
  [
    p.weekdays.map((d) => weekday(d)).join(", "),
    p.everyWeeks > 1 ? t("ses.everyWeeks.n", { n: p.everyWeeks }) : null,
    p.startTime,
  ]
    .filter(Boolean)
    .join(" · ");
export const kg = (n: number | null): string =>
  n === null ? "—" : t("ses.kg", { n: n.toLocaleString("fr-FR") });

export function LogList({ log }: { log: LogLine[] }): ReactNode {
  return (
    <details data-log>
      <summary>{t("ses.log")}</summary>
      <ul className="plain">
        {log.map((l, i) => (
          <li key={`${l.at}-${i}`} data-event={l.kind}>
            {t(`ses.log.${l.kind}`)}
            {l.note ? ` : ${l.note}` : ""}{" "}
            <span className="muted">
              {showTime(l.at)} · {l.by}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Ce que le tableau du jour ajoute à une séance. */
export interface SessionFlags {
  isolation: string[];
  /** Séance d'un autre jour restée sans suite. */
  late: boolean;
  /** Vide quand la question ne se pose plus. */
  paid: boolean | null;
  awaiting: number;
}
export function SessionList({
  sessions,
  picked,
  onPick,
  dated = false,
}: {
  sessions: (Session & Partial<SessionFlags>)[];
  picked: string | null;
  onPick: (id: string) => void;
  dated?: boolean;
}): ReactNode {
  return (
    <ul className="list">
      {sessions.map((s) => (
        <li key={s.id} data-session={s.number}>
          <button
            className={picked === s.id ? "row active" : "row"}
            aria-current={picked === s.id ? "true" : undefined}
            onClick={() => onPick(s.id)}
          >
            <span className="row-top">
              <strong>{s.patient?.name ?? "—"}</strong>
              <bdi className="code">
                {dated ? showTime(s.startsAt) : `${hour(s.startsAt)}–${hour(s.endsAt)}`}
              </bdi>
            </span>
            <span className="row-flags">
              <span className={SESSION_FLAG[s.status]} data-status={s.status}>
                {t(`ses.status.${s.status}`)}
              </span>
              <span className="badge">{s.station.name}</span>
              {s.paid === false && (
                <span className="flag abnormal" data-unpaid>
                  {t(s.awaiting ? "ses.awaiting" : "ses.unpaid")}
                </span>
              )}
              {s.status === "planned" && s.station.status !== "in_service" && (
                <span className="flag critical">{t("ses.toMove")}</span>
              )}
              {(s.status === "planned" || s.status === "in_progress") && (
                <IsolationFlags kinds={s.isolation} />
              )}
              {s.interruptReason && <span className="flag">{t("ses.interrupted")}</span>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Dossier du médecin : programmes suivis et dernières séances. Rien à montrer : rien ne s'affiche. */
export function PatientSessions({ patientId }: { patientId: string }): ReactNode {
  const live = useLive(
    useCallback(
      () =>
        api<{ programmes: Programme[]; sessions: Session[] }>(
          `/api/sessions/patients/${patientId}`,
        ),
      [patientId],
    ),
  );
  const d = live.data;
  if (!d || d.programmes.length === 0) return <ErrorBox error={live.error} />;
  return (
    <div className="block" data-patient-sessions>
      <h3>{t("ses.history")}</h3>
      <ErrorBox error={live.error} />
      <ul className="plain">
        {d.programmes.map((p) => (
          <li key={p.id}>
            <strong>{t(`ses.kind.${p.kind}`)}</strong> · {label(p.act.labelFr, p.act.labelAr)} ·{" "}
            {rhythm(p)}{" "}
            <span className={p.status === "active" ? "badge go" : "flag"}>
              {t(`ses.programme.${p.status}`)}
            </span>
            {p.nextAt && (
              <span className="muted"> {t("ses.next", { at: showTime(p.nextAt) })}</span>
            )}
          </li>
        ))}
      </ul>
      {d.sessions.length > 0 && (
        <details>
          <summary>{t("ses.history.last", { n: d.sessions.length })}</summary>
          <ul className="plain">
            {d.sessions.map((s) => (
              <li key={s.id}>
                {showTime(s.startsAt)} · {t(`ses.kind.${s.kind}`)}{" "}
                <span className={SESSION_FLAG[s.status]}>{t(`ses.status.${s.status}`)}</span>
                {s.weightBefore !== null || s.weightAfter !== null
                  ? ` · ${kg(s.weightBefore)} → ${kg(s.weightAfter)}`
                  : ""}
                {s.report ? <p className="report-text muted">{s.report}</p> : null}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

interface Summary {
  kinds: {
    kind: Kind;
    stations: number;
    down: number;
    patients: number;
    planned: number;
    done: number;
    interrupted: number;
    absent: number;
    cancelled: number;
    medianMinutes: number | null;
  }[];
}
const day = (shift: number): string =>
  new Date(Date.now() + (3 + shift * 24) * 3_600_000).toISOString().slice(0, 10);

/** Direction : des nombres sur trente jours, aucun nom. */
export function SessionSummary(): ReactNode {
  const live = useLive(
    useCallback(() => api<Summary>(`/api/sessions/summary?from=${day(-29)}&to=${day(0)}`), []),
    60_000,
  );
  const s = live.data;
  return (
    <div className="card stack" data-session-summary>
      <h2>{t("ses.summary")}</h2>
      <p className="muted">{t("ses.summary.help")}</p>
      <ErrorBox error={live.error} />
      {!s && !live.error && <Skeleton rows={3} />}
      {s && (
        <ScrollTable name={t("ses.summary")}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{t("ses.summary.count")}</th>
                {s.kinds.map((k) => (
                  <th key={k.kind} scope="col" className="num">
                    {t(`ses.kind.${k.kind}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(
                [
                  "patients",
                  "stations",
                  "down",
                  "planned",
                  "done",
                  "interrupted",
                  "absent",
                  "cancelled",
                  "medianMinutes",
                ] as const
              ).map((key) => (
                <tr key={key} data-count={key}>
                  <th scope="row">{t(`ses.count.${key}`)}</th>
                  {s.kinds.map((k) => (
                    <td key={k.kind} className="num nowrap">
                      {key === "medianMinutes"
                        ? k[key] === null
                          ? "—"
                          : t("emer.minutes", { n: k[key] })
                        : k[key]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      )}
    </div>
  );
}
