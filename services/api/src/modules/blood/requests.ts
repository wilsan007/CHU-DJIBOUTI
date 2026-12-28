import type { RequestContext } from "../../audit/audit.ts";
import { nextNumber } from "../../common/numbering.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { requireDepartment } from "../catalog/service.ts";
import { stayPlaces, stayRef } from "../hospitalization/service.ts";
import {
  patientSummaries,
  relatedPatientIds,
  requireActivePatient,
} from "../identity/interface.ts";
import {
  auditRequest,
  auditUnit,
  detachUnit,
  event,
  eventsOf,
  lockRequest,
  lockUnit,
  requireClear,
  requireOn,
  type RequestRow,
  type UnitRow,
} from "./common.ts";
import { patientGroup } from "./patients.ts";
import type { CrossmatchInput, RequestInput } from "./schemas.ts";
import { crossmatchesOf, toUnit, transfusionsOf } from "./units.ts";

/** Demande d'un médecin, réservation, épreuve de compatibilité et délivrance. */

export async function createRequest(
  db: Db,
  ctx: RequestContext,
  patientId: string,
  input: RequestInput,
) {
  return withTransaction(db, async (tx) => {
    await requireOn(tx);
    const patient = await requireActivePatient(tx, patientId);
    await requireDepartment(tx, input.departmentCode);
    const product = await tx.query<{ active: boolean }>(
      "select active from blood.products where code = $1",
      [input.productCode],
    );
    if (!product.rows[0]) throw notFound(`Produit ${input.productCode}`);
    if (!product.rows[0].active)
      throw new DomainError("product_inactive", "Ce produit n'est plus utilisé.", 409);
    if (input.stayId) {
      const stay = await stayRef(tx, input.stayId);
      if (!(await relatedPatientIds(tx, patient.id)).includes(stay.patientId))
        throw new DomainError("stay_mismatch", "Ce séjour est celui d'un autre patient.", 409);
    }
    const vital = input.urgency === "vital";
    const res = await tx.query<RequestRow>(
      `insert into blood.requests (number, patient_id, stay_id, department_code, product_code, quantity, urgency, indication, needed_on,
         requested_by, requested_by_name, vital_reason, vital_by, vital_by_name, vital_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) returning *`,
      [
        await nextNumber(tx, "blood", "request", "DS"),
        patient.id,
        input.stayId ?? null,
        input.departmentCode,
        input.productCode,
        input.quantity,
        input.urgency,
        input.indication,
        input.neededOn ?? null,
        ctx.user.id,
        ctx.user.name,
        vital ? input.vitalReason : null,
        vital ? ctx.user.id : null,
        vital ? ctx.user.name : null,
        vital ? new Date() : null,
      ],
    );
    const row = res.rows[0] as RequestRow;
    await event(tx, ctx, { kind: "requested", requestId: row.id });
    if (vital)
      await event(tx, ctx, { kind: "vital_decided", requestId: row.id, note: row.vital_reason });
    await auditRequest(tx, ctx, vital ? "request.vital" : "request.create", row, {
      productCode: row.product_code,
      quantity: row.quantity,
    });
    return { id: row.id, number: row.number };
  });
}

/** L'état du patient s'aggrave : un médecin décide l'urgence vitale, avec sa raison. L'épreuve n'est alors plus attendue. */
export async function decideVital(db: Db, ctx: RequestContext, id: string, reason: string) {
  return withTransaction(db, async (tx) => {
    await requireOn(tx);
    const row = await lockRequest(tx, id);
    if (row.status !== "open") throw notOpen(row);
    if (row.urgency === "vital")
      throw new DomainError("already_vital", "Cette demande est déjà en urgence vitale.", 409);
    await tx.query(
      `update blood.requests set urgency = 'vital', vital_reason = $2, vital_by = $3, vital_by_name = $4, vital_at = now() where id = $1`,
      [id, reason, ctx.user.id, ctx.user.name],
    );
    await event(tx, ctx, { kind: "vital_decided", requestId: id, note: reason });
    await auditRequest(tx, ctx, "request.vital", row);
    return { status: "vital" };
  });
}

const notOpen = (row: RequestRow): DomainError =>
  row.status === "blocked"
    ? new DomainError(
        "request_blocked",
        "Cette demande est bloquée après une réaction ou une épreuve incompatible.",
        409,
      )
    : new DomainError("request_cancelled", "Cette demande est annulée.", 409);

