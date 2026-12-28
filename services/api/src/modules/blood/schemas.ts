import { z } from "zod";
import { calendarDate, freeText, pastDate, pastInstant, whole } from "../../common/schemas.ts";
import { GROUPS } from "./groups.ts";

const code = z.string().trim().min(1).max(20);
const reason = z.string().trim().min(5).max(300);
/** Numéro lu sur l'étiquette, à la douchette ou au clavier : majuscules, sans espace. */
export const LabelNumber = z
  .string()
  .max(60)
  .transform((s) => s.toUpperCase().replace(/\s+/g, ""))
  .pipe(z.string().regex(/^[A-Z0-9=&%./-]{3,40}$/, "numéro illisible"));
const group = z.enum(GROUPS);
const sampleRef = z
  .string()
  .max(60)
  .transform((s) => s.toUpperCase().replace(/\s+/g, ""))
  .pipe(z.string().min(1).max(40));
const validation = { validatedBy: freeText(120), validatedOn: pastDate };

/* Réglages. Les bornes arrêtent une faute de frappe ; ce ne sont pas des recommandations. */
export const SettingsSchema = z
  .object({
    crossmatchValidHours: whole(1, 1000).nullable(),
    startWithinMinutes: whole(1, 10_000).nullable(),
    returnWithinMinutes: whole(1, 10_000).nullable(),
    emergencyUnknownGroup: z.boolean().nullable(),
    ...validation,
  })
  .strict();
export type SettingsInput = z.infer<typeof SettingsSchema>;
export const ServiceSchema = z.discriminatedUnion("enabled", [
  z.object({ enabled: z.literal(true), ...validation }).strict(),
  z.object({ enabled: z.literal(false), reason }).strict(),
]);
export type ServiceInput = z.infer<typeof ServiceSchema>;
export const CodeSchema = z.string().regex(/^[A-Z0-9-]{2,20}$/);
export const ProductSchema = z
  .object({
    labelFr: freeText(120),
    labelAr: freeText(120),
    component: z.enum(["red_cells", "plasma", "platelets"]),
    active: z.boolean().default(true),
    shelfLifeDays: whole(1, 4000).nullable(),
    storage: freeText(300).nullable().default(null),
    validatedBy: freeText(120).nullable().default(null),
    validatedOn: pastDate.nullable().default(null),
  })
  .strict()
  .refine((p) => p.shelfLifeDays === null || (p.validatedBy !== null && p.validatedOn !== null), {
    message: "une durée de conservation porte le nom de la personne qui la valide",
    path: ["validatedBy"],
  });
export type ProductInput = z.infer<typeof ProductSchema>;
export const ScreeningSchema = z
  .object({
    labelFr: freeText(120),
    labelAr: freeText(120),
    active: z.boolean().default(true),
    ...validation,
  })
  .strict();
export type ScreeningInput = z.infer<typeof ScreeningSchema>;
export const CompatibilitySchema = z
  .object({
    ...validation,
    /** Pour chaque groupe de poche, les groupes de patients permis. Tout le reste est interdit. */
    allowed: z.record(group, z.array(group)),
  })
  .strict();
export type CompatibilityInput = z.infer<typeof CompatibilitySchema>;
export const CompatibilityComponent = z.enum(["plasma", "platelets"]);

/* Poches */
export const UnitSchema = z
  .object({
    number: LabelNumber,
    donationNumber: LabelNumber,
    source: freeText(120),
    productCode: code,
    bloodGroup: group,
    collectedOn: pastDate,
    expiresOn: calendarDate,
    volumeMl: whole(1, 2000).nullish(),
  })
  .strict()
  .refine((u) => u.expiresOn >= u.collectedOn, {
    message: "péremption avant le prélèvement",
    path: ["expiresOn"],
  });
export type UnitInput = z.infer<typeof UnitSchema>;
export const UnitListSchema = z.object({
  state: z.enum(["quarantine", "stock", "out", "closed"]).default("stock"),
});
export const DonationTestSchema = z
  .object({
    donationNumber: LabelNumber,
    testCode: CodeSchema,
    result: z.enum(["compliant", "non_compliant"]),
  })
  .strict();
export const ReasonSchema = z.object({ reason }).strict();
export const TraceSchema = z.object({ q: LabelNumber });

/* Patient et demandes */
export const GroupSchema = z.object({ bloodGroup: group, sampleRef }).strict();
export type GroupInput = z.infer<typeof GroupSchema>;
const vitalReason = z.string().trim().min(10).max(1000);
export const RequestSchema = z
  .object({
    productCode: code,
    quantity: whole(1, 20),
    urgency: z.enum(["planned", "urgent", "vital"]),
    vitalReason: vitalReason.nullish(),
    indication: freeText(1000),
    neededOn: calendarDate.nullish(),
    departmentCode: code,
    stayId: z.string().uuid().nullish(),
  })
  .strict()
  .refine((r) => (r.urgency === "vital") === Boolean(r.vitalReason), {
    message: "la raison de l'urgence vitale est obligatoire, et réservée à ce cas",
    path: ["vitalReason"],
  });
export type RequestInput = z.infer<typeof RequestSchema>;
export const VitalSchema = z.object({ vitalReason }).strict();
export const RequestListSchema = z.object({ state: z.enum(["open", "all"]).default("open") });
export const ReserveSchema = z.object({ unitId: z.string().uuid() }).strict();
export const CrossmatchSchema = z
  .object({
    unitId: z.string().uuid(),
    result: z.enum(["compatible", "incompatible"]),
    sampleRef,
    performedAt: pastInstant,
  })
  .strict();
export type CrossmatchInput = z.infer<typeof CrossmatchSchema>;
export const IssueSchema = z.object({ issuedTo: freeText(120) }).strict();

/* Au lit */
export const ScanSchema = z
  .object({ card: z.string().trim().min(1).max(80), unitNumber: LabelNumber })
  .strict();
export type ScanInput = z.infer<typeof ScanSchema>;
export const NoteSchema = z.object({ note: freeText(1000) }).strict();
export const EndSchema = z
  .object({ outcome: z.enum(["complete", "stopped"]), observations: freeText(2000).nullish() })
  .strict();
export type EndInput = z.infer<typeof EndSchema>;
export const SIGNS = [
  "fever",
  "chills",
  "rash",
  "breathing",
  "pressure",
  "pain",
  "vomiting",
  "dark_urine",
  "bleeding",
  "other",
] as const;
export const ReactionSchema = z
  .object({
    noticedAt: pastInstant,
    signs: z
      .array(z.enum(SIGNS))
      .min(1)
      .transform((s) => [...new Set(s)]),
    severity: z.enum(["minor", "serious", "critical"]),
    description: freeText(2000).nullish(),
    immediateAction: freeText(2000).nullish(),
    /** La transfusion est arrêtée en même temps. */
    stopped: z.boolean(),
  })
  .strict()
  .refine((r) => !r.signs.includes("other") || Boolean(r.description), {
    message: "décrire l'autre signe",
    path: ["description"],
  });
export type ReactionInput = z.infer<typeof ReactionSchema>;

/* Rappels */
export const RecallSchema = z.object({ donationNumber: LabelNumber, reason }).strict();
export const RecallCloseSchema = z
  .object({ outcome: z.enum(["cleared", "destroyed"]), note: reason })
  .strict();
