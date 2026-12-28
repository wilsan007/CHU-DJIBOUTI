import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";

/**
 * Liste de surveillance de la réanimation. Livrée avec des noms seulement : aucune borne, aucun score, rien de validé (D-10).
 * La validation porte sur toute la liste ; la moindre modification la retire.
 */
export const ICU_SECTIONS = [
  "fluid_in",
  "fluid_out",
  "ventilation",
  "monitoring",
  "score",
  "device",
] as const;
export type IcuSection = (typeof ICU_SECTIONS)[number];
const BOUNDS = ["hardMin", "warnMin", "warnMax", "hardMax"] as const;
type Bounds = Record<(typeof BOUNDS)[number], number | null>;

export interface IcuItem extends Bounds {
  code: string;
  section: IcuSection;
  labelFr: string;
  labelAr: string;
  valueType: "number" | "text";
  unit: string | null;
  validatedBy: string | null;
  validatedOn: string | null;
  active: boolean;
}
export interface IcuSettings {
  dayStartHour: number;
  version: number;
  validated: boolean;
  validatedBy: string | null;
  validatedOn: string | null;
}

interface ItemRow {
  code: string;
  section: IcuSection;
  label_fr: string;
  label_ar: string;
  value_type: "number" | "text";
  unit: string | null;
  hard_min: string | null;
  hard_max: string | null;
  warn_min: string | null;
  warn_max: string | null;
  validated_by: string | null;
  validated_on: string | null;
  active: boolean;
}
const num = (v: string | null): number | null => (v === null ? null : Number(v));
const toItem = (r: ItemRow): IcuItem => ({
  code: r.code,
  section: r.section,
  labelFr: r.label_fr,
  labelAr: r.label_ar,
  valueType: r.value_type,
  unit: r.unit,
  hardMin: num(r.hard_min),
  warnMin: num(r.warn_min),
  warnMax: num(r.warn_max),
  hardMax: num(r.hard_max),
  validatedBy: r.validated_by,
  validatedOn: r.validated_on,
  active: r.active,
});

export async function icuItems(tx: Tx | Db): Promise<IcuItem[]> {
  const res = await tx.query<ItemRow>(
    `select code, section, label_fr, label_ar, value_type, unit, hard_min, hard_max, warn_min, warn_max,
            validated_by, validated_on::text, active
       from catalog.icu_items order by position`,
  );
  return res.rows.map(toItem);
}

export async function icuSettings(tx: Tx | Db, lock = false): Promise<IcuSettings> {
  const res = await tx.query<{
    day_start_hour: number;
    version: number;
    validated_by: string | null;
    validated_on: string | null;
  }>(
    `select day_start_hour, version, validated_by, validated_on::text from catalog.icu_settings${lock ? " for update" : ""}`,
  );
  const r = res.rows[0] as (typeof res.rows)[number];
  return {
    dayStartHour: r.day_start_hour,
    version: r.version,
    validated: r.validated_by !== null,
    validatedBy: r.validated_by,
    validatedOn: r.validated_on,
  };
}

export interface IcuItemInput {
  labelFr: string;
  labelAr: string;
  active?: boolean | undefined;
  hardMin?: number | undefined;
  warnMin?: number | undefined;
  warnMax?: number | undefined;
  hardMax?: number | undefined;
  validatedBy?: string | undefined;
  validatedOn?: string | undefined;
}
export interface NewIcuItem extends IcuItemInput {
  code: string;
  section: IcuSection;
  valueType: "number" | "text";
  unit?: string | undefined;
}

/** Des bornes ne s'enregistrent qu'avec le nom de la personne qui les a validées, et seulement pour une mesure chiffrée. */
function checkBounds(
  item: { section: IcuSection; valueType: "number" | "text" },
  input: IcuItemInput,
): void {
  const given = BOUNDS.flatMap((b) => input[b] ?? []);
  if ((input.validatedBy === undefined) !== (input.validatedOn === undefined))
    throw new DomainError(
      "validation_incomplete",
      "Indiquez le nom du médecin qui a validé ET la date.",
      400,
    );
  if (given.length === 0) return;
  if (item.valueType !== "number" || !["ventilation", "monitoring", "score"].includes(item.section))
    throw new DomainError(
      "bounds_not_allowed",
      "Des bornes n'ont de sens que pour une mesure chiffrée.",
      400,
    );
  if (given.some((v, i) => i > 0 && v < (given[i - 1] as number)))
    throw new DomainError(
      "invalid_limits",
      "Ordre attendu : minimum possible, minimum habituel, maximum habituel, maximum possible.",
      400,
    );
  if (!input.validatedBy)
    throw new DomainError(
      "bounds_need_validation",
      "Des bornes s'enregistrent avec le nom du médecin qui les a validées et la date.",
      400,
    );
}

