import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { toJson } from "../../common/rows.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError } from "../../errors.ts";
import { GROUPS } from "./groups.ts";
import type {
  CompatibilityInput,
  ProductInput,
  ScreeningInput,
  ServiceInput,
  SettingsInput,
} from "./schemas.ts";

/**
 * Réglages de la banque du sang. Livrée éteinte, sans aucune valeur médicale : l'administrateur recopie ce que le responsable de la
 * transfusion a validé, avec son nom et la date, puis met le module en service.
 */

/** Réglages sans lesquels le module ne se met pas en service. */
const REQUIRED = ["crossmatchValidHours", "startWithinMinutes", "products", "screening"] as const;
const OPTIONAL = [
  "returnWithinMinutes",
  "emergencyUnknownGroup",
  "compatibility.plasma",
  "compatibility.platelets",
] as const;

export async function readSettings(db: Db | Tx) {
  const settings = toJson(
    (await db.query<Record<string, unknown>>("select * from blood.settings")).rows[0] ?? {},
  );
  const products = (
    await db.query<Record<string, unknown>>("select * from blood.products order by code")
  ).rows.map((r) => toJson(r));
  const screening = (
    await db.query<Record<string, unknown>>("select * from blood.screening_tests order by code")
  ).rows.map((r) => toJson(r));
  const rows = await db.query<{
    component: "plasma" | "platelets";
    donor: string;
    recipient: string;
    allowed: boolean;
    validated_by: string;
    validated_on: string;
  }>("select * from blood.compatibility");
  const table = (component: string) => {
    const own = rows.rows.filter((r) => r.component === component);
    const first = own[0];
    if (!first) return null;
    return {
      validatedBy: first.validated_by,
      validatedOn: first.validated_on,
      allowed: Object.fromEntries(
        GROUPS.map((d) => [
          d,
          GROUPS.filter((r) => own.some((x) => x.donor === d && x.recipient === r && x.allowed)),
        ]),
      ),
    };
  };
  const compatibility = { plasma: table("plasma"), platelets: table("platelets") };
  const filled: Record<string, boolean> = {
    crossmatchValidHours: settings.crossmatchValidHours !== null,
    startWithinMinutes: settings.startWithinMinutes !== null,
    products: products.some((p) => p.active && p.shelfLifeDays !== null),
    screening: screening.some((s) => s.active),
    returnWithinMinutes: settings.returnWithinMinutes !== null,
    emergencyUnknownGroup: settings.emergencyUnknownGroup !== null,
    "compatibility.plasma": compatibility.plasma !== null,
    "compatibility.platelets": compatibility.platelets !== null,
  };
  return {
    enabled: settings.enabled === true,
    settings,
    products,
    screening,
    compatibility,
    missing: {
      required: REQUIRED.filter((k) => !filled[k]),
      optional: OPTIONAL.filter((k) => !filled[k]),
    },
  };
}

const audit = (
  tx: Tx,
  ctx: RequestContext,
  action: string,
  id: string,
  detail: Record<string, unknown>,
) =>
  writeAudit(tx, ctx, {
    action: `blood.${action}`,
    entityType: "blood_setting",
    entityId: id,
    detail,
  });

export async function saveSettings(db: Db, ctx: RequestContext, input: SettingsInput) {
  return withTransaction(db, async (tx) => {
    const before = toJson(
      (await tx.query<Record<string, unknown>>("select * from blood.settings for update"))
        .rows[0] ?? {},
    );
    if (
      before.enabled &&
      (input.crossmatchValidHours === null || input.startWithinMinutes === null)
    )
      throw new DomainError(
        "setting_required",
        "La banque du sang est en service : cette valeur ne peut pas être vidée.",
        409,
      );
    await tx.query(
      `update blood.settings set crossmatch_valid_hours = $1, start_within_minutes = $2, return_within_minutes = $3,
         emergency_unknown_group = $4, validated_by = $5, validated_on = $6`,
      [
        input.crossmatchValidHours,
        input.startWithinMinutes,
        input.returnWithinMinutes,
        input.emergencyUnknownGroup,
        input.validatedBy,
        input.validatedOn,
      ],
    );
    await audit(tx, ctx, "settings", "rules", {
      before: Object.fromEntries(Object.keys(input).map((k) => [k, before[k] ?? null])),
      after: input,
    });
    return readSettings(tx);
  });
}

