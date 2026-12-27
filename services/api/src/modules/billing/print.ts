import { amount, both, money, page, row, when } from "../../common/document.ts";
import { esc } from "../../common/html.ts";
import type { ClaimBatchDetail } from "./claims.ts";
import type { DebtStatement } from "./debts.ts";
import type { InvoiceLine } from "./service.ts";

/** Reçu, devis, fiche de caisse et bordereau imprimables. */

export const METHODS: Record<string, { fr: string; ar: string }> = {
  cash: { fr: "Espèces", ar: "نقدًا" },
  mobile: { fr: "Mobile", ar: "عبر الهاتف" },
  card: { fr: "Carte", ar: "بطاقة" },
  exempt: { fr: "Exonéré", ar: "معفى" },
};

const linesTable = (lines: readonly InvoiceLine[]): string =>
  `<table><thead><tr><th>${both("Prestation", "الخدمة")}</th><th class="n">${both("Prix", "السعر")}</th><th class="n">${both("Quantité", "الكمية")}</th><th class="n">${both("Total", "المجموع")}</th></tr></thead><tbody>${lines
    .map(
      (l) =>
        `<tr><td>${both(l.labelFr, l.labelAr)}</td><td class="n">${amount(l.unitPrice)}</td><td class="n">${l.quantity}</td><td class="n">${amount(l.lineTotal)}</td></tr>`,
    )
    .join("")}</tbody></table>`;

export interface ReceiptDocument {
  receiptNumber: string;
  paidAt: string;
  method: string;
  amount: number;
  cashier: { id: string; name: string | null };
  invoiceNumber: string;
  orderNumber: string | null;
  patient: { name: string; identifier: string } | null;
  lines: InvoiceLine[];
  total: number;
  patientAmount: number;
  payerAmount: number;
  discount: { amount: number } | null;
  /** Avoir qui a annulé la facture après son paiement. */
  creditNoteNumber: string | null;
}

export function renderReceipt(
  r: ReceiptDocument,
  print: { copy: number; by: string; at: string },
): string {
  const marks = [
    print.copy > 0
      ? `<p class="mark" data-duplicate>${both(`DUPLICATA n° ${print.copy}`, `نسخة طبق الأصل رقم ${print.copy}`)}</p><p>${both(`Réimprimé le ${when(print.at)} par ${print.by}`, `أعيدت الطباعة في ${when(print.at)} من طرف ${print.by}`)}</p>`
      : "",
    r.creditNoteNumber
      ? `<p class="mark" data-credited>${both(`ANNULÉ par l'avoir ${r.creditNoteNumber}`, `ملغى بموجب الإشعار الدائن ${r.creditNoteNumber}`)}</p>`
      : "",
  ].join("");
  const method = METHODS[r.method] ?? { fr: r.method, ar: r.method };
  return page(
    `Reçu ${r.receiptNumber}`,
    `إيصال ${r.receiptNumber}`,
    `${marks}<table><tbody>
${row("Date du paiement", "تاريخ الدفع", when(r.paidAt))}
${row("Patient", "المريض", r.patient ? `${esc(r.patient.name)} (${esc(r.patient.identifier)})` : "—")}
${row("Facture", "الفاتورة", esc(r.invoiceNumber))}
${r.orderNumber ? row("Demande", "الطلب", esc(r.orderNumber)) : ""}
${row("Caisse", "الصندوق", esc(r.cashier.name ?? r.cashier.id))}
</tbody></table>
${linesTable(r.lines)}
<table><tbody>
${row("Total", "المجموع", amount(r.total))}
${r.payerAmount > 0 ? row("Part de l'organisme", "حصة الجهة الضامنة", amount(r.payerAmount)) : ""}
${row("Part du patient", "حصة المريض", amount(r.patientAmount))}
${r.discount ? row("Remise", "التخفيض", amount(-r.discount.amount)) : ""}
${row("Payé", "المدفوع", amount(r.amount), true)}
${row("Mode de paiement", "طريقة الدفع", both(method.fr, method.ar))}
</tbody></table>`,
  );
}

