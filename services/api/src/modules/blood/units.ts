import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { patientSummaries } from "../identity/interface.ts";
import {
  auditUnit,
  detachUnit,
  event,
  eventsOf,
  lockUnit,
  lockUnitWithRequest,
  requireOn,
  type UnitRow,
} from "./common.ts";
import type { UnitInput } from "./schemas.ts";

/** Poches : réception, examens du don, sortie de quarantaine, retour, élimination, rappel d'un don, traçabilité. */

export const toUnit = (u: UnitRow) => ({
  id: u.id,
  number: u.number,
  donationNumber: u.donation_number,
  source: u.source,
  productCode: u.product_code,
  bloodGroup: u.blood_group,
  collectedOn: u.collected_on,
  expiresOn: u.expires_on,
  volumeMl: u.volume_ml,
  status: u.status,
  requestId: u.request_id,
  receivedBy: u.received_by_name,
  receivedAt: u.received_at.toISOString(),
  qualifiedBy: u.qualified_by_name,
  qualifiedAt: u.qualified_at?.toISOString() ?? null,
  labelLocked: u.label_locked,
  issuedBy: u.issued_by_name,
  issuedTo: u.issued_to,
  issuedAt: u.issued_at?.toISOString() ?? null,
  issuedWithoutCrossmatch: u.issued_without_crossmatch,
  discardReason: u.discard_reason,
});

const labelTaken = (error: unknown): unknown =>
  (error as { code?: string; constraint?: string }).code === "23505" &&
  (error as { constraint?: string }).constraint === "units_number_key"
    ? new DomainError(
        "unit_number_taken",
        "Une poche porte déjà ce numéro. Vérifiez l'étiquette.",
        409,
      )
    : error;

async function requireProduct(tx: Tx, code: string): Promise<void> {
  const res = await tx.query("select 1 from blood.products where code = $1", [code]);
  if (!res.rowCount) throw notFound(`Produit ${code}`);
}
const values = (i: UnitInput) => [
  i.number,
  i.donationNumber,
  i.source,
  i.productCode,
  i.bloodGroup,
  i.collectedOn,
  i.expiresOn,
  i.volumeMl ?? null,
];

export async function receiveUnit(db: Db, ctx: RequestContext, input: UnitInput) {
  return withTransaction(db, async (tx) => {
    await requireOn(tx);
    await requireProduct(tx, input.productCode);
    const res = await tx
      .query<UnitRow>(
        `insert into blood.units (number, donation_number, source, product_code, blood_group, collected_on, expires_on, volume_ml,
           received_by, received_by_name) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning *`,
        [...values(input), ctx.user.id, ctx.user.name],
      )
      .catch((e: unknown) => {
        throw labelTaken(e);
      });
    const unit = res.rows[0] as UnitRow;
    await event(tx, ctx, { kind: "received", unitId: unit.id });
    await auditUnit(tx, ctx, "unit.receive", unit, { donationNumber: unit.donation_number });
    return toUnit(unit);
  });
}

/** Faute de frappe à la réception : corrigible tant que la poche n'a jamais quitté la quarantaine. */
export async function correctUnit(db: Db, ctx: RequestContext, id: string, input: UnitInput) {
  return withTransaction(db, async (tx) => {
    await requireOn(tx);
    await requireProduct(tx, input.productCode);
    const before = await lockUnit(tx, id);
    if (before.status !== "quarantine" || before.label_locked)
      throw new DomainError(
        "label_locked",
        "L'étiquette d'une poche déjà qualifiée ne se corrige plus : éliminez la poche.",
        409,
      );
    const res = await tx
      .query<UnitRow>(
        `update blood.units set number = $1, donation_number = $2, source = $3, product_code = $4, blood_group = $5, collected_on = $6,
           expires_on = $7, volume_ml = $8 where id = $9 returning *`,
        [...values(input), id],
      )
      .catch((e: unknown) => {
        throw labelTaken(e);
      });
    const old = toUnit(before) as Record<string, unknown>;
    const now = toUnit(res.rows[0] as UnitRow) as Record<string, unknown>;
    const changed = Object.keys(input).filter((k) => old[k] !== now[k]);
    if (changed.length === 0)
      throw new DomainError("nothing_changed", "Rien n'a changé sur cette étiquette.", 409);
    await event(tx, ctx, {
      kind: "corrected",
      unitId: id,
      note: changed.map((k) => `${String(old[k] ?? "—")} → ${String(now[k] ?? "—")}`).join(" ; "),
    });
    await auditUnit(tx, ctx, "unit.correct", before, {
      before: Object.fromEntries(changed.map((k) => [k, old[k]])),
      after: Object.fromEntries(changed.map((k) => [k, now[k]])),
    });
    return now;
  });
}

