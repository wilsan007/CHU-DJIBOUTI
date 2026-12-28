import { z } from "zod";
import { calendarDate, freeText, pastInstant, whole } from "../../common/schemas.ts";

const optional = (max: number) => freeText(max).nullish();

export const VehicleSchema = z
  .object({ name: freeText(60), plate: freeText(20), equipment: optional(500) })
  .strict()
  .refine((v) => /[\p{L}\p{N}]/u.test(v.plate), {
    message: "une immatriculation contient des lettres ou des chiffres",
    path: ["plate"],
  });
export type VehicleInput = z.infer<typeof VehicleSchema>;

export const VehicleStatusSchema = z
  .object({
    status: z.enum(["in_service", "out_of_service", "retired"]),
    reason: z.string().trim().min(5).max(300),
  })
  .strict();

/** Appel : ce que dit l'appelant. Aucune priorité médicale chiffrée : urgent ou non. */
export const MissionSchema = z
  .object({
    kind: z.enum(["rescue", "incoming", "outgoing"]),
    urgent: z.boolean(),
    plannedFor: z.iso.datetime({ offset: true }).nullish(),
    place: freeText(300),
    toEmergency: z.boolean(),
    destination: optional(200),
    reason: freeText(500),
    callerName: optional(120),
    callerPhone: optional(40),
    patientId: z.string().uuid().nullish(),
    sex: z.enum(["female", "male"]).nullish(),
    estimatedAge: whole(0, 120).nullish(),
    personNote: optional(300),
    people: whole(1, 20).default(1),
  })
  .strict()
  .refine((m) => m.kind !== "outgoing" || !m.toEmergency, {
    message: "un départ du CHU ne finit pas à ses urgences",
    path: ["toEmergency"],
  })
  .refine((m) => m.toEmergency || m.destination, {
    message: "destination obligatoire",
    path: ["destination"],
  });
export type MissionInput = z.infer<typeof MissionSchema>;

const CrewSchema = z
  .array(
    z
      .object({
        memberId: z.string().uuid().optional(),
        name: freeText(120).optional(),
        duty: z.enum(["driver", "nurse", "physician", "attendant"]),
      })
      .strict()
      .refine((c) => (c.memberId === undefined) !== (c.name === undefined), {
        message: "un agent du registre ou un nom",
        path: ["memberId"],
      }),
  )
  .min(1)
  .max(8)
  .refine((c) => c.some((x) => x.duty === "driver"), "un conducteur est obligatoire")
  .refine((c) => {
    const ids = c.flatMap((x) => x.memberId ?? []);
    return new Set(ids).size === ids.length;
  }, "un agent figure deux fois");
export type CrewInput = z.infer<typeof CrewSchema>;

export const DispatchSchema = z
  .object({ vehicleId: z.string().uuid(), crew: CrewSchema, at: pastInstant.optional() })
  .strict();
export type DispatchInput = z.infer<typeof DispatchSchema>;

export const ReassignSchema = z
  .object({
    vehicleId: z.string().uuid(),
    crew: CrewSchema,
    reason: z.string().trim().min(5).max(300),
  })
  .strict();
export type ReassignInput = z.infer<typeof ReassignSchema>;

export const ProgressSchema = z
  .object({
    status: z.enum(["on_site", "transporting", "arrived"]),
    at: pastInstant.optional(),
    distanceKm: whole(0, 5000).optional(),
  })
  .strict()
  .refine((p) => p.distanceKm === undefined || p.status === "arrived", {
    message: "la distance se note à l'arrivée",
    path: ["distanceKm"],
  });
export type ProgressInput = z.infer<typeof ProgressSchema>;

export const NoteSchema = z.object({ note: freeText(1000) }).strict();

export const PeriodSchema = z
  .object({
    from: calendarDate,
    to: calendarDate,
    format: z.enum(["json", "csv"]).default("json"),
  })
  .refine((p) => p.from <= p.to, { message: "la fin précède le début", path: ["to"] });
