import { z } from "zod";
import {
  calendarDate,
  decimal,
  freeText,
  nextAfterVisit,
  pastDate,
  pastInstant,
  whole,
} from "../../common/schemas.ts";

const pressure = { systolic: whole(40, 300).optional(), diastolic: whole(20, 200).optional() };
const pressureInOrder = (v: { systolic?: number | undefined; diastolic?: number | undefined }) =>
  v.systolic === undefined || v.diastolic === undefined || v.systolic > v.diastolic;
const pressureError = { message: "tension inversée", path: ["diastolic"] };
const nextError = { message: "prochain rendez-vous avant la visite", path: ["nextVisitOn"] };
/** Un relevé vide n'apprend rien : au moins une mesure ou une observation, en plus de la date. */
const filled = (v: Record<string, unknown>): boolean =>
  Object.entries(v).some(
    ([k, x]) => x !== undefined && !["visitedOn", "observedAt", "nextVisitOn"].includes(k),
  );
const filledError = { message: "au moins une mesure", path: ["observations"] };

export const DetailsSchema = z
  .object({
    lastPeriodOn: pastDate.optional(),
    dueOn: calendarDate.optional(),
    gravidity: whole(1, 30).optional(),
    parity: whole(0, 30).optional(),
    bloodGroup: z.enum(["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"]).optional(),
    history: freeText().optional(),
    risks: freeText().optional(),
  })
  .strict()
  .refine((d) => !d.lastPeriodOn || !d.dueOn || d.dueOn > d.lastPeriodOn, {
    message: "terme avant les dernières règles",
    path: ["dueOn"],
  })
  .refine((d) => d.gravidity === undefined || d.parity === undefined || d.parity < d.gravidity, {
    message: "les grossesses comptent aussi celle-ci",
    path: ["parity"],
  });
export type Details = z.infer<typeof DetailsSchema>;

export const UpdateSchema = z.object({
  expectedVersion: z.number().int().min(1),
  details: DetailsSchema,
});

export const EndSchema = z.object({
  endedOn: pastDate,
  reason: z.enum(["miscarriage", "ectopic", "termination", "transferred", "error"]),
  note: freeText(1000).optional(),
});
export type EndInput = z.infer<typeof EndSchema>;

const urine = z.enum(["negative", "trace", "positive"]).optional();
export const VisitSchema = z
  .object({
    visitedOn: pastDate,
    weeks: whole(1, 45).optional(),
    weightG: whole(20_000, 300_000).optional(),
    ...pressure,
    fundalHeightCm: decimal(1, 60).optional(),
    fetalHeartRate: whole(0, 300).optional(),
    fetalMovements: z.boolean().optional(),
    presentation: z.enum(["cephalic", "breech", "transverse", "unknown"]).optional(),
    oedema: z.boolean().optional(),
    urineProtein: urine,
    urineSugar: urine,
    observations: freeText().optional(),
    nextVisitOn: calendarDate.optional(),
  })
  .strict()
  .refine(filled, filledError)
  .refine(pressureInOrder, pressureError)
  .refine(nextAfterVisit, nextError);
export type VisitInput = z.infer<typeof VisitSchema>;

export const LabourSchema = z
  .object({
    observedAt: pastInstant,
    dilatationCm: decimal(0, 10).optional(),
    contractions: whole(0, 20).optional(),
    fetalHeartRate: whole(0, 300).optional(),
    ...pressure,
    pulse: whole(20, 250).optional(),
    temperature: decimal(25, 45).optional(),
    waters: z.enum(["intact", "clear", "stained", "bloody"]).optional(),
    observations: freeText().optional(),
  })
  .strict()
  .refine(filled, filledError)
  .refine(pressureInOrder, pressureError);
export type LabourInput = z.infer<typeof LabourSchema>;

const apgar = whole(0, 10).optional();
export const NewbornSchema = z
  .object({
    vitalStatus: z.enum(["alive", "stillborn"]),
    sex: z.enum(["female", "male", "undetermined"]),
    weightG: whole(200, 9_000).optional(),
    lengthCm: decimal(15, 70).optional(),
    headCm: decimal(10, 60).optional(),
    apgar1: apgar,
    apgar5: apgar,
    apgar10: apgar,
    resuscitated: z.boolean().optional(),
    observations: freeText().optional(),
  })
  .strict();
export type NewbornInput = z.infer<typeof NewbornSchema>;

export const DeliverySchema = z
  .object({
    labourStartedAt: pastInstant.optional(),
    deliveredAt: pastInstant,
    mode: z.enum(["vaginal", "assisted", "caesarean"]),
    motherOutcome: z.enum(["well", "complication", "transferred", "deceased"]),
    practitioner: freeText(120),
    bloodLossMl: whole(0, 10_000).optional(),
    placentaComplete: z.boolean().optional(),
    perineum: freeText(300).optional(),
    observations: freeText().optional(),
    newborns: z.array(NewbornSchema).min(1).max(9),
  })
  .strict()
  .refine((d) => !d.labourStartedAt || Date.parse(d.labourStartedAt) <= Date.parse(d.deliveredAt), {
    message: "travail commencé après la naissance",
    path: ["labourStartedAt"],
  });
export type DeliveryInput = z.infer<typeof DeliverySchema>;

export const PostnatalSchema = z
  .object({
    visitedOn: pastDate,
    temperature: decimal(25, 45).optional(),
    ...pressure,
    pulse: whole(20, 250).optional(),
    uterus: z.enum(["firm", "soft"]).optional(),
    bleeding: z.enum(["normal", "heavy"]).optional(),
    wound: z.enum(["none", "clean", "infected"]).optional(),
    breastfeeding: z.enum(["exclusive", "mixed", "none", "difficult"]).optional(),
    mood: z.enum(["good", "sad", "worrying"]).optional(),
    observations: freeText().optional(),
    nextVisitOn: calendarDate.optional(),
  })
  .strict()
  .refine(filled, filledError)
  .refine(pressureInOrder, pressureError)
  .refine(nextAfterVisit, nextError);
export type PostnatalInput = z.infer<typeof PostnatalSchema>;

export const AmendmentSchema = z.object({ note: freeText(2000) });
export const RecordKind = z.enum(["visits", "labour", "postnatal"]);
export type RecordKind = z.infer<typeof RecordKind>;
