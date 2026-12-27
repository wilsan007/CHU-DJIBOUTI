import { z } from "zod";
import { calendarDate, freeText, whole } from "../../common/schemas.ts";

const optional = (max: number) => freeText(max).nullish();
const code = z.string().trim().min(1).max(20);

export const AssetSchema = z
  .object({
    name: freeText(120),
    departmentCode: code,
    location: optional(120),
    brand: optional(80),
    model: optional(80),
    serialNumber: optional(80),
    supplier: optional(120),
    commissionedOn: calendarDate.nullish(),
    warrantyUntil: calendarDate.nullish(),
    note: optional(1000),
  })
  .refine((a) => !a.commissionedOn || !a.warrantyUntil || a.warrantyUntil >= a.commissionedOn, {
    message: "la garantie finit avant la mise en service",
    path: ["warrantyUntil"],
  });
export type AssetInput = z.infer<typeof AssetSchema>;

export const AssetListSchema = z.object({
  q: z.string().trim().max(100).optional(),
  department: code.optional(),
  status: z.enum(["in_service", "out_of_service", "retired"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
  format: z.enum(["json", "csv"]).default("json"),
});
export type AssetFilter = Omit<z.infer<typeof AssetListSchema>, "format">;

export const StatusSchema = z.object({
  status: z.enum(["in_service", "out_of_service", "retired"]),
  reason: z.string().trim().min(5).max(300),
});

export const PlanSchema = z.object({
  label: freeText(160),
  every: whole(1, 3650),
  unit: z.enum(["day", "month"]),
  nextDueOn: calendarDate,
  active: z.boolean().default(true),
});
export type PlanInput = z.infer<typeof PlanSchema>;

/** Un appareil de l'inventaire, ou son nom et son service s'il n'y figure pas. */
export const ReportSchema = z
  .object({
    assetId: z.string().uuid().optional(),
    equipment: freeText(120).optional(),
    departmentCode: code.optional(),
    description: z.string().trim().min(5).max(1000),
    unusable: z.boolean(),
  })
  .refine((r) => r.assetId || (r.equipment && r.departmentCode), {
    message: "choisissez un appareil, ou écrivez son nom et son service",
    path: ["assetId"],
  });
export type ReportInput = z.infer<typeof ReportSchema>;

export const InterventionListSchema = z.object({
  state: z.enum(["open", "closed"]).default("open"),
  department: code.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
export const NoteSchema = z.object({ note: freeText(1000) });
export const ProgressSchema = z
  .object({ status: z.enum(["in_progress", "waiting"]), note: freeText(1000).optional() })
  .refine((p) => p.status !== "waiting" || p.note, {
    message: "écrivez ce qui est attendu",
    path: ["note"],
  });
export const CompleteSchema = z.object({
  workDone: z.string().trim().min(5).max(2000),
  provider: freeText(120).optional(),
  cost: whole(0, 1_000_000_000).optional(),
  backInService: z.boolean(),
});
export type CompleteInput = z.infer<typeof CompleteSchema>;
