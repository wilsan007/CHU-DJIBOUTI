import { type ReactNode } from "react";
import { showTime } from "./care.tsx";
import { label, t } from "./i18n.ts";

/** Ce que la feuille de réanimation, les dispositifs, la relève et leurs réglages partagent (P4-06). */

export const LEVELS = ["ward", "intermediate", "icu"] as const;
export type Level = (typeof LEVELS)[number];
/** Le niveau « service » est le cas ordinaire : il ne s'affiche pas. */
export const LevelFlag = ({ level }: { level: Level | undefined }): ReactNode =>
  level && level !== "ward" ? (
    <span className={level === "icu" ? "flag abnormal" : "flag"} data-level={level}>
      {t(`icu.level.${level}`)}
    </span>
  ) : null;

export const SECTIONS = [
  "fluid_in",
  "fluid_out",
  "ventilation",
  "monitoring",
  "score",
  "device",
] as const;
export type Section = (typeof SECTIONS)[number];
export interface IcuItem {
  code: string;
  section: Section;
  labelFr: string;
  labelAr: string;
  valueType: "number" | "text";
  unit: string | null;
  hardMin: number | null;
  warnMin: number | null;
  warnMax: number | null;
  hardMax: number | null;
  validatedBy: string | null;
  validatedOn: string | null;
  active: boolean;
}
export interface IcuSettings {
  dayStartHour: number;
  version: number;
  validated: boolean;
  validatedBy: string | null;
  validatedOn: string | null;
}
export interface Traced {
  id: string;
  code: string;
  observedAt: string;
  recordedBy: { id: string; name: string | null };
  corrects: string | null;
  correctionReason: string | null;
  superseded: boolean;
}
export interface Fluid extends Traced {
  direction: "in" | "out";
  volumeMl: number | null;
}
export interface Measure extends Traced {
  device: string;
  value: number | string | null;
  unit: string | null;
  unusual: boolean;
}
export interface VitalRecord {
  id: string;
  vitals: { kind: string; value: number; unit: string; unusual: boolean }[];
  observedAt: string;
  recordedBy: { name: string | null };
  correctionReason: string | null;
  superseded: boolean;
}
interface DeviceEvent {
  seq: number;
  action: "placed" | "removed" | "corrected" | "voided";
  code: string;
  site: string | null;
  placedAt: string;
  removedAt: string | null;
  reason: string | null;
  by: string | null;
  at: string;
  superseded: boolean;
}
export interface Device {
  id: string;
  seq: number;
  code: string;
  site: string | null;
  placedAt: string;
  removedAt: string | null;
  voided: boolean;
  minutes: number;
  events: DeviceEvent[];
}
interface Dose {
  outcome: "given" | "refused" | "withheld";
  givenAt: string;
}
interface Order {
  id: string;
  label: string;
}
export interface Passage {
  level: Level;
  beds: string[];
  from: string;
  to: string | null;
  reason: string | null;
  by: string | null;
}
export interface Sheet {
  date: string;
  today: string;
  from: string;
  to: string;
  settings: IcuSettings;
  items: IcuItem[];
  passages: Passage[];
  records: VitalRecord[];
  fluids: Fluid[];
  measures: Measure[];
  balances: { date: string; in: number | null; out: number | null; balance: number | null }[];
  devices: Device[];
  treatments: {
    doses: { order: Order; scheduledFor: string; administration: Dose | null }[];
    asNeeded: { order: Order; administrations: Dose[] }[];
  };
}

const figure = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 3 });
export const show = (v: number | string | null | undefined): string =>
  v === null || v === undefined ? "—" : typeof v === "number" ? figure.format(v) : v;
/** Volume isolé de gauche à droite : en arabe, le signe resterait sinon du mauvais côté. */
export const ml = (v: number | null, signed = false): string =>
  v === null
    ? "—"
    : `\u2066${signed && v > 0 ? "+" : v < 0 ? "\u2212" : ""}${figure.format(Math.abs(v))} ml\u2069`;
/** « 3 j 4 h », « 2 h 05 », « 45 min ». */
export const lasting = (minutes: number): string => {
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  if (d > 0) return t("icu.days", { d, h });
  return minutes < 60
    ? t("emer.minutes", { n: minutes })
    : t("emer.hours", { h, m: String(minutes % 60).padStart(2, "0") });
};
export const minutesBetween = (from: string, to: string | null): number =>
  Math.max(0, Math.floor(((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 60_000));

export const itemName = (items: readonly IcuItem[], code: string): string => {
  const i = items.find((x) => x.code === code);
  return i ? label(i.labelFr, i.labelAr) : code;
};
export const withUnit = (i: IcuItem): string =>
  `${label(i.labelFr, i.labelAr)}${i.unit ? ` (\u2066${i.unit}\u2069)` : ""}`;

/** « En réanimation depuis le… » : lu sur les changements de lit, jamais saisi à part. */
export function Passages({ list }: { list: readonly Passage[] }): ReactNode {
  const now = list.at(-1);
  if (!now || list.every((p) => p.level === "ward")) return null;
  return (
    <div data-passages>
      {!now.to && (
        <p>
          {t("icu.since", {
            level: t(`icu.level.${now.level}`),
            at: showTime(now.from),
            for: lasting(minutesBetween(now.from, null)),
          })}
        </p>
      )}
      <details>
        <summary>{t("icu.passages")}</summary>
        <ul className="plain">
          {list.map((p) => (
            <li key={p.from} className="item" data-passage={p.level}>
              <span className="grow">
                <strong>{t(`icu.level.${p.level}`)}</strong> · <bdi>{p.beds.join(", ")}</bdi>
                <br />
                <span className="muted">
                  {t(p.to ? "icu.passage.closed" : "icu.passage.open", {
                    from: showTime(p.from),
                    to: p.to ? showTime(p.to) : "",
                  })}
                  {" · "}
                  {lasting(minutesBetween(p.from, p.to))}
                  {p.reason && (
                    <>
                      {" · "}
                      <bdi>{p.reason}</bdi>
                      {p.by ? ` (${p.by})` : ""}
                    </>
                  )}
                </span>
              </span>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