/** La liste a changé : sa validation d'avant ne vaut plus. */
const invalidate = (tx: Tx): Promise<unknown> =>
  tx.query(
    "update catalog.icu_settings set version = version + 1, validated_by = null, validated_on = null",
  );

export async function createIcuItem(
  db: Db,
  ctx: RequestContext,
  input: NewIcuItem,
): Promise<IcuItem> {
  return withTransaction(db, async (tx) => {
    // Verrou de la liste : deux administrateurs passent l'un après l'autre.
    await icuSettings(tx, true);
    if (
      !["ventilation", "monitoring", "score"].includes(input.section) &&
      (input.valueType === "text" || input.unit)
    )
      throw new DomainError(
        "unit_not_allowed",
        "Une entrée ou une sortie se compte en ml, et un dispositif n'a pas de valeur.",
        400,
      );
    checkBounds(input, input);
    const res = await tx.query<ItemRow>(
      `insert into catalog.icu_items (code, section, label_fr, label_ar, value_type, unit, hard_min, warn_min, warn_max, hard_max,
              validated_by, validated_on)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) on conflict (code) do nothing returning *`,
      [
        input.code,
        input.section,
        input.labelFr,
        input.labelAr,
        input.valueType,
        input.unit ?? null,
        ...BOUNDS.map((b) => input[b] ?? null),
        input.validatedBy ?? null,
        input.validatedOn ?? null,
      ],
    );
    const row = res.rows[0];
    if (!row) throw new DomainError("icu_item_exists", "Ce code existe déjà.", 409);
    await invalidate(tx);
    await writeAudit(tx, ctx, {
      action: "catalog.icu-item",
      entityType: "icu-item",
      entityId: input.code,
      detail: { after: input },
    });
    return toItem(row);
  });
}

/** Code, rubrique, type et unité ne changent pas : les mesures déjà notées doivent garder leur sens. */
export async function updateIcuItem(
  db: Db,
  ctx: RequestContext,
  code: string,
  input: IcuItemInput,
): Promise<IcuItem> {
  return withTransaction(db, async (tx) => {
    await icuSettings(tx, true);
    const before = (await icuItems(tx)).find((i) => i.code === code);
    if (!before) throw notFound(`Ligne ${code}`);
    checkBounds(before, input);
    const res = await tx.query<ItemRow>(
      `update catalog.icu_items set label_fr = $2, label_ar = $3, active = $4, hard_min = $5, warn_min = $6, warn_max = $7,
              hard_max = $8, validated_by = $9, validated_on = $10 where code = $1 returning *`,
      [
        code,
        input.labelFr,
        input.labelAr,
        input.active ?? before.active,
        ...BOUNDS.map((b) => input[b] ?? null),
        input.validatedBy ?? null,
        input.validatedOn ?? null,
      ],
    );
    await invalidate(tx);
    await writeAudit(tx, ctx, {
      action: "catalog.icu-item",
      entityType: "icu-item",
      entityId: code,
      detail: { before, after: input },
    });
    return toItem(res.rows[0] as ItemRow);
  });
}

/** Heure de début de journée et validation de la liste, telle que la personne l'a lue (`version`). */
export async function saveIcuSettings(
  db: Db,
  ctx: RequestContext,
  input: { version: number; dayStartHour: number; validatedBy: string; validatedOn: string },
): Promise<IcuSettings> {
  return withTransaction(db, async (tx) => {
    const before = await icuSettings(tx, true);
    if (before.version !== input.version)
      throw new DomainError(
        "icu_list_changed",
        "La liste a changé depuis que vous l'avez ouverte : relisez-la avant de la valider.",
        409,
      );
    await tx.query(
      `update catalog.icu_settings set day_start_hour = $1, validated_by = $2, validated_on = $3, version = version + 1`,
      [input.dayStartHour, input.validatedBy, input.validatedOn],
    );
    await writeAudit(tx, ctx, {
      action: "catalog.icu-settings",
      entityType: "icu-settings",
      entityId: "icu",
      detail: { before, after: input },
    });
    return icuSettings(tx);
  });
}
