import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import type { Db, Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { isDeceased } from "../identity/interface.ts";
import { redCellsAllowed, type BloodGroup } from "./groups.ts";

/** Pièces communes de la banque du sang (P4-05). Les interdits sont écrits dans la base (`blood.refusal`, migration 0037). */

export interface UnitRow {
  id: string;
  number: string;
  donation_number: string;
  source: string;
  product_code: string;
  blood_group: BloodGroup;
  collected_on: string;
  expires_on: string;
  volume_ml: number | null;
  status: "quarantine" | "available" | "reserved" | "issued" | "transfused" | "discarded";
  request_id: string | null;
  received_by_name: string | null;
  received_at: Date;
  qualified_by_name: string | null;
  qualified_at: Date | null;
  label_locked: boolean;
  issued_by_name: string | null;
  issued_to: string | null;
  issued_at: Date | null;
  issued_without_crossmatch: boolean;
  discard_reason: string | null;
}
export interface RequestRow {
  id: string;
  number: string;
  patient_id: string;
  stay_id: string | null;
  department_code: string;
  product_code: string;
  quantity: number;
  urgency: "planned" | "urgent" | "vital";
  indication: string;
  needed_on: string | null;
  requested_by_name: string | null;
  requested_at: Date;
  vital_reason: string | null;
  vital_by_name: string | null;
  vital_at: Date | null;
  status: "open" | "blocked" | "cancelled";
  blocked_why: "reaction" | "crossmatch" | null;
  cancel_reason: string | null;
}

export async function lockUnit(tx: Tx, id: string): Promise<UnitRow> {
  const res = await tx.query<UnitRow>("select * from blood.units where id = $1 for update", [id]);
  if (!res.rows[0]) throw notFound("Poche");
  return res.rows[0];
}
/** Toujours la demande d'abord, puis la poche : deux personnes ne s'attendent jamais l'une l'autre. */
export async function lockRequest(tx: Tx, id: string): Promise<RequestRow> {
  const res = await tx.query<RequestRow>("select * from blood.requests where id = $1 for update", [
    id,
  ]);
  if (!res.rows[0]) throw notFound("Demande de sang");
  return res.rows[0];
}
/** Verrouille la poche avec la demande qui la tient (s'il y en a une). */
export async function lockUnitWithRequest(tx: Tx, id: string): Promise<UnitRow> {
  const at = await tx.query<{ request_id: string | null }>(
    "select request_id from blood.units where id = $1",
    [id],
  );
  if (at.rows[0]?.request_id) await lockRequest(tx, at.rows[0].request_id);
  return lockUnit(tx, id);
}

export async function requireOn(tx: Tx | Db): Promise<void> {
  const res = await tx.query<{ enabled: boolean }>("select enabled from blood.settings");
  if (!res.rows[0]?.enabled)
    throw new DomainError(
      "module_off",
      "La banque du sang n'est pas en service : le responsable de la transfusion doit d'abord la valider.",
      409,
    );
}

export type Step = "reserve" | "issue" | "transfuse";
interface Refusal {
  code: string;
  message: string;
}

/** Refuse si cette poche ne peut pas aller à ce patient. La base refait le même contrôle à l'enregistrement. */
export async function requireClear(
  tx: Tx,
  unitId: string,
  requestId: string,
  step: Step,
): Promise<void> {
  const res = await tx.query<Refusal>("select code, message from blood.refusal($1, $2, $3)", [
    unitId,
    requestId,
    step,
  ]);
  const why = res.rows[0];
  if (why) throw new DomainError(why.code, why.message, 409);
  const request = await tx.query<{ patient_id: string }>(
    "select patient_id from blood.requests where id = $1",
    [requestId],
  );
  if (request.rows[0] && (await isDeceased(tx, request.rows[0].patient_id)))
    throw new DomainError(
      "patient_deceased",
      "Le décès de ce patient est déclaré : aucune poche ne peut plus lui être donnée.",
      409,
    );
  // Second contrôle, indépendant de celui de la base : globules rouges et groupe confirmé.
  const pair = await tx.query<{ donor: BloodGroup; recipient: BloodGroup | null }>(
    `select u.blood_group as donor, g.blood_group as recipient
       from blood.units u join blood.products p on p.code = u.product_code cross join blood.requests r
       cross join lateral blood.patient_group(r.patient_id) g
      where u.id = $1 and r.id = $2 and p.component = 'red_cells'`,
    [unitId, requestId],
  );
  const { donor, recipient } = pair.rows[0] ?? {};
  if (donor && recipient && !redCellsAllowed(donor, recipient))
    throw new DomainError(
      "group_incompatible",
      "Le groupe de cette poche ne convient pas au groupe du patient.",
      409,
    );
}

/** Une ligne dans l'histoire de la poche et de la demande. Ne se modifie ni ne se supprime. */
export const event = (
  tx: Tx | Db,
  ctx: RequestContext,
  e: {
    kind: string;
    unitId?: string | null;
    requestId?: string | null;
    transfusionId?: string | null;
    note?: string | null | undefined;
  },
) =>
  tx.query(
    `insert into blood.events (unit_id, request_id, transfusion_id, kind, note, recorded_by, recorded_by_name)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [
      e.unitId ?? null,
      e.requestId ?? null,
      e.transfusionId ?? null,
      e.kind,
      e.note ?? null,
      ctx.user.id,
      ctx.user.name,
    ],
  );

export interface EventView {
  kind: string;
  note: string | null;
  by: string | null;
  at: string;
}
export async function eventsOf(
  tx: Tx | Db,
  column: "unit_id" | "request_id" | "transfusion_id",
  ids: readonly string[],
): Promise<Map<string, EventView[]>> {
  const res = await tx.query<{
    ref: string;
    kind: string;
    note: string | null;
    by: string | null;
    at: Date;
  }>(
    `select ${column} as ref, kind, note, coalesce(recorded_by_name, recorded_by) as by, recorded_at as at
       from blood.events where ${column} = any($1::uuid[]) order by id`,
    [ids],
  );
  const out = new Map<string, EventView[]>();
  for (const { ref, at, ...e } of res.rows)
    out.set(ref, [...(out.get(ref) ?? []), { ...e, at: at.toISOString() }]);
  return out;
}

export const auditUnit = (
  tx: Tx | Db,
  ctx: RequestContext,
  action: string,
  unit: Pick<UnitRow, "id" | "number">,
  detail: Record<string, unknown> = {},
  patientId: string | null = null,
) =>
  writeAudit(tx, ctx, {
    action: `blood.${action}`,
    entityType: "blood_unit",
    entityId: unit.id,
    patientId,
    detail: { number: unit.number, ...detail },
  });
export const auditRequest = (
  tx: Tx | Db,
  ctx: RequestContext,
  action: string,
  request: Pick<RequestRow, "id" | "number" | "patient_id">,
  detail: Record<string, unknown> = {},
) =>
  writeAudit(tx, ctx, {
    action: `blood.${action}`,
    entityType: "blood_request",
    entityId: request.id,
    patientId: request.patient_id,
    detail: { number: request.number, ...detail },
  });

/** Poche retirée de la demande qui la tenait : retour en stock, en quarantaine, ou élimination. */
export async function detachUnit(
  tx: Tx,
  ctx: RequestContext,
  unit: UnitRow,
  to: "available" | "quarantine" | "discarded",
  kind: string,
  note: string,
): Promise<void> {
  if (unit.status === "issued") {
    // Une première vérification au lit ne survit pas au départ de la poche.
    const pending = await tx.query<{ id: string }>(
      `update blood.transfusions set cancelled_at = now(), cancelled_by = $2, cancelled_by_name = $3, cancel_reason = $4
        where unit_id = $1 and started_at is null and cancelled_at is null returning id`,
      [unit.id, ctx.user.id, ctx.user.name, note],
    );
    for (const p of pending.rows)
      await event(tx, ctx, {
        kind: "check_cancelled",
        unitId: unit.id,
        requestId: unit.request_id,
        transfusionId: p.id,
        note,
      });
  }
  await tx.query(
    `update blood.units set status = $2, request_id = null, issued_at = null, issued_by = null, issued_by_name = null, issued_to = null,
       issued_without_crossmatch = false, discard_reason = $3 where id = $1`,
    [unit.id, to, to === "discarded" ? note : null],
  );
  await event(tx, ctx, { kind, unitId: unit.id, requestId: unit.request_id, note });
}
