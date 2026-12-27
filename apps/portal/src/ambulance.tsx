import { useCallback, type ReactNode } from "react";
import { api } from "./api.ts";
import type { Person } from "./care.tsx";
import { t } from "./i18n.ts";
import { ErrorBox, ScrollTable, Skeleton, useLive } from "./ui.tsx";

/** Ce que l'écran des ambulances, les urgences et la direction partagent (P5-07). */

export type MissionStatus =
  "called" | "dispatched" | "on_site" | "transporting" | "arrived" | "no_transport" | "cancelled";
export interface Mission {
  id: string;
  number: string;
  kind: "rescue" | "incoming" | "outgoing";
  status: MissionStatus;
  urgent: boolean;
  plannedFor: string | null;
  place: string;
  toEmergency: boolean;
  destination: string | null;
  reason: string;
  callerName: string | null;
  callerPhone: string | null;
  patient: (Person & { kind: string }) | null;
  sex: "female" | "male" | null;
  estimatedAge: number | null;
  personNote: string | null;
  people: number;
  registered: number;
  transferEncounterId: string | null;
  vehicle: { id: string; name: string; plate: string } | null;
  crew: { memberId: string | null; name: string; duty: string }[];
  calledAt: string;
  dispatchedAt: string | null;
  onSiteAt: string | null;
  departedAt: string | null;
  arrivedAt: string | null;
  closedAt: string | null;
  closeReason: string | null;
  distanceKm: number | null;
}

export const MISSION_FLAG: Record<MissionStatus, string> = {
  called: "flag abnormal",
  dispatched: "badge",
  on_site: "badge",
  transporting: "badge go",
  arrived: "flag ok",
  no_transport: "flag",
  cancelled: "flag",
};

/** La personne, telle qu'on la connaît : son dossier, ou ce qu'en dit l'appelant. */
export const personOf = (m: Mission): string =>
  m.patient
    ? `${m.patient.name} · ${m.patient.identifier}`
    : [
        t("amb.person.unknown"),
        m.sex ? t(`reception.sex.${m.sex}`) : null,
        m.estimatedAge !== null ? t("patient.age", { n: m.estimatedAge }) : null,
        m.personNote,
      ]
        .filter(Boolean)
        .join(" · ");

interface Summary {
  vehicles: { inService: number; outOfService: number; onMission: number };
  missions: {
    total: number;
    waiting: number;
    arrived: number;
    noTransport: number;
    cancelled: number;
  };
  medianMinutes: { toLeave: number | null; toSite: number | null; total: number | null };
  distanceKm: number;
}
const day = (shift: number): string =>
  new Date(Date.now() + (3 + shift * 24) * 3_600_000).toISOString().slice(0, 10);

/** Direction : des nombres sur trente jours, aucun nom. */
export function AmbulanceSummary(): ReactNode {
  const live = useLive(
    useCallback(() => api<Summary>(`/api/ambulance/summary?from=${day(-29)}&to=${day(0)}`), []),
    60_000,
  );
  const s = live.data;
  const minutes = (n: number | null): string => (n === null ? "—" : t("emer.minutes", { n }));
  return (
    <div className="card stack" data-ambulance-summary>
      <h2>{t("amb.summary")}</h2>
      <p className="muted">{t("amb.summary.help")}</p>
      <ErrorBox error={live.error} />
      {!s && !live.error && <Skeleton rows={3} />}
      {s && (
        <ScrollTable name={t("amb.summary")}>
          <table className="table">
            <tbody>
              {(
                [
                  ["amb.count.inService", s.vehicles.inService],
                  ["amb.count.down", s.vehicles.outOfService],
                  ["amb.count.onMission", s.vehicles.onMission],
                  ["amb.count.total", s.missions.total],
                  ["amb.count.waiting", s.missions.waiting],
                  ["amb.count.arrived", s.missions.arrived],
                  ["amb.count.noTransport", s.missions.noTransport],
                  ["amb.count.cancelled", s.missions.cancelled],
                  ["amb.count.toLeave", minutes(s.medianMinutes.toLeave)],
                  ["amb.count.toSite", minutes(s.medianMinutes.toSite)],
                  ["amb.count.toHospital", minutes(s.medianMinutes.total)],
                  ["amb.count.distance", s.distanceKm],
                ] as const
              ).map(([key, n]) => (
                <tr key={key} data-count={key}>
                  <th scope="row">{t(key)}</th>
                  <td className="num nowrap">{n}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      )}
    </div>
  );
}
