import { z } from "zod";
import { freeText, pastDate, pastInstant } from "../../common/schemas.ts";
import { CreateProvisionalSchema } from "../identity/schemas.ts";

const code = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9-]{1,20}$/, "lettres, chiffres et tirets");
export const ARRIVAL_MODES = ["walk", "ambulance", "police", "transfer", "other"] as const;
const arrivalMode = z.enum(ARRIVAL_MODES);

export const ArrivalSchema = z
  .object({
    patientId: z.string().uuid().optional(),
    /** Personne non identifiée : un dossier provisoire est créé en même temps. */
    unknown: CreateProvisionalSchema.optional(),
    payerCode: z.string().trim().min(1).max(40),
    actCode: z.string().trim().min(1).max(40),
    arrivalMode: arrivalMode.optional(),
    /** Ambulance qui amène cette personne : la mission est reliée au passage dans la même transaction. */
    missionId: z.string().uuid().optional(),
  })
  .strict()
  .refine((a) => (a.patientId === undefined) !== (a.unknown === undefined), {
    message: "un patient connu ou une personne non identifiée",
    path: ["patientId"],
  });
export type ArrivalInput = z.infer<typeof ArrivalSchema>;

export const TriageSchema = z
  .object({
    levelCode: z.string().trim().min(1).max(20).optional(),
    complaint: freeText(500),
    arrivalMode: arrivalMode.optional(),
  })
  .strict();
export type TriageInput = z.infer<typeof TriageSchema>;

export const MissionLinkSchema = z.object({ missionId: z.string().uuid() }).strict();
export const AmbulanceRequestSchema = z
  .object({ urgent: z.boolean(), note: freeText(500) })
  .strict();
export type AmbulanceRequest = z.infer<typeof AmbulanceRequestSchema>;

export const BoxMoveSchema = z.object({ boxCode: z.string().min(1).max(20).nullable() }).strict();

export const ObservationSchema = z
  .object({
    note: freeText().optional(),
    vitals: z
      .array(z.object({ kind: z.string().trim().min(1).max(40), value: z.number().finite() }))
      .max(20)
      .default([]),
    observedAt: pastInstant.optional(),
    confirm: z.boolean().default(false),
  })
  .strict()
  .refine((o) => o.note !== undefined || o.vitals.length > 0, {
    message: "note ou constantes obligatoires",
    path: ["note"],
  });
export type ObservationInput = z.infer<typeof ObservationSchema>;

const note = freeText().optional();
const stay = {
  /** Actes du forfait initial, en plus de la première nuit. */
  acts: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
  /** Urgence vitale : la prise en charge n'attend pas la caisse. */
  vitalEmergency: z.string().trim().min(10).max(500).optional(),
};
export const DecisionSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("home"), note }).strict(),
  z
    .object({
      outcome: z.literal("appointment"),
      note,
      practitionerId: z.string().min(1).max(100),
      startsAt: z.iso.datetime({ offset: true }),
    })
    .strict(),
  z.object({ outcome: z.literal("hospitalized"), note, ...stay }).strict(),
  z.object({ outcome: z.literal("theatre"), note, ...stay }).strict(),
  z.object({ outcome: z.literal("transfer"), note, destination: freeText(200) }).strict(),
  z.object({ outcome: z.literal("left"), note }).strict(),
  z
    .object({
      outcome: z.literal("death"),
      note,
      happenedAt: pastInstant,
      /** Mort violente, suspecte ou inconnue : à préciser avant toute remise du corps, ici ou plus tard. */
      medicoLegal: z.boolean().optional(),
    })
    .strict(),
]);
export type DecisionInput = z.infer<typeof DecisionSchema>;

const labels = { labelFr: freeText(100), labelAr: freeText(100) };
export const LevelSchema = z
  .object({
    ...labels,
    rank: z.number().int().min(1).max(9),
    targetMinutes: z.number().int().min(0).max(1440).nullable().default(null),
    validatedBy: freeText(120).nullable().default(null),
    validatedOn: pastDate.nullable().default(null),
    active: z.boolean().default(true),
  })
  .strict()
  .refine((l) => (l.validatedBy === null) === (l.validatedOn === null), {
    message: "nom et date de validation vont ensemble",
    path: ["validatedBy"],
  });
export type LevelInput = z.infer<typeof LevelSchema>;
export const BoxSchema = z.object({ ...labels, active: z.boolean().default(true) }).strict();
export const CodeSchema = code;
