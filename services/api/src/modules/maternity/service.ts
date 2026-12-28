import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { groupBy } from "../../common/group.ts";
import { insertRecord, toJson } from "../../common/rows.ts";
import { localDate } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import {
  patientSummaries,
  relatedPatientIds,
  requireActivePatient,
  survivingPatient,
} from "../identity/interface.ts";
import { createNewbornIn } from "../identity/relations.ts";
import type {
  DeliveryInput,
  Details,
  EndInput,
  LabourInput,
  NewbornInput,
  PostnatalInput,
  RecordKind,
  VisitInput,
} from "./schemas.ts";

/** Tables dont une ligne peut être annulée avec un motif. Constantes du code : jamais un nom reçu du navigateur. */
const TABLES: Record<RecordKind, string> = {
  visits: "maternity.antenatal_visits",
  labour: "maternity.labour_records",
  postnatal: "maternity.postnatal_visits",
};
const NUMERIC = ["fundal_height_cm", "dilatation_cm", "temperature", "length_cm", "head_cm"];

interface PregnancyRow {
  id: string;
  patient_id: string;
  status: "ongoing" | "delivered" | "ended";
}

/** Verrouille la grossesse : deux personnes peuvent enregistrer l'accouchement en même temps. */
async function lock(
  tx: Tx,
  id: string,
  expected: PregnancyRow["status"] | null,
): Promise<PregnancyRow> {
  const res = await tx.query<PregnancyRow>(
    "select id, patient_id, status from maternity.pregnancies where id = $1 for update",
    [id],
  );
  const row = res.rows[0];
  if (!row) throw notFound("Grossesse");
  if (expected && row.status !== expected)
    throw expected === "ongoing"
      ? new DomainError("pregnancy_closed", "Cette grossesse n'est plus en cours.", 409)
      : new DomainError("not_delivered", "L'accouchement n'est pas encore enregistré.", 409);
  return row;
}

const audit = (
  tx: Tx,
  ctx: RequestContext,
  action: string,
  pregnancy: { id: string; patient_id: string },
  detail: Record<string, unknown> = {},
): Promise<void> =>
  // L'audit dit qui a fait quoi, jamais le contenu médical.
  writeAudit(tx, ctx, {
    action: `maternity.${action}`,
    entityType: "pregnancy",
    entityId: pregnancy.id,
    patientId: pregnancy.patient_id,
    detail,
  });

