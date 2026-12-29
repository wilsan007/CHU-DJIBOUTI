import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { requireOrderedLimits, type LimitValues } from "./clinical.ts";

/**
 * Seuils des constantes selon l'âge (P2-09). Une tranche sans validation est un brouillon, jamais appliqué.
 * Âges en jours, début compris et fin non comprise : [0, 28[ puis [28, 365[.
 */
export interface VitalAgeRange extends LimitValues {
  id: number;
  kind: string;
  ageMinDays: number;
  ageMaxDays: number;
  validated: boolean;
  validatedBy: string | null;
  validatedOn: string | null;
}
export interface VitalAgeInput extends LimitValues {
  ageMinDays: number;
  ageMaxDays: number;
  validatedBy?: string | undefined;
  validatedOn?: string | undefined;
}

interface Row {
  id: string;
  kind: string;
  age_min_days: number;
  age_max_days: number;
  hard_min: string;
  hard_max: string;
  warn_min: string;
  warn_max: string;
  validated_by: string | null;
  validated_on: string | null;
}
const COLUMNS = `id, kind, age_min_days, age_max_days, hard_min, hard_max, warn_min, warn_max, validated_by,
  validated_on::text as validated_on`;
const toRange = (r: Row): VitalAgeRange => ({
  id: Number(r.id),
  kind: r.kind,
  ageMinDays: r.age_min_days,
  ageMaxDays: r.age_max_days,
  hardMin: Number(r.hard_min),
  hardMax: Number(r.hard_max),
  warnMin: Number(r.warn_min),
  warnMax: Number(r.warn_max),
  validated: r.validated_on !== null,
  validatedBy: r.validated_by,
  validatedOn: r.validated_on,
});

export async function vitalAgeRanges(tx: Tx | Db, kind?: string): Promise<VitalAgeRange[]> {
  const res = await tx.query<Row>(
    `select ${COLUMNS} from catalog.vital_limits_by_age
      where $1::text is null or kind = $1 order by kind, age_min_days`,
    [kind ?? null],
  );
  return res.rows.map(toRange);
}

/** Verrouille la constante : deux personnes qui modifient ses tranches passent l'une après l'autre. */
async function lockKind(tx: Tx, kind: string): Promise<VitalAgeRange[]> {
  const res = await tx.query("select 1 from catalog.vital_limits where kind = $1 for update", [
    kind,
  ]);
  if (!res.rowCount) throw notFound(`Constante ${kind}`);
  return vitalAgeRanges(tx, kind);
}

const audit = (
  tx: Tx,
  ctx: RequestContext,
  kind: string,
  before: VitalAgeRange | null,
  after: VitalAgeRange | null,
): Promise<void> =>
  writeAudit(tx, ctx, {
    action: "catalog.vital-limits-age",
    entityType: "vital-limit",
    entityId: kind,
    detail: { before, after },
  });

/** Crée une tranche, ou remplace celle dont le numéro est donné. */
export async function saveVitalAgeRange(
  db: Db,
  ctx: RequestContext,
  kind: string,
  input: VitalAgeInput,
  id?: number,
): Promise<VitalAgeRange> {
  requireOrderedLimits(input);
  if (input.ageMinDays >= input.ageMaxDays)
    throw new DomainError("invalid_age_range", "La fin de la tranche doit suivre son début.", 400);
  return withTransaction(db, async (tx) => {
    const all = await lockKind(tx, kind);
    const before = id === undefined ? null : all.find((r) => r.id === id);
    if (before === undefined) throw notFound("Tranche d'âge");
    const clash = all.find(
      (r) => r.id !== id && r.ageMinDays < input.ageMaxDays && input.ageMinDays < r.ageMaxDays,
    );
    if (clash)
      throw new DomainError(
        "age_range_overlap",
        "Cette tranche d'âge en recouvre une autre, déjà enregistrée pour cette constante.",
        409,
        { ageMinDays: clash.ageMinDays, ageMaxDays: clash.ageMaxDays },
      );
    const values = [
      kind,
      input.ageMinDays,
      input.ageMaxDays,
      input.hardMin,
      input.hardMax,
      input.warnMin,
      input.warnMax,
      input.validatedBy ?? null,
      input.validatedOn ?? null,
    ];
    const res = await tx.query<Row>(
      before
        ? `update catalog.vital_limits_by_age
              set age_min_days = $2, age_max_days = $3, hard_min = $4, hard_max = $5, warn_min = $6, warn_max = $7,
                  validated_by = $8, validated_on = $9
            where kind = $1 and id = $10 returning ${COLUMNS}`
        : `insert into catalog.vital_limits_by_age
             (kind, age_min_days, age_max_days, hard_min, hard_max, warn_min, warn_max, validated_by, validated_on)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning ${COLUMNS}`,
      before ? [...values, before.id] : values,
    );
    const after = toRange(res.rows[0] as Row);
    await audit(tx, ctx, kind, before, after);
    return after;
  });
}

/** Retire une tranche : les seuils généraux reprennent pour cet âge. Le journal garde ses valeurs. */
export async function removeVitalAgeRange(
  db: Db,
  ctx: RequestContext,
  kind: string,
  id: number,
): Promise<void> {
  await withTransaction(db, async (tx) => {
    const before = (await lockKind(tx, kind)).find((r) => r.id === id);
    if (!before) throw notFound("Tranche d'âge");
    await tx.query("delete from catalog.vital_limits_by_age where id = $1", [id]);
    await audit(tx, ctx, kind, before, null);
  });
}
