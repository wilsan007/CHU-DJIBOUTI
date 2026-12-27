import { z } from "zod";

export const ALERT_KINDS = ["hour_volume", "day_volume", "search_rate"] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

export const StateSchema = z.object({ state: z.enum(["open", "reviewed"]).default("open") });

const Note = z.string().trim().max(2000);
export const AlertReviewSchema = z.object({
  outcome: z.enum(["explained", "followed_up", "misuse"]),
  note: Note.min(5),
});
export const AccessReviewSchema = z
  .object({ outcome: z.enum(["justified", "question", "misuse"]), note: Note.optional() })
  .refine((v) => v.outcome === "justified" || (v.note ?? "").length >= 5, {
    path: ["note"],
    message: "Expliquez en 5 caractères au moins.",
  });
export const SettingsSchema = z
  .object({
    searchesPerMinute: z.number().int().min(10).max(600),
    patientsPerHour: z.number().int().min(5).max(1000),
    patientsPerDay: z.number().int().min(5).max(5000),
  })
  .refine((v) => v.patientsPerDay >= v.patientsPerHour, {
    path: ["patientsPerDay"],
    message: "La limite par jour ne peut pas être plus basse que la limite par heure.",
  });
export type Settings = z.infer<typeof SettingsSchema>;
export const AlertIdSchema = z.object({ id: z.uuid() });
export const AccessIdSchema = z.object({ id: z.string().regex(/^\d{1,18}$/) });
