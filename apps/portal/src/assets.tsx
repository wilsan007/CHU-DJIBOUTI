import { useCallback, type ReactNode } from "react";
import { api } from "./api.ts";
import { label, t } from "./i18n.ts";
import { Callout, useLive } from "./ui.tsx";

/** Biens durables : types et pièces communes à plusieurs écrans. */

export interface AssetSummary {
  total: number;
  down: number;
  faulty: number;
  openFaults: number;
  departments: {
    code: string | null;
    nameFr: string | null;
    nameAr: string | null;
    total: number;
    down: number;
    faulty: number;
  }[];
}
export interface Fault {
  id: string;
  number: string;
  assetCode: string;
  label: string;
  departmentCode: string | null;
  room: string | null;
  floor: number | null;
  quantity: number;
  blocking: boolean;
  description: string;
  status: "open" | "in_progress" | "closed";
  reportedByName: string | null;
  reportedAt: string;
  startedByName: string | null;
  startedAt: string | null;
  outcome: string | null;
  closingNote: string | null;
  closedByName: string | null;
  closedAt: string | null;
}

/** « 1 hors service · 12 au total » : un nombre nul ne prend pas de place. */
export function AssetFigures({
  n,
}: {
  n: { total: number; down: number; faulty: number };
}): ReactNode {
  return (
    <span className="asset-figures">
      {n.down > 0 && <span className="flag down">{t("assets.count.down", { n: n.down })}</span>}
      {n.faulty > 0 && <span className="flag">{t("assets.count.faulty", { n: n.faulty })}</span>}
      <span>{t("assets.count.total", { n: n.total })}</span>
    </span>
  );
}

export const departmentLabel = (d: AssetSummary["departments"][number]): string =>
  d.code === null ? t("assets.noDepartment") : label(d.nameFr ?? d.code, d.nameAr ?? d.code);

/** Rappel en tête d'un écran de travail : les appareils du service qu'on ne peut pas utiliser. Muet si tout va bien. */
export function DownAssets({ department }: { department: string }): ReactNode {
  const live = useLive(
    useCallback(
      async () =>
        (await api<{ faults: Fault[] }>("/api/assets/faults")).faults.filter(
          (f) => f.blocking && f.departmentCode === department,
        ),
      [department],
    ),
    60_000,
  );
  if (!live.data?.length) return null;
  return (
    <div data-down-assets>
      <Callout>
        <strong>{t("assets.downHere")}</strong>
        <ul>
          {live.data.map((f) => (
            <li key={f.id}>
              {f.label} <span className="code">{f.assetCode}</span>
              {f.quantity > 1 && ` × ${f.quantity}`} · {t(`assets.fault.${f.status}`)}
            </li>
          ))}
        </ul>
      </Callout>
    </div>
  );
}