/** Résultat d'un examen obligatoire : il vaut pour toutes les poches du don. */
export async function recordDonationTest(
  db: Db,
  ctx: RequestContext,
  input: { donationNumber: string; testCode: string; result: "compliant" | "non_compliant" },
) {
  return withTransaction(db, async (tx) => {
    await requireOn(tx);
    const units = await tx.query<{ id: string }>(
      "select id from blood.units where donation_number = $1 order by id",
      [input.donationNumber],
    );
    if (!units.rowCount) throw notFound("Don");
    const known = await tx.query("select 1 from blood.screening_tests where code = $1 and active", [
      input.testCode,
    ]);
    if (!known.rowCount) throw notFound("Examen");
    const live = await tx.query(
      "select 1 from blood.donation_tests where donation_number = $1 and test_code = $2 and voided_at is null",
      [input.donationNumber, input.testCode],
    );
    if (live.rowCount)
      throw new DomainError(
        "result_exists",
        "Ce don a déjà un résultat pour cet examen. Le biologiste peut l'annuler.",
        409,
      );
    const res = await tx.query<{ id: string }>(
      `insert into blood.donation_tests (donation_number, test_code, result, recorded_by, recorded_by_name)
       values ($1, $2, $3, $4, $5) returning id`,
      [input.donationNumber, input.testCode, input.result, ctx.user.id, ctx.user.name],
    );
    for (const u of units.rows)
      await event(tx, ctx, { kind: `test_${input.result}`, unitId: u.id, note: input.testCode });
    await writeAudit(tx, ctx, {
      action: "blood.donation-test",
      entityType: "blood_donation",
      entityId: input.donationNumber,
      detail: { testCode: input.testCode },
    });
    return { id: (res.rows[0] as { id: string }).id };
  });
}

export async function voidDonationTest(db: Db, ctx: RequestContext, id: string, reason: string) {
  return withTransaction(db, async (tx) => {
    const res = await tx.query<{
      donation_number: string;
      test_code: string;
      voided_at: Date | null;
    }>(
      "select donation_number, test_code, voided_at from blood.donation_tests where id = $1 for update",
      [id],
    );
    const row = res.rows[0];
    if (!row) throw notFound("Résultat");
    if (row.voided_at) throw new DomainError("already_voided", "Ce résultat est déjà annulé.", 409);
    await tx.query(
      `update blood.donation_tests set voided_at = now(), voided_by = $2, voided_by_name = $3, void_reason = $4 where id = $1`,
      [id, ctx.user.id, ctx.user.name, reason],
    );
    // Une poche déjà qualifiée sur ce résultat retourne en quarantaine.
    const units = await tx.query<UnitRow>(
      "select * from blood.units where donation_number = $1 order by id for update",
      [row.donation_number],
    );
    for (const u of units.rows) {
      await event(tx, ctx, {
        kind: "test_voided",
        unitId: u.id,
        note: `${row.test_code} : ${reason}`,
      });
      if (u.status === "available" || u.status === "reserved")
        await detachUnit(tx, ctx, u, "quarantine", "back_to_quarantine", reason);
    }
    await writeAudit(tx, ctx, {
      action: "blood.donation-test.void",
      entityType: "blood_donation",
      entityId: row.donation_number,
      detail: { testCode: row.test_code },
    });
    return { status: "voided" };
  });
}