export async function cancelRequest(db: Db, ctx: RequestContext, id: string, reason: string) {
  return withTransaction(db, async (tx) => {
    const row = await lockRequest(tx, id);
    if (row.status === "cancelled") throw notOpen(row);
    const units = await tx.query<UnitRow>(
      "select * from blood.units where request_id = $1 order by id for update",
      [id],
    );
    if (units.rows.some((u) => u.status === "issued"))
      throw new DomainError(
        "units_out",
        "Des poches de cette demande sont encore dans le service : enregistrez d'abord leur retour.",
        409,
      );
    // Une poche déjà transfusée reste attachée : la demande s'arrête là, son histoire demeure.
    for (const u of units.rows)
      if (u.status === "reserved") await detachUnit(tx, ctx, u, "available", "released", reason);
    await tx.query(
      "update blood.requests set status = 'cancelled', blocked_why = null, cancel_reason = $2 where id = $1",
      [id, reason],
    );
    await event(tx, ctx, { kind: "cancelled", requestId: id, note: reason });
    await auditRequest(tx, ctx, "request.cancel", row);
    return { status: "cancelled" };
  });
}

/**
 * Le patient est décédé : ses poches réservées retournent en stock et ses demandes encore à servir s'arrêtent. Une poche déjà
 * sortie reste notée « dans le service » jusqu'à son retour. Une demande bloquée le reste : son enquête n'est pas finie.
 */
export async function stopAtDeath(tx: Tx, ctx: RequestContext, patientIds: readonly string[]) {
  const why = "Décès du patient";
  const requests = await tx.query<RequestRow>(
    `select * from blood.requests where patient_id = any($1::uuid[]) and status <> 'cancelled' order by id for update`,
    [patientIds],
  );
  for (const row of requests.rows) {
    const units = await tx.query<UnitRow>(
      "select * from blood.units where request_id = $1 order by id for update",
      [row.id],
    );
    for (const u of units.rows)
      if (u.status === "reserved") await detachUnit(tx, ctx, u, "available", "released", why);
    const given = units.rows.filter((u) => u.status === "transfused").length;
    if (row.status !== "open" || given >= row.quantity) continue;
    await tx.query(
      "update blood.requests set status = 'cancelled', cancel_reason = $2 where id = $1",
      [row.id, why],
    );
    await event(tx, ctx, { kind: "cancelled", requestId: row.id, note: why });
    await auditRequest(tx, ctx, "request.cancel", row);
  }
}

/** Après l'enquête, le biologiste permet de nouveau de servir la demande. */
export async function unblockRequest(db: Db, ctx: RequestContext, id: string, reason: string) {
  return withTransaction(db, async (tx) => {
    const row = await lockRequest(tx, id);
    if (row.status !== "blocked")
      throw new DomainError("not_blocked", "Cette demande n'est pas bloquée.", 409);
    await tx.query("update blood.requests set status = 'open', blocked_why = null where id = $1", [
      id,
    ]);
    await event(tx, ctx, { kind: "unblocked", requestId: id, note: reason });
    await auditRequest(tx, ctx, "request.unblock", row);
    return { status: "open" };
  });
}

/* ------------------------------------------------------------------ poches de la demande */

export async function reserveUnit(db: Db, ctx: RequestContext, requestId: string, unitId: string) {
  return withTransaction(db, async (tx) => {
    const request = await lockRequest(tx, requestId);
    const unit = await lockUnit(tx, unitId);
    await requireClear(tx, unitId, requestId, "reserve");
    await tx.query("update blood.units set status = 'reserved', request_id = $2 where id = $1", [
      unitId,
      requestId,
    ]);
    await event(tx, ctx, { kind: "reserved", unitId, requestId });
    await auditUnit(tx, ctx, "unit.reserve", unit, { request: request.number }, request.patient_id);
    return { status: "reserved" };
  });
}

/** Poche verrouillée, et tenue par cette demande. */
async function ownUnit(tx: Tx, requestId: string, unitId: string) {
  const request = await lockRequest(tx, requestId);
  const unit = await lockUnit(tx, unitId);
  if (unit.request_id !== requestId)
    throw new DomainError(
      "unit_not_reserved",
      "Cette poche n'est pas réservée pour cette demande.",
      409,
    );
  return { request, unit };
}

export async function releaseUnit(
  db: Db,
  ctx: RequestContext,
  requestId: string,
  unitId: string,
  reason: string,
) {
  return withTransaction(db, async (tx) => {
    const { request, unit } = await ownUnit(tx, requestId, unitId);
    if (unit.status !== "reserved")
      throw new DomainError(
        "unit_already_out",
        "Cette poche est déjà sortie : enregistrez son retour.",
        409,
      );
    await detachUnit(tx, ctx, unit, "available", "released", reason);
    await auditUnit(tx, ctx, "unit.release", unit, { request: request.number }, request.patient_id);
    return { status: "available" };
  });
}