export function renderQuote(q: {
  at: string;
  payer: { nameFr: string; nameAr: string };
  patient: { name: string; identifier: string } | null;
  by: string;
  lines: InvoiceLine[];
  total: number;
  patientAmount: number;
  payerAmount: number;
}): string {
  return page(
    "Devis",
    "عرض أسعار",
    `<p class="note" data-not-invoice><strong>${both("Ce devis n'est pas une facture.", "عرض الأسعار هذا ليس فاتورة.")}</strong>${both("Montants calculés avec les tarifs du jour de l'impression ; ils peuvent changer.", "حُسبت المبالغ وفق تعريفة يوم الطباعة، وقد تتغير.")}</p>
<table><tbody>
${row("Date", "التاريخ", when(q.at))}
${q.patient ? row("Patient", "المريض", `${esc(q.patient.name)} (${esc(q.patient.identifier)})`) : ""}
${row("Prise en charge", "جهة الدفع", both(q.payer.nameFr, q.payer.nameAr))}
${row("Établi par", "أعدّه", esc(q.by))}
</tbody></table>
${linesTable(q.lines)}
<table><tbody>
${row("Total", "المجموع", amount(q.total))}
${row("Part de l'organisme", "حصة الجهة الضامنة", amount(q.payerAmount))}
${row("À payer par le patient", "المستحق على المريض", amount(q.patientAmount), true)}
</tbody></table>`,
  );
}

export interface SessionDocument {
  cashierId: string;
  cashierName: string | null;
  openedAt: string;
  closedAt: string;
  expectedCash: number;
  countedCash: number;
  difference: number;
  methods: { method: string; receipts: number; amount: number }[];
  credits: { count: number; amount: number; cashAmount: number };
}

export function renderSession(s: SessionDocument): string {
  const total = s.methods.reduce((n, m) => n + m.amount, 0);
  const receipts = s.methods.reduce((n, m) => n + m.receipts, 0);
  return page(
    "Fiche de clôture de caisse",
    "بطاقة إغلاق الصندوق",
    `<table><tbody>
${row("Caisse tenue par", "أمين الصندوق", esc(s.cashierName ?? s.cashierId))}
${row("Ouverture", "الفتح", when(s.openedAt))}
${row("Clôture", "الإغلاق", when(s.closedAt))}
</tbody></table>
<table><thead><tr><th>${both("Mode de paiement", "طريقة الدفع")}</th><th class="n">${both("Reçus", "الإيصالات")}</th><th class="n">${both("Montant", "المبلغ")}</th></tr></thead><tbody>
${s.methods
  .map((m) => {
    const name = METHODS[m.method] ?? { fr: m.method, ar: m.method };
    return `<tr><td>${both(name.fr, name.ar)}</td><td class="n">${m.receipts}</td><td class="n">${amount(m.amount)}</td></tr>`;
  })
  .join("")}
<tr class="sum"><td>${both("Total", "المجموع")}</td><td class="n">${receipts}</td><td class="n">${amount(total)}</td></tr>
</tbody></table>
<table><tbody>
${row("Espèces attendues", "النقد المنتظر", amount(s.expectedCash))}
${row("Espèces comptées", "النقد المعدود", amount(s.countedCash))}
${row("Écart", "الفارق", amount(s.difference), true)}
</tbody></table>
${
  s.credits.count > 0
    ? `<p class="note" data-credits>${both(
        `Avoirs émis pendant cette caisse sur des factures payées : ${s.credits.count}, pour ${money(s.credits.amount)}, dont ${money(s.credits.cashAmount)} payés en espèces. Les espèces attendues ne les déduisent pas.`,
        `إشعارات دائنة صدرت أثناء هذا الصندوق على فواتير مدفوعة: ${s.credits.count} بقيمة ${money(s.credits.amount)}، منها ${money(s.credits.cashAmount)} دُفعت نقدًا. النقد المنتظر لا يخصمها.`,
      )}</p>`
    : ""
}
<div class="sign"><div>${both("Signature de la caisse", "توقيع أمين الصندوق")}</div><div>${both("Signature du responsable", "توقيع المسؤول")}</div></div>`,
  );
}