/** Sortie de quarantaine : acte du biologiste. */
export async function qualifyUnit(db: Db, ctx: RequestContext, id: string) {
  return withTransaction(db, async (tx) => {
    const unit = await lockUnit(tx, id);
    const why = (
      await tx.query<{ code: string; message: string }>(
        "select code, message from blood.qualification_refusal($1)",
        [id],
      )
    ).rows[0];
    if (why) throw new DomainError(why.code, why.message, 409);
    const res = await tx.query<UnitRow>(
      "update blood.units set status = 'available', qualified_by = $2, qualified_by_name = $3 where id = $1 returning *",
      [id, ctx.user.id, ctx.user.name],
    );
    await event(tx, ctx, { kind: "qualified", unitId: id });
    await auditUnit(tx, ctx, "unit.qualify", unit);
    return toUnit(res.rows[0] as UnitRow);
  });
}

/** Élimination : permise à tout moment, même module éteint. Une poche transfusée ou déjà éliminée n'en fait plus partie. */
export async function discardUnit(db: Db, ctx: RequestContext, id: string, reason: string) {
  return withTransaction(db, async (tx) => {
    const unit = await lockUnitWithRequest(tx, id);
    if (unit.status === "transfused")
      throw new DomainError("unit_used", "Cette poche a déjà été utilisée.", 409);
    if (unit.status === "discarded")
      throw new DomainError("unit_discarded", "Cette poche a déjà été éliminée.", 409);
    await detachUnit(tx, ctx, unit, "discarded", "discarded", reason);
    await auditUnit(tx, ctx, "unit.discard", unit, { from: unit.status });
    return { status: "discarded" };
  });
}

/** Poche rendue par le service : elle repasse en quarantaine, si le délai validé n'est pas dépassé. */
export async function returnUnit(db: Db, ctx: RequestContext, id: string, reason: string) {
  return withTransaction(db, async (tx) => {
    const unit = await lockUnitWithRequest(tx, id);
    if (unit.status !== "issued")
      throw new DomainError("unit_not_issued", "Cette poche n'est pas sortie.", 409);
    await detachUnit(tx, ctx, unit, "quarantine", "returned", reason);
    await auditUnit(tx, ctx, "unit.return", unit);
    return { status: "quarantine" };
  });
}

const STATES: Record<string, string> = {
  quarantine: "u.status = 'quarantine'",
  stock: "u.status in ('available', 'reserved')",
  out: "u.status = 'issued'",
  closed: "u.status in ('transfused', 'discarded')",
};
export async function listUnits(db: Db, state: keyof typeof STATES | string) {
  const res = await db.query<
    UnitRow & {
      expired: boolean;
      recalled: boolean;
      why: { code: string; message: string } | null;
      tests: { id: string; testCode: string; result: string; by: string | null }[];
      request_number: string | null;
    }
  >(
    `select u.*, u.expires_on < blood.today() as expired, r.number as request_number,
       exists (select 1 from blood.recalls x where x.donation_number = u.donation_number and x.outcome is distinct from 'cleared') as recalled,
       case when u.status = 'quarantine' then
         (select json_build_object('code', q.code, 'message', q.message) from blood.qualification_refusal(u.id) q) end as why,
       coalesce((select json_agg(json_build_object('id', x.id, 'testCode', x.test_code, 'result', x.result, 'by', x.recorded_by_name)
                  order by x.test_code)
          from blood.donation_tests x where x.donation_number = u.donation_number and x.voided_at is null), '[]') as tests
     from blood.units u left join blood.requests r on r.id = u.request_id
     where ${STATES[state] ?? "false"} order by ${state === "closed" ? "u.received_at desc" : "u.expires_on, u.number"} limit 300`,
  );
  return res.rows.map((r) => ({
    ...toUnit(r),
    expired: r.expired,
    recalled: r.recalled,
    why: r.why,
    tests: r.tests,
    requestNumber: r.request_number,
  }));
}

