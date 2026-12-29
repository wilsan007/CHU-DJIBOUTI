import { esc } from "../../common/html.ts";
import { formatLocal } from "../../common/time.ts";
import { birthText } from "../identity/interface.ts";
import type { CertificateInput, DeathPlace } from "./schemas.ts";

const PLACE: Record<DeathPlace, { fr: string; ar: string }> = {
  ward: { fr: "Service d'hospitalisation", ar: "قسم الإقامة" },
  emergency: { fr: "Urgences", ar: "المستعجلات" },
  theatre: { fr: "Bloc opératoire", ar: "غرفة العمليات" },
  arrival: { fr: "Décédé à l'arrivée", ar: "متوفى عند الوصول" },
  other: { fr: "Autre lieu", ar: "مكان آخر" },
};
const SEX = { female: { fr: "Femme", ar: "أنثى" }, male: { fr: "Homme", ar: "ذكر" } } as const;

/**
 * Imprimé d'un décès. Le modèle officiel n'est pas connu (Q42) : tant que le CHU n'a pas validé son texte, la page est un
 * document interne et le dit en toutes lettres. La cause n'y figure jamais.
 */
export function renderCertificate(d: {
  number: string;
  kind: "death" | "stillbirth";
  person: {
    name: string;
    identifier: string;
    unidentified: boolean;
    sex: "female" | "male" | null;
    birthDate: string | null;
    ageEstimated: boolean;
    birthRank: number | null;
  };
  diedAt: Date;
  timeKnown: boolean;
  place: DeathPlace;
  certifiedBy: string | null;
  certifiedAt: Date;
  template: CertificateInput;
}): string {
  const valid = d.template.validatedBy !== null;
  const at = formatLocal(d.diedAt);
  const signed = formatLocal(d.certifiedAt);
  const still = d.kind === "stillbirth";
  const line = (fr: string, ar: string, value: string) =>
    `<tr><th scope="row">${fr} · <span dir="rtl" lang="ar">${ar}</span></th><td dir="auto">${value}</td></tr>`;
  const text = (body: string | null, dir: string) =>
    body ? `<p ${dir}>${esc(body).replace(/\n/g, "<br>")}</p>` : "";
  const rank = d.person.birthRank === null ? "" : ` (n° ${d.person.birthRank})`;
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Décès ${esc(d.number)}</title>
<style>body{font:14px/1.5 sans-serif;margin:2rem}table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:.4rem;text-align:start}th{width:45%;font-weight:600}.warn{border:2px solid #000;padding:.6rem;font-weight:600}.sign{margin-top:3rem}</style></head><body>
<h1>CHU Djibouti — ${valid ? "Certificat de décès" : "Constat de décès"} ${esc(d.number)}</h1>
<h2 dir="rtl" lang="ar">مستشفى جيبوتي الجامعي — ${valid ? "شهادة وفاة" : "معاينة وفاة"}</h2>
${
  valid
    ? ""
    : `<p class="warn">Document interne, à valider par le CHU : il ne remplace pas le certificat de décès officiel.<br><span dir="rtl" lang="ar">وثيقة داخلية في انتظار مصادقة المستشفى : لا تعوض شهادة الوفاة الرسمية.</span></p>`
}
<table>
${
  still
    ? line("Enfant mort-né de", "مولود ميت، الأم", `${esc(d.person.name)}${rank}`)
    : line(
        "Nom",
        "الاسم",
        `${esc(d.person.name)}${d.person.unidentified ? " — personne non identifiée · مجهول الهوية" : ""}`,
      )
}
${line(still ? "Dossier de la mère" : "Numéro de dossier", still ? "ملف الأم" : "رقم الملف", esc(d.person.identifier))}
${line("Sexe", "الجنس", d.person.sex ? `${SEX[d.person.sex].fr} · ${SEX[d.person.sex].ar}` : "—")}
${still ? "" : line("Date de naissance", "تاريخ الميلاد", esc(birthText(d.person)) || "—")}
${line(
  still
    ? "Date de l'accouchement"
    : d.timeKnown
      ? "Décédé(e) le"
      : "Constaté le (heure du décès inconnue)",
  still ? "تاريخ الولادة" : d.timeKnown ? "تاريخ الوفاة" : "تاريخ المعاينة (ساعة الوفاة مجهولة)",
  `${at.date} — ${at.time}`,
)}
${line("Lieu", "المكان", `${PLACE[d.place].fr} · ${PLACE[d.place].ar}`)}
</table>
${valid ? text(d.template.textFr, 'lang="fr"') + text(d.template.textAr, 'dir="rtl" lang="ar"') : ""}
<p>Constaté par · الطبيب : ${esc(d.certifiedBy ?? "—")} — ${signed.date} ${signed.time}</p>
<p class="sign">Signature et cachet · التوقيع والختم :</p>
</body></html>`;
}