/** Résultat de l'épreuve, tel que le laboratoire l'a lu. Incompatible : la poche quitte la demande, ou la demande se bloque. */
export async function recordCrossmatch(
  db: Db,
  ctx: RequestContext,
  requestId: string,
  input: CrossmatchInput,
) {
  return withTransaction(db, async (tx) => {
    await requireOn(tx);
    const { request, unit } = await ownUnit(tx, requestId, input.unitId);
    const res = await tx.query<{ id: string }>(
      `insert into blood.crossmatches (request_id, unit_id, result, sample_ref, performed_at, recorded_by, recorded_by_name)
       values ($1, $2, $3, $4, $5, $6, $7) returning id`,
      [
        requestId,
        unit.id,
        input.result,
        input.sampleRef,
        input.performedAt,
        ctx.user.id,
        ctx.user.name,
      ],
    );
    await event(tx, ctx, { kind: `crossmatch_${input.result}`, unitId: unit.id, requestId });
    if (input.result === "incompatible") {
      if (unit.status === "reserved")
        await detachUnit(tx, ctx, unit, "available", "released", "Épreuve incompatible");
      else
        await event(tx, ctx, {
          kind: "blocked",
          requestId,
          note: `Épreuve incompatible : ${unit.number}`,
        });
    }
    const id = (res.rows[0] as { id: string }).id;
    await auditUnit(
      tx,
      ctx,
      "crossmatch",
      unit,
      { request: request.number, crossmatchId: id },
      request.patient_id,
    );
    return { id };
  });
}

export async function voidCrossmatch(db: Db, ctx: RequestContext, id: string, reason: string) {
  return withTransaction(db, async (tx) => {
    const at = await tx.query<{ request_id: string; unit_id: string }>(
      "select request_id, unit_id from blood.crossmatches where id = $1",
      [id],
    );
    if (!at.rows[0]) throw notFound("Épreuve");
    // Même ordre que la délivrance : une épreuve ne s'annule pas pendant que la poche sort sur sa foi.
    const request = await lockRequest(tx, at.rows[0].request_id);
    const unit = await lockUnit(tx, at.rows[0].unit_id);
    const done = await tx.query(
      `update blood.crossmatches set voided_at = now(), voided_by = $2, voided_by_name = $3, void_reason = $4
        where id = $1 and voided_at is null`,
      [id, ctx.user.id, ctx.user.name, reason],
    );
    if (!done.rowCount)
      throw new DomainError("already_voided", "Cette épreuve est déjà annulée.", 409);
    await event(tx, ctx, {
      kind: "crossmatch_voided",
      unitId: unit.id,
      requestId: request.id,
      note: reason,
    });
    await auditUnit(
      tx,
      ctx,
      "crossmatch.void",
      unit,
      { request: request.number },
      request.patient_id,
    );
    return { status: "voided" };
  });
}

/** Délivrance : la poche quitte la banque du sang, remise à une personne nommée. */
export async function issueUnit(
  db: Db,
  ctx: RequestContext,
  requestId: string,
  unitId: string,
  issuedTo: string,
) {
  return withTransaction(db, async (tx) => {
    const { request, unit } = await ownUnit(tx, requestId, unitId);
    await requireClear(tx, unitId, requestId, "issue");
    const res = await tx.query<{ bare: boolean }>(
      `update blood.units set status = 'issued', issued_by = $2, issued_by_name = $3, issued_to = $4 where id = $1
       returning issued_without_crossmatch as bare`,
      [unitId, ctx.user.id, ctx.user.name, issuedTo],
    );
    const bare = res.rows[0]?.bare === true;
    await event(tx, ctx, {
      kind: bare ? "issued_without_crossmatch" : "issued",
      unitId,
      requestId,
      note: bare ? `${issuedTo} — ${request.vital_reason ?? ""}` : issuedTo,
    });
    await auditUnit(
      tx,
      ctx,
      bare ? "unit.issue-vital" : "unit.issue",
      unit,
      { request: request.number },
      request.patient_id,
    );
    return { status: "issued", withoutCrossmatch: bare };
  });
}

/* ------------------------------------------------------------------ lire */

