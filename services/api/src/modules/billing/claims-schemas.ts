import { z } from "zod";
import { calendarDate, freeText, pastDate } from "../../common/schemas.ts";
import { localDate } from "../../common/time.ts";

const payerCode = z.string().trim().min(1).max(40);

export const NewBatchSchema = z
  .object({ payerCode, from: calendarDate, to: pastDate })
  .refine((p) => p.from <= p.to, { message: "la fin précède le début", path: ["to"] });
export type NewBatchInput = z.infer<typeof NewBatchSchema>;

export const BatchListSchema = z.object({
  status: z.enum(["open", "draft", "sent", "settled", "cancelled"]).optional(),
  payerCode: payerCode.optional(),
});

export const SendBatchSchema = z.object({
  sentOn: pastDate.default(() => localDate(new Date())),
});

const reason = freeText(300).min(5);
export const ReasonSchema = z.object({ reason });

export const ClaimDecisionSchema = z
  .object({
    status: z.enum(["accepted", "partial", "rejected"]),
    acceptedAmount: z.number().int().positive().max(2_000_000_000).optional(),
    reason: reason.optional(),
  })
  .refine((d) => (d.status === "partial") === (d.acceptedAmount !== undefined), {
    message: "montant accepté : seulement pour une ligne acceptée en partie",
    path: ["acceptedAmount"],
  })
  .refine((d) => d.status === "accepted" || d.reason !== undefined, {
    message: "motif obligatoire",
    path: ["reason"],
  });
export type ClaimDecisionInput = z.infer<typeof ClaimDecisionSchema>;

export const PayerPaymentSchema = z.object({
  /** Négatif : somme rendue à l'organisme. */
  amount: z
    .number()
    .int()
    .min(-2_000_000_000)
    .max(2_000_000_000)
    .refine((n) => n !== 0, "montant nul"),
  reference: freeText(80),
  receivedOn: pastDate,
});
export type PayerPaymentInput = z.infer<typeof PayerPaymentSchema>;