/* ------------------------------------------------------------------ rappel d'un don */

export async function openRecall(
  db: Db,
  ctx: RequestContext,
  donationNumber: string,
  reason: string,
) {
  return withTransaction(db, async (tx) => {
    await tx.query("select pg_advisory_xact_lock(hashtextextended('blood:' || $1, 0))", [
      donationNumber,
    ]);
    const units = await tx.query<UnitRow>(
      "select * from blood.units where donation_number = $1 order by id for update",
      [donationNumber],
    );
    if (!units.rowCount) throw notFound("Don");
    const known = await tx.query(
      "select 1 from blood.recalls where donation_number = $1 and closed_at is null",
      [donationNumber],
    );
    if (known.rowCount) throw new DomainError("already_recalled", "Ce don est déjà rappelé.", 409);
    const res = await tx.query<{ id: string }>(
      `insert into blood.recalls (donation_number, reason, opened_by, opened_by_name) values ($1, $2, $3, $4) returning id`,
      [donationNumber, reason, ctx.user.id, ctx.user.name],
    );
    for (const u of units.rows) {
      if (u.status === "available" || u.status === "reserved")
        await detachUnit(tx, ctx, u, "quarantine", "recalled", reason);
      else
        await event(tx, ctx, {
          kind: "recalled",
          unitId: u.id,
          requestId: u.request_id,
          note: reason,
        });
    }
    const id = (res.rows[0] as { id: string }).id;
    await writeAudit(tx, ctx, {
      action: "blood.recall.open",
      entityType: "blood_donation",
      entityId: donationNumber,
      detail: { recallId: id, units: units.rows.map((u) => u.number) },
    });
    return { id };
  });
}

export async function closeRecall(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: { outcome: "cleared" | "destroyed"; note: string },
) {
  return withTransaction(db, async (tx) => {
    const row = (
      await tx.query<{ donation_number: string; closed_at: Date | null }>(
        "select donation_number, closed_at from blood.recalls where id = $1 for update",
        [id],
      )
    ).rows[0];
    if (!row) throw notFound("Rappel");
    if (row.closed_at) throw new DomainError("recall_closed", "Ce rappel est déjà clos.", 409);
    const units = await tx.query<UnitRow>(
      "select * from blood.units where donation_number = $1 order by id for update",
      [row.donation_number],
    );
    if (input.outcome === "destroyed") {
      if (units.rows.some((u) => u.status === "issued"))
        throw new DomainError(
          "units_out",
          "Des poches de ce don sont encore dans les services. Faites-les revenir d'abord.",
          409,
        );
      for (const u of units.rows)
        if (u.status === "quarantine")
          await detachUnit(tx, ctx, u, "discarded", "discarded", input.note);
    }
    for (const u of units.rows)
      await event(tx, ctx, { kind: `recall_${input.outcome}`, unitId: u.id, note: input.note });
    await tx.query(
      `update blood.recalls set outcome = $2, close_note = $3, closed_by = $4, closed_by_name = $5, closed_at = now() where id = $1`,
      [id, input.outcome, input.note, ctx.user.id, ctx.user.name],
    );
    await writeAudit(tx, ctx, {
      action: "blood.recall.close",
      entityType: "blood_donation",
      entityId: row.donation_number,
      detail: { recallId: id, outcome: input.outcome },
    });
    return { status: "closed" };
  });
}

