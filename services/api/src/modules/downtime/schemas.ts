import { z } from "zod";
import { pastInstant } from "../../common/schemas.ts";
import { Treatment } from "../inpatient/routes.ts";
import { RecordSchema } from "../nursing/schemas.ts";
import { BLANK_FORMS } from "./forms.ts";

const uuid = z.string().uuid();
const reason = z.string().trim().min(3).max(500);

/** Numéro imprimé par le système (FS-, RP-) ou écrit à la main sur une fiche gardée d'avance (M-service-jour-rang). */
export const SheetNumber = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^((FS|RP)-\d{6,}|M-[A-Z0-9]{2,12}-\d{4}-\d{1,3})$/, "numéro de fiche attendu");

export const WardPrint = z.object({ ward: z.string().trim().min(1).max(60) });
export const BlankPrint = z.object({
  form: z.enum(BLANK_FORMS),
  count: z.number().int().min(1).max(50),
});
export const Period = z
  .object({ startedAt: pastInstant, endedAt: pastInstant })
  .refine((p) => Date.parse(p.endedAt) > Date.parse(p.startedAt), {
    message: "la fin précède le début",
    path: ["endedAt"],
  });
export const Outage = z.intersection(
  Period,
  z.object({ note: z.string().trim().min(3).max(500).optional() }),
);
export const Close = z.object({ note: reason.optional() });
export const Reason = z.object({ reason });
export const Link = z.object({
  reference: z.string().trim().toUpperCase().min(3).max(30),
  note: reason.optional(),
});

/** Ligne de papier : d'où vient la saisie et à quelle heure réelle. */
const paper = {
  outageId: uuid,
  sheet: SheetNumber,
  line: z.number().int().min(1).max(999),
};
const care = { ...paper, occurredAt: pastInstant, stayId: uuid };
export const Entry = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("record"),
    ...care,
    // Une correction se fait dans la feuille de soins, jamais depuis une fiche papier.
    record: RecordSchema.refine((r) => !r.corrects && !r.observedAt, "correction ou heure en trop"),
  }),
  z.object({
    kind: z.literal("administration"),
    ...care,
    orderId: uuid,
    scheduledFor: z.iso.datetime({ offset: true }).optional(),
    outcome: z.enum(["given", "refused", "withheld"]),
    doseGiven: z.number().positive().max(1000).multipleOf(0.01).optional(),
    reason: reason.optional(),
  }),
  z.object({ kind: z.literal("prescription"), ...care, treatment: Treatment }),
  z.object({ kind: z.literal("note"), ...care, text: z.string().trim().min(3).max(5000) }),
  z.object({ kind: z.literal("bed"), ...care, bedCode: z.string().trim().min(1).max(30) }),
  z.object({ kind: z.literal("admission"), ...paper, occurredAt: pastInstant }),
  z.object({ kind: z.literal("order"), ...paper, occurredAt: pastInstant }),
  z.object({
    kind: z.literal("payment"),
    ...paper,
    occurredAt: pastInstant,
    /** Somme écrite sur le reçu papier, comparée à celle encaissée dans le système. */
    amount: z.number().int().min(0).max(100_000_000),
  }),
  z.object({ kind: z.literal("void"), outageId: uuid, sheet: SheetNumber, reason }),
]);
export type EntryInput = z.infer<typeof Entry>;
export type Kind = EntryInput["kind"];