const day = (iso: string): string => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** Bordereau remis à un organisme. Il ne dit rien des actes : le format attendu par chaque organisme reste à fixer (D-05). */
export function renderClaimBatch(b: ClaimBatchDetail): string {
  const named = b.claims.some((c) => c.patient);
  const n = (value: string): string => `<td class="n">${value}</td>`;
  return page(
    `Bordereau ${b.number}`,
    `كشف المطالبة ${b.number}`,
    `${b.status === "draft" ? `<p class="mark" data-draft>${both("BROUILLON : non envoyé", "مسودة: لم تُرسل")}</p>` : ""}<table><tbody>
${row("Organisme", "الجهة الضامنة", both(b.payerFr, b.payerAr))}
${row("Factures payées par les patients du", "الفواتير التي دفعها المرضى من", `${day(b.from)} – ${day(b.to)}`)}
${b.sentOn ? row("Date d'envoi", "تاريخ الإرسال", day(b.sentOn)) : ""}
${row("Nombre de factures", "عدد الفواتير", String(b.lines))}
${row("Montant réclamé", "المبلغ المطالب به", amount(b.total), true)}
</tbody></table>
<table><thead><tr><th>${both("Facture", "الفاتورة")}</th><th>${both("Payée le", "دُفعت في")}</th>${named ? `<th>${both("Patient", "المريض")}</th>` : ""}<th class="n">${both("Total", "المجموع")}</th><th class="n">${both("Part du patient", "حصة المريض")}</th><th class="n">${both("Montant réclamé", "المبلغ المطالب به")}</th></tr></thead><tbody>
${b.claims
  .map(
    (c) =>
      `<tr><td>${esc(c.invoiceNumber)}${c.creditNote ? both(`Annulée par l'avoir ${c.creditNote}`, `ملغاة بموجب الإشعار الدائن ${c.creditNote}`) : ""}</td><td>${day(c.paidOn)}</td>${named ? `<td>${c.patient ? `${esc(c.patient.name)} (${esc(c.patient.identifier)})` : "—"}</td>` : ""}${n(amount(c.total))}${n(amount(c.patientAmount))}${n(amount(c.amount))}</tr>`,
  )
  .join("\n")}
<tr class="sum"><td colspan="${named ? 5 : 4}">${both("Total réclamé", "إجمالي المطالبة")}</td>${n(amount(b.total))}</tr>
</tbody></table>
<div class="sign"><div>${both("Pour le CHU", "عن المستشفى")}</div><div>${both("Reçu par l'organisme", "استلمته الجهة الضامنة")}</div></div>`,
  );
}

/** Relevé remis au patient : ce qu'il doit, sans le motif écrit par la direction. */
export function renderDebtStatement(s: DebtStatement): string {
  const kinds = {
    exit: both("Sortie d'hospitalisation", "الخروج من المستشفى"),
    emergency: both("Prestation faite en urgence", "خدمة أُنجزت على وجه الاستعجال"),
  };
  return page(
    `Relevé des sommes dues, ${s.patient.identifier}`,
    `كشف المبالغ المستحقة ${s.patient.identifier}`,
    `<table><tbody>
${row("Patient", "المريض", `${esc(s.patient.name)} (${esc(s.patient.identifier)})`)}
${row("Établi le", "حُرر في", day(s.date))}
</tbody></table>
<table><thead><tr><th>${both("Facture", "الفاتورة")}</th><th>${both("Depuis le", "منذ")}</th><th>${both("Objet", "الموضوع")}</th><th class="n">${both("Montant dû", "المبلغ المستحق")}</th></tr></thead><tbody>
${s.debts
  .map(
    (d) =>
      `<tr><td>${esc(d.number)}</td><td>${day(d.debt.since)}</td><td>${kinds[d.debt.kind]}</td><td class="n">${amount(d.amountDue)}</td></tr>`,
  )
  .join("\n")}
<tr class="sum"><td colspan="3">${both("Total dû", "إجمالي المستحق")}</td><td class="n">${amount(s.total)}</td></tr>
</tbody></table>
<p>${both("Présentez ce relevé à la caisse pour régler. Il n'est pas un reçu.", "قدّم هذا الكشف إلى الصندوق للدفع. هذا الكشف ليس إيصالًا.")}</p>`,
  );
}
