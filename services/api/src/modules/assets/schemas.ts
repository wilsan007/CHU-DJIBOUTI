import { z } from "zod";
import { freeText, pastDate, whole } from "../../common/schemas.ts";

/** Pas d'appareil médical ici : il a sa maintenance et ses interventions dans le module biomédical. */
export const CATEGORIES = ["furniture", "it", "vehicle", "other"] as const;
/** Une ambulance a sa fiche, son état et ses missions dans le module Ambulances : jamais deux inventaires pour elle. */
export const isAmbulance = (a: { label: string; category: string }): boolean =>
  a.category === "vehicle" && /ambulance|[إا]سعاف/i.test(a.label);
export const AMBULANCE_ELSEWHERE = "une ambulance s'ajoute dans l'écran « Ambulances »";
export const STATES = ["down", "faulty", "ok"] as const;

export const AssetCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9._-]{0,29}$/, "lettres, chiffres, point, tiret ou souligné")
  // Réservé à la numérotation automatique : un code saisi à la main la bloquerait plus tard.
  .refine((c) => !c.startsWith("BIEN-"), "les codes BIEN-… sont attribués automatiquement");

/** Un champ absent ou nul est vide : la fiche est toujours envoyée entière. */
const optional = <T extends z.ZodType>(schema: T) =>
  schema
    .nullable()
    .optional()
    .transform((v) => v ?? null);

export const AssetFields = z
  .object({
    label: freeText(120),
    category: z.enum(CATEGORIES),
    departmentCode: optional(z.string().trim().min(1).max(20)),
    floor: optional(whole(-5, 50)),
    room: optional(freeText(40)),
    quantity: whole(1, 100_000).default(1),
    brand: optional(freeText(120)),
    serialNumber: optional(freeText(80)),
    acquiredOn: optional(pastDate),
    note: optional(freeText(500)),
  })
  .refine((a) => a.serialNumber === null || a.quantity === 1, {
    path: ["quantity"],
    message: "un numéro de série désigne un seul bien",
  });
export type AssetInput = z.infer<typeof AssetFields>;

export const NewAsset = z.object({ code: AssetCode.optional() }).and(AssetFields);
export const AssetQuery = z.object({
  /** Code du service ; « - » pour les biens sans service. */
  department: z.string().max(20).optional(),
  category: z.enum(CATEGORIES).optional(),
  state: z.enum(STATES).optional(),
  q: z.string().trim().max(100).optional(),
});
export const FaultInput = z.object({
  description: freeText(500).pipe(z.string().min(5)),
  blocking: z.boolean(),
  quantity: whole(1, 100_000).default(1),
});
export const CloseInput = z.object({
  outcome: z.enum(["repaired", "scrapped", "unfounded"]),
  note: freeText(300).pipe(z.string().min(5)),
});
export const RemovalInput = z.object({
  quantity: whole(1, 100_000),
  reason: freeText(300).pipe(z.string().min(5)),
});
