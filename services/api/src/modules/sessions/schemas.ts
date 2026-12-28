import { z } from "zod";
import { calendarDate, decimal, freeText, pastInstant, whole } from "../../common/schemas.ts";

const optional = (max: number) => freeText(max).nullish();
const reason = z.string().trim().min(5).max(300);
const instant = z.iso.datetime({ offset: true });
const minutes = whole(15, 720);
/** Bornes de saisie (faute de frappe), pas des seuils médicaux. */
const weight = decimal(1, 400);

export const KINDS = ["dialysis", "chemotherapy"] as const;
export type Kind = (typeof KINDS)[number];

export const StationSchema = z
  .object({ kind: z.enum(KINDS), name: freeText(60), note: optional(300) })
  .strict();
export type StationInput = z.infer<typeof StationSchema>;
export const StationStatusSchema = z
  .object({ status: z.enum(["in_service", "out_of_service", "retired"]), reason })
  .strict();
export type StationStatusInput = z.infer<typeof StationStatusSchema>;

const rhythm = {
  actCode: z.string().trim().min(1).max(40),
  indication: freeText(500),
  weekdays: z
    .array(whole(1, 7))
    .min(1)
    .max(7)
    .transform((d) => [...new Set(d)].sort((a, b) => a - b)),
  everyWeeks: whole(1, 12).default(1),
  startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  durationMinutes: minutes,
  stationId: z.uuid().nullish(),
  targetWeight: weight.nullish(),
  instructions: optional(2000),
};
export const ProgrammeSchema = z
  .object({ patientId: z.uuid(), kind: z.enum(KINDS), startsOn: calendarDate, ...rhythm })
  .strict()
  .refine((p) => p.kind === "dialysis" || !p.targetWeight, {
    message: "le poids visé ne concerne que la dialyse",
    path: ["targetWeight"],
  });
export type ProgrammeInput = z.infer<typeof ProgrammeSchema>;
export const ProgrammeUpdateSchema = z.object({ ...rhythm, reason }).strict();
export type ProgrammeUpdate = z.infer<typeof ProgrammeUpdateSchema>;

export const PlanSchema = z
  .object({ from: calendarDate, to: calendarDate })
  .strict()
  .refine((p) => p.from <= p.to, { message: "la fin précède le début", path: ["to"] });
export type PlanInput = z.infer<typeof PlanSchema>;

export const RequestSchema = z.object({ quantity: whole(1, 50) }).strict();

export const SingleSchema = z
  .object({ stationId: z.uuid(), startsAt: instant, durationMinutes: minutes })
  .strict();
export type SingleInput = z.infer<typeof SingleSchema>;
export const MoveSchema = z
  .object({
    stationId: z.uuid(),
    startsAt: instant.optional(),
    durationMinutes: minutes.optional(),
    reason,
  })
  .strict();
export type MoveInput = z.infer<typeof MoveSchema>;

export const StartSchema = z
  .object({ at: pastInstant.optional(), weightBefore: weight.optional() })
  .strict();
export type StartInput = z.infer<typeof StartSchema>;

export const MeasureSchema = z
  .object({
    at: pastInstant.optional(),
    systolic: whole(20, 350).optional(),
    diastolic: whole(10, 250).optional(),
    pulse: whole(10, 350).optional(),
    temperature: decimal(25, 45).optional(),
    note: freeText(1000).optional(),
  })
  .strict()
  .refine((m) => (m.systolic === undefined) === (m.diastolic === undefined), {
    message: "les deux chiffres de la tension",
    path: ["diastolic"],
  })
  .refine((m) => m.systolic === undefined || (m.diastolic as number) < m.systolic, {
    message: "le second chiffre de la tension est plus petit que le premier",
    path: ["diastolic"],
  })
  .refine((m) => Object.entries(m).some(([k, v]) => k !== "at" && v !== undefined), {
    message: "au moins une mesure ou une remarque",
    path: ["note"],
  });
export type MeasureInput = z.infer<typeof MeasureSchema>;

export const FinishSchema = z
  .object({
    at: pastInstant.optional(),
    weightAfter: weight.optional(),
    report: freeText(4000),
    interruptReason: reason.optional(),
  })
  .strict();
export type FinishInput = z.infer<typeof FinishSchema>;

export const NoteSchema = z.object({ note: freeText(1000) }).strict();
export const DaySchema = z.object({ date: calendarDate });
export const ProgrammeListSchema = z.object({ status: z.enum(["active", "ended"]) });
export const PeriodSchema = z
  .object({ from: calendarDate, to: calendarDate, format: z.enum(["json", "csv"]).default("json") })
  .refine((p) => p.from <= p.to, { message: "la fin précède le début", path: ["to"] });