/** Mise en service, au nom de la personne qui l'a validée ; ou arrêt, avec son motif. */
export async function setService(db: Db, ctx: RequestContext, input: ServiceInput) {
  return withTransaction(db, async (tx) => {
    await tx.query("select 1 from blood.settings for update");
    const now = await readSettings(tx);
    if (now.enabled === input.enabled)
      throw new DomainError("nothing_changed", "Le module est déjà dans cet état.", 409);
    if (input.enabled && now.missing.required.length > 0)
      throw new DomainError(
        "settings_incomplete",
        "Des réglages obligatoires manquent encore : la banque du sang ne peut pas être mise en service.",
        409,
        { missing: now.missing.required },
      );
    await tx.query(
      `update blood.settings set enabled = $1, service_changed_by = $2, service_changed_by_name = $3, service_changed_at = now(),
         service_validated_by = coalesce($4, service_validated_by), service_validated_on = coalesce($5, service_validated_on)`,
      [
        input.enabled,
        ctx.user.id,
        ctx.user.name,
        input.enabled ? input.validatedBy : null,
        input.enabled ? input.validatedOn : null,
      ],
    );
    await audit(tx, ctx, input.enabled ? "service.on" : "service.off", "service", { ...input });
    return readSettings(tx);
  });
}

export async function saveProduct(db: Db, ctx: RequestContext, code: string, input: ProductInput) {
  return withTransaction(db, async (tx) => {
    const known = await tx.query<{ component: string }>(
      "select component from blood.products where code = $1 for update",
      [code],
    );
    if (known.rows[0] && known.rows[0].component !== input.component)
      throw new DomainError(
        "component_fixed",
        "La nature d'un produit ne change pas : créez un autre produit.",
        409,
      );
    const validated = input.shelfLifeDays !== null;
    await tx.query(
      `insert into blood.products (code, label_fr, label_ar, component, active, shelf_life_days, storage, validated_by, validated_on)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (code) do update set label_fr = $2, label_ar = $3, active = $5, shelf_life_days = $6, storage = $7,
         validated_by = $8, validated_on = $9`,
      [
        code,
        input.labelFr,
        input.labelAr,
        input.component,
        input.active,
        input.shelfLifeDays,
        input.storage,
        validated ? input.validatedBy : null,
        validated ? input.validatedOn : null,
      ],
    );
    await audit(tx, ctx, "product", code, { ...input });
    return readSettings(tx);
  });
}

export async function saveScreening(
  db: Db,
  ctx: RequestContext,
  code: string,
  input: ScreeningInput,
) {
  return withTransaction(db, async (tx) => {
    await tx.query(
      `insert into blood.screening_tests (code, label_fr, label_ar, active, validated_by, validated_on) values ($1, $2, $3, $4, $5, $6)
       on conflict (code) do update set label_fr = $2, label_ar = $3, active = $4, validated_by = $5, validated_on = $6`,
      [code, input.labelFr, input.labelAr, input.active, input.validatedBy, input.validatedOn],
    );
    await audit(tx, ctx, "screening", code, { ...input });
    return readSettings(tx);
  });
}

/** Table donneur → receveur du plasma ou des plaquettes, entière. `null` la retire : ce produit ne se donne plus. */
export async function saveCompatibility(
  db: Db,
  ctx: RequestContext,
  component: "plasma" | "platelets",
  input: CompatibilityInput | null,
) {
  return withTransaction(db, async (tx) => {
    await tx.query("delete from blood.compatibility where component = $1", [component]);
    if (input) {
      const pairs = GROUPS.flatMap((d) =>
        GROUPS.map((r) => ({ d, r, ok: input.allowed[d].includes(r) })),
      );
      await tx.query(
        `insert into blood.compatibility (component, donor, recipient, allowed, validated_by, validated_on)
         select $1, x.d, x.r, x.ok, $5, $6 from unnest($2::text[], $3::text[], $4::boolean[]) as x (d, r, ok)`,
        [
          component,
          pairs.map((p) => p.d),
          pairs.map((p) => p.r),
          pairs.map((p) => p.ok),
          input.validatedBy,
          input.validatedOn,
        ],
      );
    }
    await audit(tx, ctx, input ? "compatibility" : "compatibility.remove", component, {
      ...(input ?? {}),
    });
    return readSettings(tx);
  });
}
