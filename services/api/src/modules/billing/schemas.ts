import { z } from "zod";

export const AdmitSchema = z.object({
  patientId: z.string().uuid(),
  departmentCode: z.string().trim().min(1).max(20),
  payerCode: z.string().trim().min(1).max(40),
  actCode: z.string().trim().min(1).max(40),
});
export type AdmitInput = z.infer<typeof AdmitSchema>;

export const QuoteSchema = z.object({
  payerCode: z.string().trim().min(1).max(40),
  items: z
    .array(
      z.object({
        actCode: z.string().trim().min(1).max(40),
        quantity: z.number().int().min(1).max(50),
      }),
    )
    .min(1)
    .max(30),
});

export const QuotePrintSchema = QuoteSchema.extend({ patientId: z.string().uuid().optional() });

export const PaySchema = z.object({
  method: z.enum(["cash", "mobile", "card", "exempt"]),
  /** Espèces remises par le patient : sert à calculer la monnaie à rendre. */
  receivedAmount: z.number().int().nonnegative().optional(),
});
export type PayInput = z.infer<typeof PaySchema>;

export const CreditSchema = z.object({ reason: z.string().trim().min(3).max(300) });

export const CloseSessionSchema = z.object({ countedCash: z.number().int().nonnegative() });

export const InvoiceListSchema = z.object({
  status: z.enum(["pending", "paid", "credited"]).optional(),
  patientId: z.string().uuid().optional(),
  orderNumber: z.string().trim().max(30).optional(),
  q: z.string().trim().min(2).max(60).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  /** Les plus récentes d'abord (écran de caisse : factures payées du jour pour un avoir). */
  newest: z.enum(["true", "false"]).default("false"),
});

const period = { from: z.iso.date(), to: z.iso.date() };
const ordered = (p: { from: string; to: string }): boolean => p.from <= p.to;
const wrongOrder = { message: "la fin précède le début", path: ["to"] };
export const RevenueSchema = z
  .object({
    ...period,
    groupBy: z.enum(["day", "department", "cashier", "method"]).default("day"),
    format: z.enum(["json", "csv"]).default("json"),
  })
  .refine(ordered, wrongOrder);
export const PeriodSchema = z.object(period).refine(ordered, wrongOrder);
