import { esc } from "../../common/html.ts";
import { formatLocal, localDate } from "../../common/time.ts";
import type { vaccinationCard } from "../vaccination/service.ts";
import { birthText } from "../identity/interface.ts";
import { ageOn, type ChildRecord } from "./service.ts";

type Pair = readonly [fr: string, ar: string];
const RESULTS: Record<string, Pair> = {
  normal: ["Normal", "طبيعي"],
  abnormal: ["Anormal", "غير طبيعي"],
  recheck: ["À revoir", "يعاد الفحص"],
  acquired: ["Acquis", "مكتسب"],
  not_yet: ["Pas encore", "ليس بعد"],
  done: ["Fait", "تم"],
  refused: ["Refusé", "مرفوض"],
};
const KINDS: Record<string, Pair> = {
  fever: ["Fièvre", "حمى"],
  local: ["Douleur ou gonflement", "ألم أو تورم"],
  crying: ["Pleurs prolongés", "بكاء مستمر"],
  rash: ["Éruption", "طفح جلدي"],
  vomiting: ["Vomissements", "قيء"],
  lethargy: ["Somnolence", "خمول"],
  seizure: ["Convulsions", "تشنجات"],
  breathing: ["Gêne respiratoire", "ضيق التنفس"],
  anaphylaxis: ["Réaction allergique grave", "حساسية شديدة"],
  abscess: ["Abcès", "خراج"],
  other: ["Autre", "أخرى"],
};
const SEVERITY: Record<string, Pair> = {
  mild: ["légère", "خفيفة"],
  moderate: ["modérée", "متوسطة"],
  severe: ["grave", "شديدة"],
};
const both = ([fr, ar]: Pair): string => `${esc(fr)} <bdi lang="ar" dir="rtl">${esc(ar)}</bdi>`;
const pair = (map: Record<string, Pair>, key: string): string => both(map[key] ?? [key, key]);

const table = (head: readonly Pair[], rows: readonly (readonly string[])[]): string =>
  rows.length === 0
    ? `<p>${both(["Aucun enregistrement", "لا توجد بيانات"])}</p>`
    : `<table><thead><tr>${head.map((h) => `<th>${both(h)}</th>`).join("")}</tr></thead><tbody>${rows
        .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`)
        .join("")}</tbody></table>`;
const value = (v: unknown, unit = ""): string =>
  v === null || v === undefined ? "—" : esc(`${String(v)}${unit}`);
const day = (d: string | null): string =>
  d ? esc(`${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`) : "—";
const kg = (g: number | null | undefined): string => value(g == null ? null : g / 1000, " kg");

/** Carnet de santé bilingue. Les lignes annulées n'y figurent pas : le papier remis à la famille ne porte que le valable. */
export function renderChildCard(
  child: ChildRecord,
  vaccination: Awaited<ReturnType<typeof vaccinationCard>>,
): string {
  const { patient, birth, mother } = child;
  const age = (on: string): string => {
    if (!patient.birthDate) return "—";
    const a = ageOn(patient.birthDate, on);
    return a.months < 1 ? `${a.days} j` : `${a.months} m`;
  };
  const labels = new Map(child.items.map((i) => [i.code, [i.labelFr, i.labelAr] as const]));
  const vaccines = new Map(
    vaccination.vaccines.map((v) => [v.code, [v.labelFr, v.labelAr] as const]),
  );
  const label = (map: Map<string, Pair>, code: string) => both(map.get(code) ?? [code, code]);
  const valid = <T extends { voidedAt: string | null }>(rows: T[]) =>
    rows.filter((r) => !r.voidedAt);
  const doseOf = new Map(vaccination.doses.map((d) => [d.id, d]));
  const born = birth ? formatLocal(new Date(birth.bornAt)) : null;
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Carnet ${esc(patient.identifier)}</title>
<style>body{font:13px/1.45 system-ui,sans-serif;margin:24px}h1{font-size:20px}h2{font-size:15px;margin:18px 0 6px}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:4px 6px;text-align:start;vertical-align:top}
tr{break-inside:avoid}bdi{margin-inline-start:6px}</style></head><body>
<h1>${both(["CHU Djibouti — Carnet de santé de l'enfant", "مستشفى جيبوتي الجامعي — الدفتر الصحي للطفل"])}</h1>
<p><strong>${esc(patient.name)}</strong> (${esc(patient.identifier)})<br>
${both(["Né(e) le", "تاريخ الميلاد"])} : ${esc(birthText(patient)) || "—"}${born ? ` ${esc(born.time)}` : ""}<br>
${both(["Mère", "الأم"])} : ${mother ? `${esc(mother.name)} (${esc(mother.identifier)})` : "—"}<br>
${both(["Imprimé le", "تاريخ الطباعة"])} : ${day(localDate(new Date()))}</p>
${
  birth
    ? `<h2>${both(["Naissance", "الولادة"])}</h2><p>${both(["Poids", "الوزن"])} : ${kg(birth.weightG)} · ${both(["Taille", "الطول"])} : ${value(birth.lengthCm, " cm")} · ${both(["Tour de tête", "محيط الرأس"])} : ${value(birth.headCm, " cm")} · Apgar : ${[birth.apgar1, birth.apgar5, birth.apgar10].map((a) => value(a)).join(" / ")}</p>`
    : ""
}
<h2>${both(["Vaccins", "التطعيمات"])}</h2>
${table(
  [
    ["Vaccin", "اللقاح"],
    ["Dose", "الجرعة"],
    ["Date", "التاريخ"],
    ["Lot", "رقم الدفعة"],
    ["Fait par", "أجراه"],
  ],
  valid(vaccination.doses).map((d) => [
    label(vaccines, d.vaccineCode),
    value(d.doseNo),
    day(d.givenOn),
    value(d.lotNumber),
    d.source === "here" ? value(d.recordedByName) : both(["Déclaré", "مصرّح به"]),
  ]),
)}
<h2>${both(["Réactions après un vaccin", "ردود الفعل بعد التطعيم"])}</h2>
${table(
  [
    ["Date", "التاريخ"],
    ["Vaccin", "اللقاح"],
    ["Réaction", "رد الفعل"],
    ["Gravité", "الشدة"],
  ],
  valid(vaccination.reactions).map((r) => [
    day(r.startedOn),
    label(vaccines, doseOf.get(r.doseId)?.vaccineCode ?? "—"),
    r.kinds.map((k) => pair(KINDS, k)).join("<br>"),
    pair(SEVERITY, r.severity),
  ]),
)}
<h2>${both(["Mesures", "القياسات"])}</h2>
${table(
  [
    ["Date", "التاريخ"],
    ["Âge", "العمر"],
    ["Poids", "الوزن"],
    ["Taille", "الطول"],
    ["Tour de tête", "محيط الرأس"],
    ["Observations", "ملاحظات"],
  ],
  valid(child.visits).map((v) => [
    day(v.visitedOn),
    age(v.visitedOn),
    kg(v.weightG),
    value(v.heightCm, " cm"),
    value(v.headCm, " cm"),
    value(v.observations),
  ]),
)}
<h2>${both(["Examens et développement", "الفحوص والنمو"])}</h2>
${table(
  [
    ["Date", "التاريخ"],
    ["Âge", "العمر"],
    ["Examen", "الفحص"],
    ["Résultat", "النتيجة"],
    ["Détail", "تفاصيل"],
  ],
  valid(child.results).map((r) => [
    day(r.doneOn),
    age(r.doneOn),
    label(labels, r.itemCode),
    pair(RESULTS, r.result),
    value(r.detail),
  ]),
)}
</body></html>`;
}
