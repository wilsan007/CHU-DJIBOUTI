import { z } from "zod";

export const RecordSchema = z
  .object({
    note: z.string().trim().min(1).max(4000).optional(),
    vitals: z
      .array(z.object({ kind: z.string().trim().min(1).max(40), value: z.number().finite() }))
      .max(20)
      .default([]),
    observedAt: z.iso.datetime({ offset: true }).optional(),
    /** Valeurs inhabituelles relues et confirmées par la personne qui saisit. */
    confirm: z.boolean().default(false),
    corrects: z.string().uuid().optional(),
    correctionReason: z.string().trim().min(5).max(300).optional(),
  })
  .refine((r) => r.note !== undefined || r.vitals.length > 0, "note ou constantes obligatoires")
  .refine((r) => (r.corrects === undefined) === (r.correctionReason === undefined), {
    message: "motif obligatoire pour une correction",
    path: ["correctionReason"],
  });
export type RecordInput = z.infer<typeof RecordSchema>;
