import { both, page, row, when } from "../../common/document.ts";
import { esc } from "../../common/html.ts";
import type { inventorySheet } from "./inventory.ts";
import type { getPurchaseOrder } from "./purchasing.ts";
import type { lotTrace } from "./traceability.ts";

/** Documents imprimés du stock, en français et en arabe. */

const day = (d: string): string => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const name = (x: { labelFr: string; labelAr: string | null }): string =>
  x.labelAr ? both(x.labelFr, x.labelAr) : esc(x.labelFr);
const head = (cells: [string, string, boolean?][]): string =>
  `<tr>${cells.map(([fr, ar, num]) => `<th${num ? ' class="n"' : ""}>${both(fr, ar)}</th>`).join("")}</tr>`;
const ltr = (s: string): string => `<bdi dir="ltr">${esc(s)}</bdi>`;

export const orderPage = (o: Awaited<ReturnType<typeof getPurchaseOrder>>): string =>
  page(
    `Bon de commande ${o.number}`,
    `طلبية شراء ${o.number}`,
    `${o.cancelled ? `<div class="mark">${both("ANNULÉE", "ملغاة")}</div>` : ""}
<table>${row("Fournisseur", "المورّد", esc(o.supplier))}${row("Date", "التاريخ", ltr(when(o.createdAt)))}${row("Demandé par", "بطلب من", esc(o.createdByName ?? o.createdBy))}</table>
<table>${head([
      ["Code", "الرمز"],
      ["Article", "المادة"],
      ["Quantité", "الكمية", true],
      ["Unité", "الوحدة"],
    ])}${o.lines
      .map(
        (l) =>
          `<tr><td>${ltr(l.itemCode)}</td><td>${name(l)}</td><td class="n">${l.ordered}</td><td>${esc(l.unit)}</td></tr>`,
      )
      .join("")}</table>
${o.note ? `<p class="note">${esc(o.note)}</p>` : ""}
<div class="sign"><div>${both("Le demandeur", "صاحب الطلب")}</div><div>${both("La direction", "الإدارة")}</div></div>`,
  );

/** La quantité théorique n'y figure pas : elle influencerait la personne qui compte. */
export const sheetPage = (s: Awaited<ReturnType<typeof inventorySheet>>, at: string): string =>
  page(
    `Feuille de comptage : ${s.depotName}`,
    `ورقة الجرد: ${s.depotName}`,
    `<p>${ltr(when(at))}</p><table>${head([
      ["Article", "المادة"],
      ["Lot", "الدفعة"],
      ["Péremption", "انتهاء الصلاحية"],
      ["Unité", "الوحدة"],
      ["Compté", "المعدود", true],
    ])}${s.lots
      .map(
        (l) =>
          `<tr><td>${name(l)}</td><td>${ltr(l.lotNumber)}</td><td>${ltr(day(l.expiresOn))}</td><td>${esc(l.unit)}</td><td class="n">………………</td></tr>`,
      )
      .join("")}</table>
<div class="sign"><div>${both("Compté par", "قام بالعد")}</div><div>${both("Vérifié par", "راجعه")}</div></div>`,
  );

export const tracePage = (x: Awaited<ReturnType<typeof lotTrace>>, at: string): string =>
  page(
    `Traçabilité du lot ${x.lot.lotNumber}`,
    `تتبّع الدفعة ${x.lot.lotNumber}`,
    `<table>${row("Article", "المادة", name(x.lot))}${row("Péremption", "انتهاء الصلاحية", ltr(day(x.lot.expiresOn)))}${row("Édité le", "طُبع في", ltr(when(at)))}${row("Patients servis", "المرضى المعنيون", String(x.patientCount), true)}${row("Unités sorties sans patient indiqué", "وحدات صُرفت دون ذكر مريض", String(x.withoutPatient))}${x.remaining
      .map((d) =>
        row(
          `Reste : ${d.depotName}`,
          `المتبقي: ${d.depotName}`,
          `${d.quantity} ${esc(x.lot.unit)}`,
        ),
      )
      .join("")}</table>
${
  x.namesShown
    ? `<table>${head([
        ["Date", "التاريخ"],
        ["Patient", "المريض"],
        ["Quantité", "الكمية", true],
      ])}${x.uses
        .map(
          (u) =>
            `<tr><td>${ltr(when(u.at))}</td><td>${u.patient ? `${esc(u.patient.name)} (${ltr(u.patient.identifier)})` : "—"}</td><td class="n">${u.quantity}</td></tr>`,
        )
        .join("")}</table>`
    : `<p class="note">${both("Les noms des patients sont réservés à la pharmacie.", "أسماء المرضى محفوظة للصيدلية.")}</p>`
}`,
  );
