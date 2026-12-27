import { z } from "zod";
import { calendarDate, freeText, pastDate } from "../../common/schemas.ts";
import { localDate } from "../../common/time.ts";

const code = z.string().trim().min(1).max(20);
const long = z.string().trim().min(5).max(4000);

export const KINDS = [
  "fall",
  "medication",
  "identity",
  "care",
  "transfusion",
  "infection",
  "equipment",
  "blood_exposure",
  "delay",
  "violence",
  "premises",
  "other",
] as const;
export const SEVERITIES = ["none", "minor", "serious", "critical"] as const;
const kind = z.enum(KINDS);
const severity = z.enum(SEVERITIES);

const Incident = z.object({
  kind,
  severity,
  departmentCode: code,
  place: freeText(120).nullish(),
  happenedOn: pastDate,
  happenedAt: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "heure inexistante")
    .nullish(),
  description: long,
  immediateAction: freeText(2000).nullish(),
  patientId: z.string().uuid().nullish(),
});
export const IncidentSchema = Incident;
export type IncidentInput = z.infer<typeof IncidentSchema>;
/** Anonyme : un jeton tiré au hasard par le poste évite un double après une coupure, sans dire qui déclare. */
export const AnonymousSchema = Incident.extend({ token: z.string().uuid() });
export const FollowSchema = z.object({ code: z.string().trim().min(8).max(20) });

export const IncidentListSchema = z.object({
  state: z.enum(["open", "closed", "all"]).default("open"),
  department: code.optional(),
  kind: kind.optional(),
  severity: severity.optional(),
  from: calendarDate.optional(),
  to: calendarDate.optional(),
  format: z.enum(["json", "csv"]).default("json"),
});
export type IncidentFilter = Omit<z.infer<typeof IncidentListSchema>, "format">;

export const QualifySchema = z.object({
  kind,
  severity,
  departmentCode: code,
  reason: z.string().trim().min(5).max(300),
});
export type QualifyInput = z.infer<typeof QualifySchema>;
export const NoteSchema = z.object({ note: freeText(4000) });
export const CloseSchema = z.object({
  outcome: z.enum(["analysed", "not_retained", "duplicate"]),
  conclusion: long,
  answer: freeText(2000).nullish(),
});
export type CloseInput = z.infer<typeof CloseSchema>;

const Owner = {
  ownerMemberId: z.string().uuid().nullish(),
  ownerName: freeText(120).nullish(),
};
const hasOwner = (a: {
  ownerMemberId?: string | null | undefined;
  ownerName?: string | null | undefined;
}) => Boolean(a.ownerMemberId ?? a.ownerName);
const owner = { message: "choisissez un agent, ou écrivez un nom", path: ["ownerMemberId"] };
export const ActionSchema = z
  .object({
    label: z.string().trim().min(5).max(500),
    ...Owner,
    dueOn: calendarDate.refine((d) => d >= localDate(new Date()), "échéance déjà passée"),
  })
  .refine(hasOwner, owner);
export type ActionInput = z.infer<typeof ActionSchema>;
export const DoneSchema = z.object({ result: z.string().trim().min(5).max(1000) });

export const InfectionSchema = z
  .object({
    site: z.enum([
      "urinary",
      "respiratory",
      "blood",
      "surgical",
      "skin",
      "digestive",
      "catheter",
      "other",
    ]),
    siteNote: freeText(200).nullish(),
    germ: freeText(200).nullish(),
    detectedOn: pastDate,
    hospitalAcquired: z.boolean().nullish(),
    note: freeText(2000).nullish(),
  })
  .refine((i) => i.site !== "other" || i.siteNote, {
    message: "précisez le site",
    path: ["siteNote"],
  });
export type InfectionInput = z.infer<typeof InfectionSchema>;
const isolation = z.enum(["contact", "droplet", "air", "protective"]);
export type Isolation = z.infer<typeof isolation>;
export const NewInfectionSchema = z.intersection(
  InfectionSchema,
  z.object({ isolation: isolation.nullish() }),
);
export const IsolationSchema = z
  .object({ isolation: isolation.nullable(), reason: freeText(300).nullish() })
  .refine((i) => i.isolation || i.reason, {
    message: "écrivez pourquoi l'isolement est levé",
    path: ["reason"],
  });
export const ResolveSchema = z.object({ resolvedOn: pastDate });
export const InfectionListSchema = z.object({
  state: z.enum(["current", "all"]).default("current"),
  from: calendarDate.optional(),
  to: calendarDate.optional(),
});
export const PeriodSchema = z
  .object({ from: calendarDate, to: calendarDate })
  .refine((p) => p.to >= p.from, { message: "la fin précède le début", path: ["to"] });
