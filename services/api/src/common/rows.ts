import type { RequestContext } from "../audit/audit.ts";
import type { Tx } from "../db.ts";

const snake = (key: string): string =>
  key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`).replace(/[^a-z0-9_]/g, "");
const camel = (key: string): string =>
  key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/**
 * Ligne ajoutée avec son auteur (`recorded_by`, `recorded_by_name`). `table` est une constante du code et les clés de
 * `values` viennent d'un schéma zod : jamais d'un nom envoyé par le navigateur.
 */
export async function insertRecord(
  tx: Tx,
  ctx: RequestContext,
  table: string,
  values: Record<string, unknown>,
): Promise<string> {
  const entries = Object.entries(values).filter(([, v]) => v !== undefined);
  const columns = [...entries.map(([k]) => snake(k)), "recorded_by", "recorded_by_name"];
  const res = await tx.query<{ id: string }>(
    `insert into ${table} (${columns.join(", ")})
     values (${columns.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
    [...entries.map(([, v]) => v), ctx.user.id, ctx.user.name],
  );
  return (res.rows[0] as { id: string }).id;
}

/** Ligne de la base pour le navigateur : noms en `camelCase`, dates en ISO, colonnes `numeric` en nombres. */
export function toJson(
  row: Record<string, unknown>,
  numeric: readonly string[] = [],
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).map(([k, v]) => [
      camel(k),
      v instanceof Date ? v.toISOString() : numeric.includes(k) && v !== null ? Number(v) : v,
    ]),
  );
}
