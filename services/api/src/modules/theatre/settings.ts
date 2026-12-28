import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";

export const PHASES = ["sign_in", "time_out", "sign_out"] as const;
export type Phase = (typeof PHASES)[number];

export interface RoomInput {
  code: string;
  labelFr: string;
  labelAr: string;
  active: boolean;
}
export async function listRooms(db: Db): Promise<RoomInput[]> {
  const res = await db.query<{
    code: string;
    label_fr: string;
    label_ar: string;
    active: boolean;
  }>("select code, label_fr, label_ar, active from theatre.rooms order by code");
  return res.rows.map((r) => ({
    code: r.code,
    labelFr: r.label_fr,
    labelAr: r.label_ar,
    active: r.active,
  }));
}
export async function saveRoom(db: Db, ctx: RequestContext, input: RoomInput) {
  return withTransaction(db, async (tx) => {
    if (!input.active) {
      const used = await tx.query(
        "select 1 from theatre.operations where room_code = $1 and status in ('scheduled', 'in_progress')",
        [input.code],
      );
      if (used.rowCount)
        throw new DomainError(
          "room_in_use",
          "Des interventions sont programmées dans cette salle : déplacez-les d'abord.",
          409,
        );
    }
    await tx.query(
      `insert into theatre.rooms (code, label_fr, label_ar, active) values ($1, $2, $3, $4)
       on conflict (code) do update set label_fr = excluded.label_fr, label_ar = excluded.label_ar, active = excluded.active`,
      [input.code, input.labelFr, input.labelAr, input.active],
    );
    await writeAudit(tx, ctx, {
      action: "theatre.room-save",
      entityType: "theatre_room",
      entityId: input.code,
      detail: { active: input.active },
    });
    return input;
  });
}

interface ItemRow {
  code: string;
  phase: Phase;
  position: number;
  label_fr: string;
  label_ar: string;
  active: boolean;
  validated_by: string | null;
  validated_on: string | null;
}
const toItem = (r: ItemRow) => ({
  code: r.code,
  phase: r.phase,
  position: r.position,
  labelFr: r.label_fr,
  labelAr: r.label_ar,
  active: r.active,
  validatedBy: r.validated_by,
  validatedOn: r.validated_on,
});
const ITEM =
  "select code, phase, position, label_fr, label_ar, active, validated_by, validated_on::text as validated_on from theatre.checklist_items";

export async function listChecklistItems(db: Db) {
  return (await db.query<ItemRow>(`${ITEM} order by phase, position, code`)).rows.map(toItem);
}
export async function activeItems(tx: Tx | Db, phase: Phase) {
  const res = await tx.query<ItemRow>(
    `${ITEM} where phase = $1 and active order by position, code`,
    [phase],
  );
  return res.rows.map(toItem);
}

export interface ItemInput {
  code: string;
  phase: Phase;
  position: number;
  labelFr: string;
  labelAr: string;
  active: boolean;
}
/** Un texte modifié perd sa validation : elle portait sur l'ancien texte. */
export async function saveChecklistItem(db: Db, ctx: RequestContext, input: ItemInput) {
  return withTransaction(db, async (tx) => {
    const res = await tx.query<ItemRow>(
      `insert into theatre.checklist_items as i (code, phase, position, label_fr, label_ar, active)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (code) do update set phase = excluded.phase, position = excluded.position,
         label_fr = excluded.label_fr, label_ar = excluded.label_ar, active = excluded.active,
         validated_by = case when (i.label_fr, i.label_ar) = (excluded.label_fr, excluded.label_ar) then i.validated_by end,
         validated_on = case when (i.label_fr, i.label_ar) = (excluded.label_fr, excluded.label_ar) then i.validated_on end
       returning code, phase, position, label_fr, label_ar, active, validated_by, validated_on::text as validated_on`,
      [input.code, input.phase, input.position, input.labelFr, input.labelAr, input.active],
    );
    await writeAudit(tx, ctx, {
      action: "theatre.checklist-item-save",
      entityType: "checklist_item",
      entityId: input.code,
    });
    return toItem(res.rows[0] as ItemRow);
  });
}
/** Validation de la liste par un responsable médical du CHU : son nom et la date, saisis par l'administrateur. */
export async function validateChecklist(
  db: Db,
  ctx: RequestContext,
  input: { validatedBy: string; validatedOn: string },
) {
  return withTransaction(db, async (tx) => {
    const res = await tx.query(
      "update theatre.checklist_items set validated_by = $1, validated_on = $2 where active",
      [input.validatedBy, input.validatedOn],
    );
    if (!res.rowCount) throw notFound("Liste de contrôle");
    await writeAudit(tx, ctx, {
      action: "theatre.checklist-validate",
      entityType: "checklist_item",
      detail: input,
    });
    return { validated: res.rowCount };
  });
}
