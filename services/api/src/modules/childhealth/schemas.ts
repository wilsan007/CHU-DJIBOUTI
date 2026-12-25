import { z } from "zod";
import {
  calendarDate,
  decimal,
  freeText,
  nextAfterVisit,
  pastDate,
  whole,
} from "../../common/schemas.ts";

export const VisitSchema = z
  .object({
    visitedOn: pastDate,
    reason: z.enum(["routine", "illness", "control"]),
    weightG: whole(200, 60_000).optional(),
    heightCm: decimal(15, 150).optional(),
    headCm: decimal(10, 70).optional(),
    armMm: whole(40, 350).optional(),
    temperature: decimal(25, 45).optional(),
    feeding: z.enum(["breast", "mixed", "formula", "complementary", "family"]).optional(),
    oedema: z.boolean().optional(),
    observations: freeText().optional(),
    nextVisitOn: calendarDate.optional(),
    /** Mesure plus petite que la précédente, relue et confirmée. */
    confirm: z.boolean().default(false),
  })
  .strict()
  .refine(
    (v) =>
      [
        v.weightG,
        v.heightCm,
        v.headCm,
        v.armMm,
        v.temperature,
        v.feeding,
        v.oedema,
        v.observations,
      ].some((x) => x !== undefined),
    { message: "au moins une mesure", path: ["observations"] },
  )
  .refine(nextAfterVisit, {
    message: "prochain rendez-vous avant la visite",
    path: ["nextVisitOn"],
  });
export type VisitInput = z.infer<typeof VisitSchema>;

export const ResultsSchema = z
  .object({
    doneOn: pastDate,
    results: z
      .array(
        z
          .object({
            itemCode: z.string().min(2).max(40),
            result: z.enum([
              "normal",
              "abnormal",
              "recheck",
              "acquired",
              "not_yet",
              "done",
              "refused",
            ]),
            detail: freeText(1000).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(80)
      .refine((r) => new Set(r.map((x) => x.itemCode)).size === r.length, "examen saisi deux fois"),
  })
  .strict();
export type ResultsInput = z.infer<typeof ResultsSchema>;

/** Âge prévu d'un examen, validé par un pédiatre nommé ; `null` retire l'âge. */
export const ItemSchema = z
  .object({
    active: z.boolean(),
    age: z
      .object({
        fromDays: whole(0, 2200),
        toDays: whole(0, 2200).optional(),
        validatedBy: freeText(120),
        validatedOn: pastDate,
      })
      .strict()
      .refine((a) => a.toDays === undefined || a.toDays >= a.fromDays, {
        message: "âges inversés",
        path: ["toDays"],
      })
      .nullable(),
  })
  .strict();
export type ItemInput = z.infer<typeof ItemSchema>;

export const NamingSchema = z
  .object({
    givenName: z.string().trim().min(1).max(100),
    familyName: z.string().trim().min(1).max(100),
  })
  .strict();
export const MotherSchema = z.object({ motherId: z.string().uuid() }).strict();
export const RecordKind = z.enum(["visits", "results"]);
export type RecordKind = z.infer<typeof RecordKind>;