/** Rappels, avec chaque poche du don et le patient qui l'a reçue ou l'attend : c'est lui qu'il faut retrouver. */
export async function listRecalls(db: Db, ctx: RequestContext) {
  const recalls = await db.query<{
    id: string;
    donation_number: string;
    reason: string;
    opened_by_name: string | null;
    opened_at: Date;
    outcome: string | null;
    close_note: string | null;
    closed_by_name: string | null;
    closed_at: Date | null;
  }>("select * from blood.recalls order by closed_at is not null, opened_at desc limit 100");
  const units = await db.query<UnitRow & { patient_id: string | null }>(
    `select u.*, r.patient_id from blood.units u left join blood.requests r on r.id = u.request_id
      where u.donation_number = any($1) order by u.number`,
    [recalls.rows.map((r) => r.donation_number)],
  );
  const ids = units.rows.flatMap((u) => (u.patient_id ? [u.patient_id] : []));
  const people = await patientSummaries(db, ids);
  for (const patientId of new Set(ids))
    await writeAudit(db, ctx, {
      action: "blood.recall.list",
      entityType: "patient",
      entityId: patientId,
      patientId,
    });
  return recalls.rows.map((r) => ({
    id: r.id,
    donationNumber: r.donation_number,
    reason: r.reason,
    openedBy: r.opened_by_name,
    openedAt: r.opened_at.toISOString(),
    outcome: r.outcome,
    closeNote: r.close_note,
    closedBy: r.closed_by_name,
    closedAt: r.closed_at?.toISOString() ?? null,
    units: units.rows
      .filter((u) => u.donation_number === r.donation_number)
      .map((u) => {
        const p = u.patient_id ? people.get(u.patient_id) : undefined;
        return {
          ...toUnit(u),
          patient: p ? { id: p.id, name: p.name, identifier: p.identifier } : null,
        };
      }),
  }));
}

/* ------------------------------------------------------------------ de la poche au patient */

/** Toute l'histoire d'une poche, ou de toutes les poches d'un don, jusqu'au patient. Lecture tracée. */
export async function traceUnits(db: Db, ctx: RequestContext, q: string) {
  const units = await db.query<
    UnitRow & { patient_id: string | null; request_number: string | null }
  >(
    `select u.*, r.patient_id, r.number as request_number from blood.units u left join blood.requests r on r.id = u.request_id
      where u.number = $1 or u.donation_number = $1 order by u.number`,
    [q],
  );
  if (!units.rowCount) throw notFound("Poche ou don");
  const ids = units.rows.map((u) => u.id);
  const [events, transfusions, crossmatches, tests] = [
    await eventsOf(db, "unit_id", ids),
    await transfusionsOf(db, "unit_id", ids),
    await crossmatchesOf(db, "unit_id", ids),
    await db.query<{
      id: string;
      donation_number: string;
      test_code: string;
      result: string;
      recorded_by_name: string | null;
      recorded_at: Date;
      void_reason: string | null;
    }>("select * from blood.donation_tests where donation_number = any($1) order by recorded_at", [
      units.rows.map((u) => u.donation_number),
    ]),
  ];
  const people = await patientSummaries(
    db,
    units.rows.flatMap((u) => (u.patient_id ? [u.patient_id] : [])),
  );
  const seen = new Set<string>();
  for (const u of units.rows) {
    const patientId = u.patient_id && (people.get(u.patient_id)?.id ?? u.patient_id);
    if (patientId && seen.has(patientId)) continue;
    if (patientId) seen.add(patientId);
    await auditUnit(db, ctx, "trace.read", u, {}, patientId || null);
  }
  return units.rows.map((u) => {
    const p = u.patient_id ? people.get(u.patient_id) : undefined;
    return {
      ...toUnit(u),
      requestNumber: u.request_number,
      patient: p ? { id: p.id, name: p.name, identifier: p.identifier } : null,
      tests: tests.rows
        .filter((x) => x.donation_number === u.donation_number)
        .map((x) => ({
          id: x.id,
          testCode: x.test_code,
          result: x.result,
          by: x.recorded_by_name,
          at: x.recorded_at.toISOString(),
          voidReason: x.void_reason,
        })),
      crossmatches: crossmatches.filter((x) => x.unitId === u.id),
      transfusions: transfusions.filter((x) => x.unitId === u.id),
      events: events.get(u.id) ?? [],
    };
  });
}

