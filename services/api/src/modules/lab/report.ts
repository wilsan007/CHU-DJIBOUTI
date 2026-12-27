import { both, page, row, when } from "../../common/document.ts";
import { esc } from "../../common/html.ts";
import type { PatientSummary } from "../identity/interface.ts";

const FLAG: Record<string, { fr: string; ar: string } | undefined> = {
  low: { fr: "Bas", ar: "منخفض" },
  high: { fr: "Haut", ar: "مرتفع" },
  critical_low: { fr: "CRITIQUE bas", ar: "منخفض حرج" },
  critical_high: { fr: "CRITIQUE haut", ar: "مرتفع حرج" },
};

export interface ReportResult {
  labelFr: string;
  labelAr: string;
  loinc: string;
  value: number | string | null;
  unit: string | null;
  flag: string;
  refLow: number | null;
  refHigh: number | null;
  validatedAt: string | null;
  validatedBy: string | null;
  collectedAt: string;
}

const reference = (r: ReportResult): string => {
  if (r.refLow !== null && r.refHigh !== null) return `${r.refLow} – ${r.refHigh}`;
  if (r.refLow !== null) return `≥ ${r.refLow}`;
  return r.refHigh !== null ? `≤ ${r.refHigh}` : "—";
};

/** Compte rendu bilingue : uniquement des résultats validés. */
export function renderReport(input: {
  number: string;
  patient: PatientSummary | null;
  prescriber: string;
  results: ReportResult[];
}): string {
  const rows = input.results
    .map((r) => {
      const flag = FLAG[r.flag];
      return `<tr><td>${both(r.labelFr, r.labelAr)}<small>LOINC ${esc(r.loinc)}</small></td>
<td class="n"><strong><bdi dir="ltr">${esc(String(r.value ?? ""))}</bdi></strong> <bdi dir="ltr">${esc(r.unit ?? "")}</bdi></td>
<td class="n"><bdi dir="ltr">${esc(reference(r))}</bdi></td><td>${flag ? both(flag.fr, flag.ar) : ""}</td></tr>`;
    })
    .join("");
  const collected = [...new Set(input.results.map((r) => when(r.collectedAt)))].join(", ");
  const validated = [
    ...new Set(
      input.results.flatMap((r) =>
        r.validatedAt
          ? [`${when(r.validatedAt)}${r.validatedBy ? ` (${r.validatedBy})` : ""}`]
          : [],
      ),
    ),
  ].join(", ");
  return page(
    `Laboratoire : compte rendu ${input.number}`,
    `المختبر: نتائج التحاليل ${input.number}`,
    `<table><tbody>
${row("Patient", "المريض", input.patient ? `${esc(input.patient.name)} (${esc(input.patient.identifier)})` : "—")}
${row("Prescripteur", "طالب التحليل", esc(input.prescriber))}
${row("Prélevé le", "تاريخ السحب", esc(collected))}
${row("Validé par le biologiste le", "صادق عليه الطبيب الحيوي في", esc(validated))}
</tbody></table>
<table><thead><tr><th>${both("Analyse", "التحليل")}</th><th class="n">${both("Résultat", "النتيجة")}</th><th class="n">${both("Référence", "المرجع")}</th><th>${both("Remarque", "ملاحظة")}</th></tr></thead><tbody>${rows}</tbody></table>`,
  );
}
