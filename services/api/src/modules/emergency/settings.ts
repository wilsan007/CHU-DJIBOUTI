import type { z } from "zod";
import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError } from "../../errors.ts";
import type { BoxSchema, LevelInput } from "./schemas.ts";

export interface TriageLevel {
  code: string;
  rank: number;
  labelFr: string;
  labelAr: string;
  targetMinutes: number | null;
  validatedBy: string | null;
  validatedOn: string | null;
  active: boolean;
}
export interface Box {
  code: string;
  labelFr: string;
  labelAr: string;
  active: boolean;
}

export async function listLevels(db: Db | Tx): Promise<TriageLevel[]> {
  const res = await db.query<TriageLevel>(
    `select code, rank, label_fr as "labelFr", label_ar as "labelAr", target_minutes as "targetMinutes",
            validated_by as "validatedBy", validated_on as "validatedOn", active
       from emergency.triage_levels order by active desc, rank, code`,
  );
  return res.rows;
}

export async function listBoxes(db: Db | Tx): Promise<Box[]> {
  const res = await db.query<Box>(
    `select code, label_fr as "labelFr", label_ar as "labelAr", active from emergency.boxes order by active desc, code`,
  );
  return res.rows;
}

export async function saveLevel(
  db: Db,
  ctx: RequestContext,
  code: string,
  input: LevelInput,
): Promise<void> {
  await withTransaction(db, async (tx) => {
    const same = await tx.query<{ code: string }>(
      "select code from emergency.triage_levels where rank = $1 and active and code <> $2",
      [input.rank, code],
    );
    if (input.active && same.rows[0])
      throw new DomainError(
        "rank_taken",
        `Le rang ${input.rank} est déjà celui du niveau ${same.rows[0].code}.`,
        409,
      );
    await tx.query(
      `insert into emergency.triage_levels (code, rank, label_fr, label_ar, target_minutes, validated_by, validated_on, active)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (code) do update set rank = excluded.rank, label_fr = excluded.label_fr, label_ar = excluded.label_ar,
         target_minutes = excluded.target_minutes, validated_by = excluded.validated_by,
         validated_on = excluded.validated_on, active = excluded.active`,
      [
        code,
        input.rank,
        input.labelFr,
        input.labelAr,
        input.targetMinutes,
        input.validatedBy,
        input.validatedOn,
        input.active,
      ],
    );
    await writeAudit(tx, ctx, {
      action: "emergency.level-save",
      entityType: "triage_level",
      entityId: code,
      detail: { ...input },
    });
  });
}

export async function saveBox(
  db: Db,
  ctx: RequestContext,
  code: string,
  input: z.infer<typeof BoxSchema>,
): Promise<void> {
  await withTransaction(db, async (tx) => {
    await tx.query("select 1 from emergency.boxes where code = $1 for update", [code]);
    if (!input.active) {
      const used = await tx.query(
        "select 1 from emergency.visits where box_code = $1 and closed_at is null",
        [code],
      );
      if (used.rowCount)
        throw new DomainError(
          "box_occupied",
          "Un patient est dans ce box : déplacez-le avant de fermer le box.",
          409,
        );
    }
    await tx.query(
      `insert into emergency.boxes (code, label_fr, label_ar, active) values ($1, $2, $3, $4)
       on conflict (code) do update set label_fr = excluded.label_fr, label_ar = excluded.label_ar, active = excluded.active`,
      [code, input.labelFr, input.labelAr, input.active],
    );
    await writeAudit(tx, ctx, {
      action: "emergency.box-save",
      entityType: "emergency_box",
      entityId: code,
      detail: { ...input },
    });
  });
}