async function insertVersion(
  tx: Tx,
  ctx: RequestContext,
  pregnancyId: string,
  version: number,
  d: Details,
): Promise<void> {
  await tx.query(
    `insert into maternity.pregnancy_versions
       (pregnancy_id, version, last_period_on, due_on, gravidity, parity, blood_group, history, risks, recorded_by, recorded_by_name)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      pregnancyId,
      version,
      d.lastPeriodOn ?? null,
      d.dueOn ?? null,
      d.gravidity ?? null,
      d.parity ?? null,
      d.bloodGroup ?? null,
      d.history ?? null,
      d.risks ?? null,
      ctx.user.id,
      ctx.user.name,
    ],
  );
}

export async function openPregnancy(
  db: Db,
  ctx: RequestContext,
  patientId: string,
  details: Details,
): Promise<{ id: string }> {
  return withTransaction(db, async (tx) => {
    const patient = await requireActivePatient(tx, patientId);
    if (patient.sex === "male")
      throw new DomainError(
        "pregnancy_sex",
        "Ce dossier est celui d'un homme : vérifiez le patient choisi.",
        409,
      );
    // Une grossesse en cours peut être rattachée à un ancien dossier fusionné dans celui-ci.
    const ongoing = await tx.query(
      "select 1 from maternity.pregnancies where patient_id = any($1::uuid[]) and status = 'ongoing'",
      [await relatedPatientIds(tx, patientId)],
    );
    if (ongoing.rowCount)
      throw new DomainError("pregnancy_ongoing", "Une grossesse est déjà suivie.", 409);
    const res = await tx.query<PregnancyRow>(
      `insert into maternity.pregnancies (patient_id, opened_by, opened_by_name) values ($1, $2, $3)
         on conflict do nothing returning id, patient_id, status`,
      [patientId, ctx.user.id, ctx.user.name],
    );
    const row = res.rows[0];
    if (!row) throw new DomainError("pregnancy_ongoing", "Une grossesse est déjà suivie.", 409);
    await insertVersion(tx, ctx, row.id, 1, details);
    await audit(tx, ctx, "open", row);
    return { id: row.id };
  });
}

export async function updateDetails(
  db: Db,
  ctx: RequestContext,
  id: string,
  expectedVersion: number,
  details: Details,
): Promise<{ version: number }> {
  return withTransaction(db, async (tx) => {
    const row = await lock(tx, id, null);
    const last = await tx.query<{ v: number }>(
      "select max(version) as v from maternity.pregnancy_versions where pregnancy_id = $1",
      [id],
    );
    if (last.rows[0]?.v !== expectedVersion)
      throw new DomainError(
        "version_conflict",
        "Une autre personne a modifié ce dossier : relisez-le avant d'enregistrer.",
        409,
      );
    await insertVersion(tx, ctx, id, expectedVersion + 1, details);
    await audit(tx, ctx, "update", row, { version: expectedVersion + 1 });
    return { version: expectedVersion + 1 };
  });
}

export async function endPregnancy(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: EndInput,
): Promise<void> {
  await withTransaction(db, async (tx) => {
    const row = await lock(tx, id, "ongoing");
    await tx.query(
      "update maternity.pregnancies set status = 'ended', ended_on = $2, end_reason = $3, end_note = $4 where id = $1",
      [id, input.endedOn, input.reason, input.note ?? null],
    );
    await audit(tx, ctx, "end", row);
  });
}

async function addRecord(
  db: Db,
  ctx: RequestContext,
  id: string,
  kind: RecordKind,
  input: Record<string, unknown>,
): Promise<{ id: string }> {
  return withTransaction(db, async (tx) => {
    const row = await lock(tx, id, kind === "postnatal" ? "delivered" : "ongoing");
    if (kind === "postnatal") {
      const d = await tx.query<{ delivered_at: Date }>(
        "select delivered_at from maternity.deliveries where pregnancy_id = $1",
        [id],
      );
      const born = d.rows[0]?.delivered_at;
      if (born && (input.visitedOn as string) < localDate(born))
        throw new DomainError("before_delivery", "La visite précède l'accouchement.", 400);
    }
    const recordId = await insertRecord(tx, ctx, TABLES[kind], { pregnancyId: id, ...input });
    await audit(tx, ctx, `${kind}.add`, row, { recordId });
    return { id: recordId };
  });
}
export const addVisit = (db: Db, ctx: RequestContext, id: string, input: VisitInput) =>
  addRecord(db, ctx, id, "visits", input);
export const addLabour = (db: Db, ctx: RequestContext, id: string, input: LabourInput) =>
  addRecord(db, ctx, id, "labour", input);
export const addPostnatal = (db: Db, ctx: RequestContext, id: string, input: PostnatalInput) =>
  addRecord(db, ctx, id, "postnatal", input);

export async function voidRecord(
  db: Db,
  ctx: RequestContext,
  kind: RecordKind,
  recordId: string,
  reason: string,
): Promise<void> {
  await withTransaction(db, async (tx) => {
    const res = await tx.query<{ pregnancy_id: string }>(
      `update ${TABLES[kind]} set voided_at = now(), voided_by = $2, void_reason = $3
        where id = $1 and voided_at is null returning pregnancy_id`,
      [recordId, ctx.user.name ?? ctx.user.id, reason],
    );
    const row = res.rows[0];
    if (!row) throw notFound("Relevé");
    await audit(tx, ctx, `${kind}.void`, await lock(tx, row.pregnancy_id, null), { recordId });
  });
}

async function insertNewborn(
  tx: Tx,
  ctx: RequestContext,
  to: { deliveryId: string; motherId: string; bornOn: string; rank: number; several: boolean },
  input: NewbornInput,
): Promise<{ rank: number; patientId: string | null; identifier: string | null }> {
  // Un enfant mort-né n'a pas de dossier de patient actif : sa naissance reste dans le dossier de sa mère.
  const child =
    input.vitalStatus === "alive"
      ? await createNewbornIn(tx, ctx, {
          motherId: to.motherId,
          sex: input.sex === "undetermined" ? null : input.sex,
          birthDate: to.bornOn,
          rank: to.several ? to.rank : null,
        })
      : null;
  await insertRecord(tx, ctx, "maternity.newborns", {
    ...input,
    deliveryId: to.deliveryId,
    rank: to.rank,
    patientId: child?.id,
  });
  return { rank: to.rank, patientId: child?.id ?? null, identifier: child?.identifier ?? null };
}

/** Accouchement et naissances enregistrés ensemble : si un enfant est refusé, rien n'est enregistré. */
export async function recordDelivery(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: DeliveryInput,
) {
  return withTransaction(db, async (tx) => {
    const row = await lock(tx, id, "ongoing");
    const mother = await survivingPatient(tx, row.patient_id);
    const bornOn = localDate(new Date(input.deliveredAt));
    const last = await tx.query<{ last_period_on: string | null }>(
      "select last_period_on from maternity.pregnancy_versions where pregnancy_id = $1 order by version desc limit 1",
      [id],
    );
    const start = last.rows[0]?.last_period_on;
    if (start && bornOn <= start)
      throw new DomainError(
        "delivery_before_pregnancy",
        "L'accouchement précède les dernières règles déclarées : vérifiez les dates.",
        400,
      );
    const { newborns, ...delivery } = input;
    const deliveryId = await insertRecord(tx, ctx, "maternity.deliveries", {
      ...delivery,
      pregnancyId: id,
    });
    const children = [];
    for (const [i, n] of newborns.entries())
      children.push(
        await insertNewborn(
          tx,
          ctx,
          { deliveryId, motherId: mother.id, bornOn, rank: i + 1, several: newborns.length > 1 },
          n,
        ),
      );
    await tx.query("update maternity.pregnancies set status = 'delivered' where id = $1", [id]);
    await audit(tx, ctx, "delivery", row, { deliveryId, newborns: children.length });
    return { id: deliveryId, newborns: children };
  });
}

interface DeliveryRef {
  id: string;
  pregnancy_id: string;
  patient_id: string;
  delivered_at: Date;
}
async function deliveryRef(tx: Tx, deliveryId: string): Promise<DeliveryRef> {
  const res = await tx.query<DeliveryRef>(
    `select d.id, d.pregnancy_id, p.patient_id, d.delivered_at from maternity.deliveries d
       join maternity.pregnancies p on p.id = d.pregnancy_id where d.id = $1 for update of p`,
    [deliveryId],
  );
  if (!res.rows[0]) throw notFound("Accouchement");
  return res.rows[0];
}

/** Enfant oublié à la première saisie (jumeau). */
export async function addNewborn(
  db: Db,
  ctx: RequestContext,
  deliveryId: string,
  input: NewbornInput,
) {
  return withTransaction(db, async (tx) => {
    const d = await deliveryRef(tx, deliveryId);
    const n = await tx.query<{ n: number }>(
      "select coalesce(max(rank), 0)::int as n from maternity.newborns where delivery_id = $1",
      [deliveryId],
    );
    const rank = (n.rows[0]?.n ?? 0) + 1;
    if (rank > 9) throw new DomainError("too_many_newborns", "Neuf enfants au plus.", 409);
    const mother = await survivingPatient(tx, d.patient_id);
    const child = await insertNewborn(
      tx,
      ctx,
      { deliveryId, motherId: mother.id, bornOn: localDate(d.delivered_at), rank, several: true },
      input,
    );
    await audit(tx, ctx, "newborn", { id: d.pregnancy_id, patient_id: d.patient_id }, { rank });
    return child;
  });
}

export async function amendDelivery(
  db: Db,
  ctx: RequestContext,
  deliveryId: string,
  note: string,
): Promise<{ id: string }> {
  return withTransaction(db, async (tx) => {
    const d = await deliveryRef(tx, deliveryId);
    const id = await insertRecord(tx, ctx, "maternity.amendments", { deliveryId, note });
    await audit(tx, ctx, "amend", { id: d.pregnancy_id, patient_id: d.patient_id }, { deliveryId });
    return { id };
  });
}

type Json = Record<string, unknown>;
/** Toutes les grossesses d'une patiente, avec leur suivi complet. */
export async function patientPregnancies(db: Db, ctx: RequestContext, patientId: string) {
  return withTransaction(db, async (tx) => {
    const patient = await survivingPatient(tx, patientId);
    const ids = await relatedPatientIds(tx, patient.id);
    const rows = await tx.query<Json & { id: string }>(
      `select p.*, v.version, v.last_period_on, v.due_on, v.gravidity, v.parity, v.blood_group, v.history, v.risks,
              v.recorded_at as updated_at, v.recorded_by_name as updated_by_name
         from maternity.pregnancies p
         join lateral (select * from maternity.pregnancy_versions x where x.pregnancy_id = p.id
                        order by x.version desc limit 1) v on true
        where p.patient_id = any($1::uuid[]) order by p.opened_at desc`,
      [ids],
    );
    const pregnancyIds = rows.rows.map((r) => r.id);
    const byPregnancy = async (table: string, order: string) =>
      groupBy(
        (
          await tx.query<Json & { id: string; pregnancy_id: string }>(
            `select * from ${table} where pregnancy_id = any($1::uuid[]) order by ${order}, recorded_at`,
            [pregnancyIds],
          )
        ).rows,
        (r) => r.pregnancy_id,
      );
    const visits = await byPregnancy(TABLES.visits, "visited_on");
    const labour = await byPregnancy(TABLES.labour, "observed_at");
    const postnatal = await byPregnancy(TABLES.postnatal, "visited_on");
    const deliveries = await byPregnancy("maternity.deliveries", "delivered_at");
    const deliveryIds = [...deliveries.values()].flat().map((d) => d.id);
    const newborns = (
      await tx.query<Json & { delivery_id: string; patient_id: string | null }>(
        "select * from maternity.newborns where delivery_id = any($1::uuid[]) order by rank",
        [deliveryIds],
      )
    ).rows;
    const amendments = (
      await tx.query<Json & { delivery_id: string }>(
        "select * from maternity.amendments where delivery_id = any($1::uuid[]) order by recorded_at",
        [deliveryIds],
      )
    ).rows;
    const children = await patientSummaries(
      tx,
      newborns.flatMap((n) => (n.patient_id ? [n.patient_id] : [])),
    );
    await writeAudit(tx, ctx, {
      action: "maternity.read",
      entityType: "patient",
      entityId: patient.id,
      patientId: patient.id,
    });
    const json = (list: Json[] | undefined) => (list ?? []).map((r) => toJson(r, NUMERIC));
    return {
      patient,
      pregnancies: rows.rows.map((p) => {
        const d = deliveries.get(p.id)?.[0];
        return {
          ...toJson(p),
          visits: json(visits.get(p.id)),
          labour: json(labour.get(p.id)),
          postnatal: json(postnatal.get(p.id)),
          delivery: d
            ? {
                ...toJson(d),
                newborns: newborns
                  .filter((n) => n.delivery_id === d.id)
                  .map((n) => ({
                    ...toJson(n, NUMERIC),
                    patient: n.patient_id ? (children.get(n.patient_id) ?? null) : null,
                  })),
                amendments: json(amendments.filter((a) => a.delivery_id === d.id)),
              }
            : null,
        };
      }),
    };
  });
}

/** Femmes suivies : en travail d'abord, puis par date de prochain rendez-vous ; et accouchements récents. */
export async function worklist(db: Db) {
  const ongoing = await db.query<{
    id: string;
    patient_id: string;
    due_on: string | null;
    risks: boolean;
    next_visit_on: string | null;
    labour_at: Date | null;
  }>(
    `select p.id, p.patient_id, v.due_on, v.risks is not null as risks, n.next_visit_on, l.labour_at
       from maternity.pregnancies p
       join lateral (select due_on, risks from maternity.pregnancy_versions x where x.pregnancy_id = p.id
                      order by x.version desc limit 1) v on true
       left join lateral (select next_visit_on from maternity.antenatal_visits a
                           where a.pregnancy_id = p.id and a.voided_at is null
                           order by a.visited_on desc, a.recorded_at desc limit 1) n on true
       left join lateral (select max(observed_at) as labour_at from maternity.labour_records r
                           where r.pregnancy_id = p.id and r.voided_at is null) l on true
      where p.status = 'ongoing'
      order by l.labour_at desc nulls last, n.next_visit_on nulls last, p.opened_at desc limit 300`,
  );
  const delivered = await db.query<{ id: string; patient_id: string; delivered_at: Date }>(
    `select p.id, p.patient_id, d.delivered_at from maternity.deliveries d
       join maternity.pregnancies p on p.id = d.pregnancy_id
      where d.delivered_at >= now() - interval '42 days' order by d.delivered_at desc limit 100`,
  );
  const names = await patientSummaries(db, [
    ...ongoing.rows.map((r) => r.patient_id),
    ...delivered.rows.map((r) => r.patient_id),
  ]);
  const withPatient = (r: { patient_id: string }) => ({
    ...toJson(r as unknown as Json),
    patient: names.get(r.patient_id) ?? null,
  });
  // Une patiente décédée n'est plus attendue en consultation ; sa grossesse reste dans son dossier.
  const expected = ongoing.rows.filter((r) => !names.get(r.patient_id)?.deceasedAt);
  return { ongoing: expected.map(withPatient), delivered: delivered.rows.map(withPatient) };
}
