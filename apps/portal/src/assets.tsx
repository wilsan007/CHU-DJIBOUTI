import type { ReactNode } from "react";
import { label, t } from "./i18n.ts";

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
