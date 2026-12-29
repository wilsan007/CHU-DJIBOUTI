import { useCallback, type ReactNode } from "react";
import { api } from "./api.ts";
import { todayLocal, type FieldSpec } from "./care.tsx";
import { label, t } from "./i18n.ts";
import { ErrorBox, ScrollTable, Skeleton, useLive } from "./ui.tsx";

/** Ce que la qualité, l'hospitalisation, « Mon espace » et la direction partagent (P5-02). */

export interface Department {
  code: string;
  nameFr: string;
  nameAr: string;
}
export function useQualityDepartments(): Department[] {
  const live = useLive(
    useCallback(
      async () =>
        (await api<{ departments: Department[] }>("/api/quality/departments")).departments,
      [],
    ),
  );
  return live.data ?? [];
}
export const nameOf = (list: readonly Department[], code: string): string => {
  const d = list.find((x) => x.code === code);
  return d ? label(d.nameFr, d.nameAr) : code;
};
export const KINDS = [
  "fall",
  "medication",
  "identity",
  "care",
  "transfusion",
  "infection",
  "equipment",
  "blood_exposure",
  "delay",
  "violence",
  "premises",
  "other",
] as const;
export const SEVERITIES = ["none", "minor", "serious", "critical"] as const;
export const SEVERITY_FLAG: Record<string, string> = {
  none: "flag",
  minor: "flag",
  serious: "flag abnormal",
  critical: "flag critical",
};
export const INCIDENT_FLAG: Record<string, string> = {
  reported: "flag abnormal",
  analysing: "badge",
  closed: "flag ok",
};
export type Status = "reported" | "analysing" | "closed";

export interface Infection {
  id: string;
  stayId: string;
  stayNumber: string | null;
  bedCode: string | null;
  ward: string | null;
  inBed: boolean;
  patient: { name: string; identifier: string } | null;
  site: string;
  siteNote: string | null;
  germ: string | null;
  detectedOn: string;
  hospitalAcquired: boolean | null;
  isolation: string | null;
  isolatedAt: string | null;
  note: string | null;
  resolvedOn: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  recordedByName: string;
  recordedAt: string;
  events: { kind: string; note: string | null; by: string; at: string }[];
}
export const INFECTION_FIELDS: readonly FieldSpec[] = [
  {
    key: "site",
    type: "choice",
    label: "qual.site",
    options: [
      "urinary",
      "respiratory",
      "blood",
      "surgical",
      "skin",
      "digestive",
      "catheter",
      "other",
    ],
    optionPrefix: "qual.site.",
    required: true,
  },
  { key: "siteNote", type: "line", label: "qual.siteNote" },
  { key: "germ", type: "line", label: "qual.germ" },
  { key: "detectedOn", type: "date", label: "qual.detectedOn", required: true },
  {
    key: "hospitalAcquired",
    type: "bool",
    label: "qual.acquired",
    emptyLabel: "qual.acquired.unknown",
  },
  { key: "note", type: "text", label: "qual.note" },
];
export const ISOLATIONS = ["contact", "droplet", "air", "protective"] as const;

/** Séjours en isolement, pour la liste et le plan des lits. Une lecture ratée se dit : un patient isolé ne doit pas passer pour un autre. */
export function useIsolations(): { of: Map<string, string[]>; error: unknown } {
  const live = useLive(
    useCallback(
      async () =>
        (
          await api<{ isolations: { stayId: string; kinds: string[] }[] }>(
            "/api/quality/isolations",
          )
        ).isolations,
      [],
    ),
    15_000,
  );
  return { of: new Map((live.data ?? []).map((i) => [i.stayId, i.kinds])), error: live.error };
}
export const IsolationFlags = ({ kinds }: { kinds: string[] | undefined }): ReactNode =>
  kinds?.map((k) => (
    <span key={k} className="flag critical" data-isolation={k}>
      {t(`qual.isolation.${k}`)}
    </span>
  ));

export interface Counts {
  incidents: {
    total: number;
    byKind: Record<string, number>;
    bySeverity: Record<string, number>;
    byDepartment: Record<string, number>;
    waiting: number;
    analysing: number;
    openActions: number;
    lateActions: number;
    closed: number;
    medianDaysToClose: number | null;
  };
  infections: { total: number; acquired: number; undetermined: number; isolatedNow: number };
}
const daysAgo = (n: number): string =>
  new Date(Date.parse(`${todayLocal()}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

/** Des nombres sur trente jours, aucun nom ni numéro. */
export function QualitySummary(): ReactNode {
  const departments = useQualityDepartments();
  const live = useLive(
    useCallback(
      () => api<Counts>(`/api/quality/summary?from=${daysAgo(29)}&to=${todayLocal()}`),
      [],
    ),
    60_000,
  );
  const s = live.data;
  const i = s?.incidents;
  const parts = (of: Record<string, number>, name: (key: string) => string): string =>
    Object.entries(of)
      .map(([k, n]) => `${name(k)} ${n}`)
      .join(", ");
  return (
    <div className="card stack" data-quality-summary>
      <h2>{t("qual.summary")}</h2>
      <p className="muted">{t("qual.summary.help")}</p>
      <ErrorBox error={live.error} />
      {!s && !live.error && <Skeleton rows={4} />}
      {s && i && (
        <ScrollTable name={t("qual.summary")}>
          <table className="table">
            <tbody>
              {(
                [
                  ["total", i.total],
                  ["severity", parts(i.bySeverity, (k) => t(`qual.severity.${k}`))],
                  ["kind", parts(i.byKind, (k) => t(`qual.kind.${k}`))],
                  ["department", parts(i.byDepartment, (k) => nameOf(departments, k))],
                  ["waiting", i.waiting],
                  ["analysing", i.analysing],
                  ["closed", i.closed],
                  [
                    "days",
                    i.medianDaysToClose === null
                      ? "—"
                      : t("qual.days", { n: i.medianDaysToClose.toLocaleString("fr-FR") }),
                  ],
                  ["openActions", i.openActions],
                  ["lateActions", i.lateActions],
                  ["infections", s.infections.total],
                  ["acquired", s.infections.acquired],
                  ["undetermined", s.infections.undetermined],
                  ["isolated", s.infections.isolatedNow],
                ] as const
              ).map(([key, n]) => (
                <tr key={key} data-count={key}>
                  <th scope="row">{t(`qual.count.${key}`)}</th>
                  <td>{n === "" ? "—" : n}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      )}
    </div>
  );
}
