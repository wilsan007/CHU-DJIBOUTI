import { esc } from "../../common/html.ts";
import { localDate } from "../../common/time.ts";
import type { PatientSummary } from "../identity/interface.ts";
import type { FilledForm } from "./forms.ts";
import type { Consultation } from "./service.ts";

export interface TreatmentLine {
  fr: string;
  ar: string;
}

/** Texte libre : les retours à la ligne du praticien sont gardés, dans le sens d'écriture de chaque paragraphe. */
const prose = (s: string): string =>
  s.trim()
    ? s
        .trim()
        .split(/\r?\n/)
        .map((l) => `<div dir="auto">${esc(l) || "&nbsp;"}</div>`)
        .join("")
    : "<p>—</p>";

const VITAL_LABELS: Record<string, { fr: string; ar: string }> = {
  weight: { fr: "Poids", ar: "الوزن" },
  height: { fr: "Taille", ar: "الطول" },
  systolic: { fr: "Tension systolique", ar: "الضغط الانقباضي" },
  diastolic: { fr: "Tension diastolique", ar: "الضغط الانبساطي" },
  temperature: { fr: "Température", ar: "الحرارة" },
  pulse: { fr: "Pouls", ar: "النبض" },
  spo2: { fr: "Saturation en oxygène", ar: "تشبع الأكسجين" },
};

const list = (items: string[]): string =>
  items.length ? `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : "<p>—</p>";

const answers = (form: FilledForm, lang: "fr" | "ar"): string =>
  list(
    form.lines.map((l) =>
      lang === "fr" ? `${l.labelFr} : ${l.valueFr}` : `${l.labelAr} : ${l.valueAr}`,
    ),
  );

/** Compte rendu d'un acte technique (endoscopie, audiométrie…), même présentation que celui de la consultation. */
export function renderActReport(input: { form: FilledForm; patient: PatientSummary }): string {
  const f = input.form;
  const date = localDate(new Date(f.recordedAt));
  const who = `${esc(input.patient.name)} (${esc(input.patient.identifier)})`;
  const author = esc(f.recordedByName ?? "—");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(f.titleFr)} ${esc(date)}</title></head><body>
<table width="100%"><tr>
<td valign="top" width="50%"><h2>CHU Djibouti — ${esc(f.titleFr)}</h2>
<p>Date : ${esc(date)}<br>Patient : ${who}<br>Auteur : ${author}<br>Révision : ${f.revision}</p>${answers(f, "fr")}</td>
<td valign="top" width="50%" dir="rtl" lang="ar" style="text-align:right"><h2>مستشفى جيبوتي الجامعي — ${esc(f.titleAr)}</h2>
<p>التاريخ : ${esc(date)}<br>المريض : ${who}<br>المحرر : ${author}<br>المراجعة : ${f.revision}</p>${answers(f, "ar")}</td>
</tr></table></body></html>`;
}

/**
 * Compte rendu bilingue (français à gauche, arabe à droite) : une page HTML autonome, imprimable ou
 * convertible en PDF par le navigateur. Il est archivé tel quel dans le dossier et ne change plus.
 */
export function renderReport(input: {
  consultation: Consultation;
  forms: FilledForm[];
  treatment: TreatmentLine[];
  patient: PatientSummary | null;
  practitionerName: string;
}): string {
  const c = input.consultation;
  const date = localDate(new Date(c.openedAt));
  const vitals = (c.vitals ?? []).map((v) => {
    const l = VITAL_LABELS[v.kind] ?? { fr: v.kind, ar: v.kind };
    return { fr: `${l.fr} : ${v.value} ${v.unit}`, ar: `${l.ar} : ${v.value} ${v.unit}` };
  });
  const dx = c.diagnoses ?? [];
  const files = (c.attachments ?? [])
    .filter((a) => !a.voidedAt)
    .map((a) => (a.title ? `${a.title} (${a.filename})` : a.filename));
  return `<!doctype html><html><head><meta charset="utf-8"><title>Compte rendu ${esc(date)}</title></head><body>
<table width="100%"><tr>
<td valign="top" width="50%"><h2>CHU Djibouti — Compte rendu de consultation</h2>
<p>Date : ${esc(date)}<br>Patient : ${esc(input.patient?.name ?? "—")} (${esc(input.patient?.identifier ?? "—")})<br>Praticien : ${esc(input.practitionerName)}</p>
<h3>Motif</h3>${prose(c.reason)}<h3>Examen</h3>${prose(c.exam)}
<h3>Constantes</h3>${list(vitals.map((v) => v.fr))}
${input.forms.map((f) => `<h3>${esc(f.titleFr)}</h3>${answers(f, "fr")}`).join("")}
<h3>Diagnostics (CIM-10)</h3>${list(dx.map((d) => `${d.code} · ${d.labelFr}${d.primary ? " (principal)" : ""}`))}
<h3>Traitement prescrit</h3>${list(input.treatment.map((x) => x.fr))}
<h3>Notes</h3>${prose(c.notes)}
<h3>Pièces jointes</h3>${list(files)}</td>
<td valign="top" width="50%" dir="rtl" lang="ar" style="text-align:right"><h2>مستشفى جيبوتي الجامعي — تقرير الاستشارة</h2>
<p>التاريخ : ${esc(date)}<br>المريض : ${esc(input.patient?.name ?? "—")} (${esc(input.patient?.identifier ?? "—")})<br>الطبيب : ${esc(input.practitionerName)}</p>
<h3>سبب الزيارة</h3>${prose(c.reason)}<h3>الفحص</h3>${prose(c.exam)}
<h3>العلامات الحيوية</h3>${list(vitals.map((v) => v.ar))}
${input.forms.map((f) => `<h3>${esc(f.titleAr)}</h3>${answers(f, "ar")}`).join("")}
<h3>التشخيص (ICD-10)</h3>${list(dx.map((d) => `${d.code} · ${d.labelAr}${d.primary ? " (رئيسي)" : ""}`))}
<h3>العلاج الموصوف</h3>${list(input.treatment.map((x) => x.ar))}
<h3>ملاحظات</h3>${prose(c.notes)}
<h3>المرفقات</h3>${list(files)}</td>
</tr></table></body></html>`;
}
