import { z } from "zod";
import { freeText, pastDate, pastInstant } from "../../common/schemas.ts";
import { CreateProvisionalSchema } from "../identity/schemas.ts";

export const PLACES = ["ward", "emergency", "theatre", "arrival", "other"] as const;
export type DeathPlace = (typeof PLACES)[number];

const code = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9-]{1,20}$/, "lettres, chiffres et tirets");
const causeCodes = z.array(z.string().trim().min(1).max(20)).max(5);

export const DeclareSchema = z
  .object({
    patientId: z.string().uuid().optional(),
    /** Personne non identifiée amenée décédée : un dossier provisoire est créé en même temps. */
    unknown: CreateProvisionalSchema.optional(),
    /** Enfant mort-né, déjà inscrit dans l'accouchement de sa mère : la date est celle de la naissance. */
    newbornId: z.string().uuid().optional(),
    diedAt: pastInstant.optional(),
    /** Faux : heure inconnue, `diedAt` est l'heure du constat. */
    timeKnown: z.boolean().default(true),
    place: z.enum(PLACES),
    causeCodes: causeCodes.default([]),
    /** `null` : pas encore dit ; le corps ne peut pas être remis. */
    medicoLegal: z.boolean().nullable().default(null),
  })
  .strict()
  .refine(
    (d) => [d.patientId, d.unknown, d.newbornId].filter((v) => v !== undefined).length === 1,
    {
      message: "un patient connu, une personne non identifiée ou un enfant mort-né",
      path: ["patientId"],
    },
  )
  .refine((d) => (d.newbornId === undefined) === (d.diedAt !== undefined), {
    message: "date et heure du décès",
    path: ["diedAt"],
  });
export type DeclareInput = z.infer<typeof DeclareSchema>;

const reason = z.string().trim().min(5).max(300);
export const CorrectSchema = z
  .object({
    version: z.number().int().positive(),
    /** Ignorée pour un enfant mort-né : sa date est celle de la naissance. */
    diedAt: pastInstant,
    timeKnown: z.boolean(),
    place: z.enum(PLACES),
    causeCodes,
    medicoLegal: z.boolean().nullable(),
    reason,
  })
  .strict();
export type CorrectInput = z.infer<typeof CorrectSchema>;

export const VoidDeathSchema = z
  .object({
    reason,
    /** Lit du séjour rouvert, si celui d'avant est maintenant occupé. */
    bedCode: z.string().trim().min(1).max(30).optional(),
  })
  .strict();
export type VoidDeathInput = z.infer<typeof VoidDeathSchema>;

export const AuthorizationSchema = z
  .object({ reference: freeText(100), authority: freeText(200), authorizedOn: pastDate })
  .strict();
export type AuthorizationInput = z.infer<typeof AuthorizationSchema>;

export const CustodySchema = z
  .object({
    /** `null` : corps reçu sans place attribuée. */
    location: code.nullable().default(null),
    receivedAt: pastInstant.optional(),
    belongings: freeText(500).optional(),
  })
  .strict();
export type CustodyInput = z.infer<typeof CustodySchema>;

export const MoveSchema = z.object({ location: code.nullable(), reason }).strict();
export type MoveInput = z.infer<typeof MoveSchema>;

export const ReleaseSchema = z
  .object({
    releasedTo: freeText(200),
    /** Lien avec le défunt, ou service qui emporte le corps. */
    link: freeText(100).optional(),
    document: freeText(200),
    checks: z.array(code).max(50).default([]),
  })
  .strict();
export type ReleaseInput = z.infer<typeof ReleaseSchema>;

const calendar = z.iso.date();
export const ListSchema = z
  .object({
    /** Corps pas encore remis, quelle que soit la date. */
    open: z.enum(["true", "false"]).default("false"),
    from: calendar.optional(),
    to: calendar.optional(),
  })
  .refine((q) => q.open === "true" || (q.from !== undefined && q.to !== undefined), {
    message: "dates de début et de fin",
    path: ["from"],
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    message: "la fin précède le début",
    path: ["to"],
  });
export type ListInput = z.infer<typeof ListSchema>;
export const SummarySchema = z
  .object({ from: calendar, to: calendar })
  .refine((q) => q.from <= q.to, { message: "la fin précède le début", path: ["to"] });

export const CodeSchema = z.object({ code });
export const LabelSchema = z
  .object({ labelFr: freeText(120), labelAr: freeText(120), active: z.boolean().default(true) })
  .strict();
export type LabelInput = z.infer<typeof LabelSchema>;

export const CertificateSchema = z
  .object({
    textFr: freeText(5000).nullable(),
    textAr: freeText(5000).nullable(),
    validatedBy: freeText(120).nullable(),
    validatedOn: pastDate.nullable(),
  })
  .strict()
  .refine((c) => (c.validatedBy === null) === (c.validatedOn === null), {
    message: "nom et date de validation vont ensemble",
    path: ["validatedBy"],
  })
  .refine((c) => c.validatedBy === null || (c.textFr !== null && c.textAr !== null), {
    message: "un texte vide ne se valide pas",
    path: ["textFr"],
  });
export type CertificateInput = z.infer<typeof CertificateSchema>;