export async function requestRows(
  db: Db | Tx,
  f: { patientIds?: readonly string[]; id?: string; open?: boolean },
) {
  const res = await db.query<
    RequestRow & { reserved: number; issued: number; transfused: number; group_status: string }
  >(
    `select r.*, (select g.status from blood.patient_group(r.patient_id) g) as group_status,
       (select count(*)::int from blood.units u where u.request_id = r.id and u.status = 'reserved') as reserved,
       (select count(*)::int from blood.units u where u.request_id = r.id and u.status = 'issued') as issued,
       (select count(*)::int from blood.units u where u.request_id = r.id and u.status = 'transfused') as transfused
     from blood.requests r
     where ($1::uuid[] is null or r.patient_id = any($1)) and ($2::uuid is null or r.id = $2)
       and (not $3::boolean or (r.status <> 'cancelled' and (r.status = 'blocked' or r.quantity >
         (select count(*) from blood.units u where u.request_id = r.id and u.status = 'transfused'))))
     order by case when $1::uuid[] is null then array_position(array['vital', 'urgent', 'planned'], r.urgency) end,
              case when $1::uuid[] is null then r.requested_at end, r.requested_at desc limit 300`,
    [f.patientIds ?? null, f.id ?? null, f.open ?? false],
  );
  const people = await patientSummaries(
    db,
    res.rows.map((r) => r.patient_id),
  );
  const places = await stayPlaces(
    db,
    res.rows.flatMap((r) => (r.stay_id ? [r.stay_id] : [])),
  );
  return res.rows.map((r) => {
    const p = people.get(r.patient_id);
    const place = r.stay_id ? places.get(r.stay_id) : undefined;
    return {
      id: r.id,
      number: r.number,
      patient: p ? { id: p.id, name: p.name, identifier: p.identifier } : null,
      groupStatus: r.group_status,
      place: place?.inBed ? [place.ward, place.bedCode].filter(Boolean).join(" · ") : null,
      departmentCode: r.department_code,
      productCode: r.product_code,
      quantity: r.quantity,
      reserved: r.reserved,
      issued: r.issued,
      transfused: r.transfused,
      urgency: r.urgency,
      indication: r.indication,
      neededOn: r.needed_on,
      requestedBy: r.requested_by_name,
      requestedAt: r.requested_at.toISOString(),
      vitalReason: r.vital_reason,
      vitalBy: r.vital_by_name,
      vitalAt: r.vital_at?.toISOString() ?? null,
      status: r.status,
      blockedWhy: r.blocked_why,
      cancelReason: r.cancel_reason,
    };
  });
}

export async function requestDetail(db: Db, ctx: RequestContext, id: string) {
  const row = (await requestRows(db, { id }))[0];
  if (!row) throw notFound("Demande de sang");
  const units = await db.query<UnitRow & { why: { code: string; message: string } | null }>(
    `select u.*, case when u.status = 'reserved' then
        (select json_build_object('code', x.code, 'message', x.message) from blood.refusal(u.id, $1, 'issue') x) end as why
       from blood.units u where u.request_id = $1 order by u.number`,
    [id],
  );
  const crossmatches = await crossmatchesOf(db, "request_id", [id]);
  const patientId = row.patient?.id;
  await auditRequest(db, ctx, "request.read", {
    id,
    number: row.number,
    patient_id: patientId ?? "",
  });
  return {
    ...row,
    group: patientId
      ? await patientGroup(db, patientId)
      : { status: "none" as const, bloodGroup: null },
    units: units.rows.map((u) => ({ ...toUnit(u), why: u.why })),
    crossmatches,
    transfusions: await transfusionsOf(db, "request_id", [id]),
    events: (await eventsOf(db, "request_id", [id])).get(id) ?? [],
  };
}

/** Poches du produit que rien n'interdit de réserver, la plus proche de sa péremption d'abord ; et combien sont écartées, par raison. */
export async function candidates(db: Db, id: string) {
  const request = await db.query<{ product_code: string }>(
    "select product_code from blood.requests where id = $1",
    [id],
  );
  if (!request.rows[0]) throw notFound("Demande de sang");
  const res = await db.query<UnitRow & { code: string | null; message: string | null }>(
    `select u.*, x.code, x.message from blood.units u left join lateral blood.refusal(u.id, $1, 'reserve') x on true
      where u.status = 'available' and u.product_code = $2 order by u.expires_on, u.number limit 500`,
    [id, request.rows[0].product_code],
  );
  const excluded = new Map<string, { code: string; message: string; count: number }>();
  for (const r of res.rows)
    if (r.code)
      excluded.set(r.code, {
        code: r.code,
        message: r.message ?? r.code,
        count: (excluded.get(r.code)?.count ?? 0) + 1,
      });
  return {
    units: res.rows.filter((r) => !r.code).map(toUnit),
    excluded: [...excluded.values()],
  };
}