/* ------------------------------------------------------------------ lectures communes */

export async function crossmatchesOf(
  db: Db | Tx,
  column: "unit_id" | "request_id",
  ids: readonly string[],
) {
  const res = await db.query<{
    id: string;
    unit_id: string;
    request_id: string;
    request_number: string;
    result: "compatible" | "incompatible";
    sample_ref: string;
    performed_at: Date;
    recorded_by_name: string | null;
    void_reason: string | null;
  }>(
    `select x.*, r.number as request_number from blood.crossmatches x join blood.requests r on r.id = x.request_id
      where x.${column} = any($1::uuid[]) order by x.performed_at desc, x.recorded_at desc`,
    [ids],
  );
  return res.rows.map((x) => ({
    id: x.id,
    unitId: x.unit_id,
    requestId: x.request_id,
    requestNumber: x.request_number,
    result: x.result,
    sampleRef: x.sample_ref,
    performedAt: x.performed_at.toISOString(),
    by: x.recorded_by_name,
    voidReason: x.void_reason,
  }));
}

export async function transfusionsOf(
  db: Db | Tx,
  column: "unit_id" | "request_id" | "patient_id" | "id",
  ids: readonly string[],
) {
  const res = await db.query<{
    id: string;
    unit_id: string;
    request_id: string;
    patient_id: string;
    unit_number: string;
    product_code: string;
    blood_group: string;
    expires_on: string;
    verified_by: string;
    verified_by_name: string | null;
    verified_at: Date;
    second_verified_by_name: string | null;
    started_at: Date | null;
    ended_at: Date | null;
    ended_by_name: string | null;
    outcome: "complete" | "stopped" | null;
    observations: string | null;
    cancel_reason: string | null;
    reactions: {
      id: string;
      noticedAt: string;
      signs: string[];
      severity: string;
      description: string | null;
      immediateAction: string | null;
      incidentNumber: string;
      by: string | null;
    }[];
  }>(
    `select x.*, u.number as unit_number, u.product_code, u.blood_group, u.expires_on,
       coalesce((select json_agg(json_build_object('id', a.id, 'noticedAt', a.noticed_at, 'signs', a.signs, 'severity', a.severity,
           'description', a.description, 'immediateAction', a.immediate_action, 'incidentNumber', a.incident_number,
           'by', a.recorded_by_name) order by a.recorded_at) from blood.reactions a where a.transfusion_id = x.id), '[]') as reactions
     from blood.transfusions x join blood.units u on u.id = x.unit_id
     where x.${column} = any($1::uuid[]) order by x.verified_at desc`,
    [ids],
  );
  const notes = await eventsOf(
    db,
    "transfusion_id",
    res.rows.map((x) => x.id),
  );
  return res.rows.map((x) => ({
    id: x.id,
    unitId: x.unit_id,
    requestId: x.request_id,
    patientId: x.patient_id,
    unitNumber: x.unit_number,
    productCode: x.product_code,
    bloodGroup: x.blood_group,
    expiresOn: x.expires_on,
    verifiedById: x.verified_by,
    verifiedBy: x.verified_by_name,
    verifiedAt: x.verified_at.toISOString(),
    secondVerifiedBy: x.second_verified_by_name,
    startedAt: x.started_at?.toISOString() ?? null,
    endedAt: x.ended_at?.toISOString() ?? null,
    endedBy: x.ended_by_name,
    outcome: x.outcome,
    observations: x.observations,
    cancelReason: x.cancel_reason,
    reactions: x.reactions,
    notes: (notes.get(x.id) ?? []).filter((n) => n.kind === "note"),
  }));
}
