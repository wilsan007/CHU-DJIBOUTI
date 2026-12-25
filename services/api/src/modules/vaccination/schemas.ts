import { z } from "zod";
import { calendarDate, freeText, pastDate, whole } from "../../common/schemas.ts";

export const VaccineCode = z.string().regex(/^[A-Z0-9-]{2,20}$/);
export const VaccineSchema = z
  .object({
    labelFr: freeText(120),
    labelAr: freeText(120),
    itemCode: z.string().trim().min(1).max(40).nullable().default(null),
    active: z.boolean().default(true),
  })
  .strict();
export type VaccineInput = z.infer<typeof VaccineSchema>;

/** Calendrier complet d'un vaccin, validé par une personne nommée. Une liste vide retire le calendrier. */
export const ScheduleSchema = z
  .object({
    validatedBy: freeText(120),
    validatedOn: pastDate,
    doses: z
      .array(
        z
          .object({
            minAgeDays: whole(0, 40_000),
            maxAgeDays: whole(1, 40_000).optional(),
            minIntervalDays: whole(1, 10_000).optional(),
          })
          .strict()
          .refine((d) => d.maxAgeDays === undefined || d.maxAgeDays > d.minAgeDays, {
            message: "âge maximal avant l'âge minimal",
            path: ["maxAgeDays"],
          }),
      )
      .max(10),
  })
  .strict()
  .refine(
    (s) => s.doses.every((d, i) => i === 0 || d.minAgeDays >= (s.doses[i - 1]?.minAgeDays ?? 0)),
    {
      message: "les doses se suivent par âge",
      path: ["doses"],
    },
  );
export type ScheduleInput = z.infer<typeof ScheduleSchema>;

export const DoseSchema = z
  .object({
    vaccineCode: VaccineCode,
    doseNo: whole(1, 10),
    givenOn: pastDate,
    source: z.enum(["here", "declared"]),
    /** Vaccin suivi en stock : lot et dépôt choisis dans la liste. */
    stockLot: z.object({ lotId: z.string().uuid(), depot: z.string().min(1).max(20) }).optional(),
    /** Vaccin hors stock, ou dose recopiée d'un carnet : numéro lu sur le flacon ou le carnet. */
    lotNumber: z.string().trim().min(1).max(60).optional(),
    lotExpiresOn: calendarDate.optional(),
    route: z.enum(["oral", "intramuscular", "subcutaneous", "intradermal"]).optional(),
    site: z.enum(["left_arm", "right_arm", "left_thigh", "right_thigh", "mouth"]).optional(),
    observations: freeText(1000).optional(),
    /** Avertissements déjà lus et acceptés (codes renvoyés par le refus 409). */
    confirm: z.array(z.enum(["severe_reaction", "too_early", "too_late", "order"])).default([]),
  })
  .strict();
export type DoseInput = z.infer<typeof DoseSchema>;

const outcome = z.enum(["ongoing", "recovered", "sequelae", "hospitalised", "deceased"]);
export const ReactionSchema = z
  .object({
    startedOn: pastDate,
    kinds: z
      .array(
        z.enum([
          "fever",
          "local",
          "crying",
          "rash",
          "vomiting",
          "lethargy",
          "seizure",
          "breathing",
          "anaphylaxis",
          "abscess",
          "other",
        ]),
      )
      .min(1)
      .transform((k) => [...new Set(k)]),
    severity: z.enum(["mild", "moderate", "severe"]),
    description: freeText(2000).optional(),
    care: freeText(2000).optional(),
    outcome: outcome.default("ongoing"),
  })
  .strict()
  .refine((r) => !r.kinds.includes("other") || r.description !== undefined, {
    message: "décrire l'autre réaction",
    path: ["description"],
  });
export type ReactionInput = z.infer<typeof ReactionSchema>;
export const OutcomeSchema = z
  .object({ outcome, reportedOn: pastDate.nullable().default(null) })
  .strict();
