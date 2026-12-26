import { both, page, row } from "../../common/document.ts";
import { esc } from "../../common/html.ts";

/** Bon de prestations remis au patient après paiement : où aller, avec quel numéro de ticket. */
export function renderVoucher(v: {
  orderNumber: string;
  patient: { name: string; identifier: string } | null;
  receiptNumber: string | null;
  instruction: { fr: string; ar: string };
  services: {
    name: { fr: string; ar: string };
    items: { labelFr: string; labelAr: string; quantity: number }[];
    ticketCode: string | null;
  }[];
}): string {
  return page(
    `Bon de prestations ${v.orderNumber}`,
    `وصل الخدمات ${v.orderNumber}`,
    `<table><tbody>
${row("Patient", "المريض", v.patient ? `${esc(v.patient.name)} (${esc(v.patient.identifier)})` : "—")}
${v.receiptNumber ? row("Reçu", "الإيصال", esc(v.receiptNumber)) : ""}
</tbody></table>
<p class="note">${both(v.instruction.fr, v.instruction.ar)}</p>
<table><thead><tr><th>${both("Service", "القسم")}</th><th>${both("Prestations", "الخدمات")}</th><th class="n">${both("Ticket", "التذكرة")}</th></tr></thead><tbody>${v.services
      .map(
        (s) =>
          `<tr><td>${both(s.name.fr, s.name.ar)}</td><td>${s.items
            .map((i) => both(`${i.labelFr} × ${i.quantity}`, `${i.labelAr} (${i.quantity})`))
            .join(
              "<br>",
            )}</td><td class="n"><strong>${esc(s.ticketCode ?? "—")}</strong></td></tr>`,
      )
      .join("")}</tbody></table>`,
  );
}
