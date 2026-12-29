import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { both, page, when } from "../../common/document.ts";
import { esc } from "../../common/html.ts";
import type { Db } from "../../db.ts";
import { countTrays, kitchenSheet, type KitchenSheet } from "./kitchen.ts";
import type { State, Tray } from "./orders.ts";
import type { Named } from "./situation.ts";

/** Feuille de cuisine et étiquettes de plateau, en français et en arabe. */

type Line = KitchenSheet["lines"][number];
const day = (d: string): string => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const ltr = (s: string): string => `<bdi dir="ltr">${esc(s)}</bdi>`;
/** Un texte libre identique dans les deux langues ne s'imprime qu'une fois. */
const named = (n: Named): string =>
  n.labelFr === n.labelAr ? `<bdi>${esc(n.labelFr)}</bdi>` : both(n.labelFr, n.labelAr);
const diet = (t: Pick<Tray, "diet" | "texture">): string =>
  `<strong>${t.diet ? named(t.diet) : both("Régime non précisé", "الحمية غير محددة")}</strong>${t.texture ? `<br>${named(t.texture)}` : ""}`;
const TO_CHECK = both(
  "Allergie à vérifier : appelez l'unité",
  "حساسية يجب التحقق منها: اتصلوا بالوحدة",
);
const allergies = (t: Pick<Tray, "allergies" | "allergyToCheck">): string =>
  [...t.allergies.map(named), ...(t.allergyToCheck ? [TO_CHECK] : [])]
    .map((x) => `<strong>⚠ ${x}</strong>`)
    .join("<br>");
const place = (l: Line): string =>
  `${ltr(l.bedCode ?? l.before?.bedCode ?? "—")}${l.room ? `<br>${both(`Chambre ${l.room}`, `غرفة ${l.room}`)}` : ""}`;
const NO_TRAY: Record<Exclude<State, "tray">, [string, string]> = {
  none: ["Pas de repas", "بلا وجبة"],
  fasting: ["À jeun", "على الريق: بلا طعام"],
  to_confirm: ["Ne pas envoyer : l'unité doit confirmer", "لا ترسلوا: يجب أن تؤكد الوحدة"],
  left: ["Patient parti : ne pas envoyer", "غادر المريض: لا ترسلوا"],
};
const table = (head: [string, string][], rows: string[]): string =>
  `<table><tr>${head.map(([fr, ar]) => `<th>${both(fr, ar)}</th>`).join("")}</tr>${rows.join("")}</table>`;

function sheetPage(s: KitchenSheet, at: string): string {
  const trays = s.lines.filter((l) => l.state === "tray");
  const others = s.lines.filter((l) => l.state !== "tray");
  const wards = [...new Set(trays.map((l) => l.ward ?? ""))];
  const missing = s.wards.filter((w) => !w.validatedAt || w.missingBeds.length > 0);
  return page(
    `Feuille de cuisine : ${s.service.labelFr}, ${day(s.day)}`,
    `ورقة المطبخ: ${s.service.labelAr}، ${day(s.day)}`,
    `<p>${both("Imprimée le", "طُبعت في")} ${ltr(when(at))}</p>
${s.changes > 0 ? `<p class="mark">${both(`${s.changes} changement(s) pas encore pris en compte`, `تغييرات لم تؤخذ بعد في الحسبان: ${s.changes}`)}</p>` : ""}
<h2>${both(`Plateaux : ${trays.length}`, `الصواني: ${trays.length}`)}</h2>
${table(
  [
    ["Régime et texture", "الحمية والقوام"],
    ["Nombre", "العدد"],
  ],
  s.counts.map((c) => `<tr><td>${diet(c)}</td><td class="n">${c.count}</td></tr>`),
)}
${s.menus.map((m) => `<p class="note">${both(m.textFr || m.textAr, m.textAr || m.textFr)}</p>`).join("")}
${missing.length > 0 ? `<p class="note">${both("Commande incomplète", "طلب غير مكتمل")} : ${missing.map((w) => `${esc(w.ward)} ${ltr(w.missingBeds.join(", "))}`).join(" ; ")}</p>` : ""}
${wards
  .map((w) => {
    const mine = trays.filter((l) => (l.ward ?? "") === w);
    return `<h2>${esc(w)} · ${mine.length}</h2>
<p>${countTrays(mine)
      .map((c) => `${esc(c.diet?.labelFr ?? "Non précisé")} : ${c.count}`)
      .join(" · ")}</p>
${table(
  [
    ["Lit", "السرير"],
    ["Régime", "الحمية"],
    ["Allergies alimentaires", "حساسية الطعام"],
    ["Consigne", "تعليمات"],
  ],
  mine.map(
    (l) =>
      `<tr><td>${place(l)}<br>${ltr(l.stayNumber)}${l.patientName ? `<br>${esc(l.patientName)}` : ""}</td><td>${diet(l)}</td><td>${allergies(l)}</td><td>${esc(l.note ?? "")}</td></tr>`,
  ),
)}`;
  })
  .join("")}
${
  others.length > 0
    ? `<h2>${both("Sans plateau", "بلا صينية")}</h2>${table(
        [
          ["Lit", "السرير"],
          ["Pourquoi", "السبب"],
        ],
        others.map(
          (l) =>
            `<tr><td>${place(l)}</td><td>${both(...NO_TRAY[l.state as Exclude<State, "tray">])}</td></tr>`,
        ),
      )}`
    : ""
}`,
  );
}

function labelsPage(s: KitchenSheet, lines: Line[]): string {
  const css = `@page{margin:8mm}body{font:12px/1.35 system-ui,sans-serif;margin:0;color:#111}
.labels{display:grid;grid-template-columns:1fr 1fr;gap:4mm}.label{border:1px solid #111;padding:3mm;break-inside:avoid;min-height:42mm}
.bed{font-size:22px;font-weight:700}.top{display:flex;justify-content:space-between;gap:8px}.ar{display:block;direction:rtl;text-align:right}
.allergy{border:2px solid #111;padding:2mm;margin-top:2mm}`;
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${esc(`Étiquettes : ${s.service.labelFr}, ${day(s.day)}`)}</title><style>${css}</style></head><body><div class="labels">
${lines
  .map(
    (
      l,
    ) => `<div class="label"><div class="top"><span class="bed">${ltr(l.bedCode ?? "—")}</span><span>${esc(l.ward ?? "")}<br>${ltr(l.stayNumber)}</span></div>
${l.patientName ? `<div>${esc(l.patientName)}</div>` : ""}<div>${both(s.service.labelFr, s.service.labelAr)} ${ltr(day(s.day))}</div>
<div>${diet(l)}</div>${l.note ? `<div>${esc(l.note)}</div>` : ""}${l.allergies.length > 0 || l.allergyToCheck ? `<div class="allergy">${allergies(l)}</div>` : ""}</div>`,
  )
  .join("\n")}
</div></body></html>`;
}

export type PrintKind = "sheet" | "labels" | "changes";
export async function printMeal(
  db: Db,
  ctx: RequestContext,
  input: { day: string; serviceCode: string; kind: PrintKind },
): Promise<string> {
  const s = await kitchenSheet(db, input.day, input.serviceCode);
  await writeAudit(db, ctx, {
    action: "meals.print",
    entityType: "meal",
    entityId: `${s.day}/${s.service.code}`,
    detail: { kind: input.kind, named: s.namesShown },
  });
  if (input.kind === "sheet") return sheetPage(s, new Date().toISOString());
  return labelsPage(
    s,
    s.lines.filter((l) => l.state === "tray" && (input.kind === "labels" || l.changes.length > 0)),
  );
}
