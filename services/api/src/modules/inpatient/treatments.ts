import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { groupBy } from "../../common/group.ts";
import { localDate, localToUtc } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { stayRef } from "../hospitalization/service.ts";
import { checkLines, type OverrideInput, type Route } from "../prescriptions/service.ts";
import { consumeForPatient } from "../stock/service.ts";

/** Service dont la réserve fournit les doses données au lit. */
const DEPARTMENT = "HOSP";

export type TreatmentInput = {
  times: string[];
  asNeeded: boolean;
  instructions?: string | undefined;
  startsAt?: string | undefined;
  endsAt?: string | undefined;
} & (
  | {
      kind: "medication";
      drugCode: string;
      dose: number;
      route: Route;
      overrides: OverrideInput[];
    }
  | { kind: "care"; label: string }
);

interface OrderRow {
  id: string;
  stay_id: string;
  patient_id: string;
  kind: "medication" | "care";
  drug_code: string | null;
  label: string;
  dose: string | null;
  route: Route | null;
  times: string[];
  as_needed: boolean;
  instructions: string | null;
  starts_at: Date;
  ends_at: Date | null;
  prescribed_by_name: string | null;
  prescribed_at: Date;
  overrides: { key: string; justification: string }[];
  stopped_at: Date | null;
  stop_reason: string | null;
}
const toOrder = (r: OrderRow) => ({
  id: r.id,
  kind: r.kind,
  drugCode: r.drug_code,
  label: r.label,
  dose: r.dose === null ? null : Number(r.dose),
  route: r.route,
  times: r.times,
  asNeeded: r.as_needed,
  instructions: r.instructions,
  startsAt: r.starts_at.toISOString(),
  endsAt: r.ends_at?.toISOString() ?? null,
  prescribedBy: r.prescribed_by_name,
  prescribedAt: r.prescribed_at.toISOString(),
  overrides: r.overrides,
  stoppedAt: r.stopped_at?.toISOString() ?? null,
  stopReason: r.stop_reason,
});
export type Treatment = ReturnType<typeof toOrder>;

interface AdminRow {
  id: string;
  order_id: string;
  scheduled_for: Date | null;
  outcome: "given" | "refused" | "withheld";
  dose_given: string | null;
  reason: string | null;
  given_at: Date;
  stock_missing: number;
  recorded_by_name: string | null;
}
const toAdministration = (r: AdminRow) => ({
  id: r.id,
  orderId: r.order_id,
  scheduledFor: r.scheduled_for?.toISOString() ?? null,
  outcome: r.outcome,
  doseGiven: r.dose_given === null ? null : Number(r.dose_given),
  reason: r.reason,
  givenAt: r.given_at.toISOString(),
  stockMissing: r.stock_missing,
  by: r.recorded_by_name,
});

const ordersOf = async (tx: Tx | Db, stayId: string): Promise<OrderRow[]> =>
  (
    await tx.query<OrderRow>(
      `select * from inpatient.treatment_orders where stay_id = $1
        order by (stopped_at is not null), prescribed_at desc`,
      [stayId],
    )
  ).rows;

/* ------------------------------------------------------------------ prescription */

export async function listTreatments(db: Db, ctx: RequestContext, stayId: string) {
  return withTransaction(db, async (tx) => {
    const stay = await stayRef(tx, stayId);
    await writeAudit(tx, ctx, {
      action: "inpatient.treatments-read",
      entityType: "stay",
      entityId: stayId,
      patientId: stay.patientId,
    });
    return (await ordersOf(tx, stayId)).map(toOrder);
  });
}

/** Alertes du nouveau médicament, confronté à ceux déjà en cours pendant ce séjour. */
async function alertsFor(
  tx: Tx | Db,
  patientId: string,
  active: OrderRow[],
  input: { drugCode: string; dose: number; route: Route },
) {
  const line = (drugCode: string) => ({
    drugCode,
    dose: input.dose,
    perDay: 1,
    days: 1,
    route: input.route,
  });
  // Un médicament retiré du catalogue depuis ne doit pas bloquer la prescription d'un autre.
  const known = await tx.query<{ code: string }>(
    "select code from stock.items where kind = 'drug' and active and code = any($1::text[])",
    [active.flatMap((o) => (o.drug_code ? [o.drug_code] : []))],
  );
  const others = known.rows.map((r) => r.code).filter((c) => c !== input.drugCode);
  const { alerts, drugs } = await checkLines(tx, patientId, [
    line(input.drugCode),
    ...others.map(line),
  ]);
  // Seules les alertes qui concernent le nouveau médicament demandent une justification.
  return {
    alerts: alerts.filter((a) => a.drugCode.split("+").includes(input.drugCode)),
    drug: drugs.get(input.drugCode),
  };
}

export async function prescribe(
  db: Db,
  ctx: RequestContext,
  stayId: string,
  input: TreatmentInput,
): Promise<Treatment> {
  return withTransaction(db, (tx) => prescribeIn(tx, ctx, stayId, input));
}

/** Même chose dans la transaction de l'appelant (ressaisie après une panne). */
export async function prescribeIn(
  tx: Tx,
  ctx: RequestContext,
  stayId: string,
  input: TreatmentInput,
): Promise<Treatment> {
  try {
    {
      const stay = await stayRef(tx, stayId);
      if (stay.status !== "admitted")
        throw new DomainError("stay_not_admitted", "Ce patient n'est pas hospitalisé.", 409);
      if (input.asNeeded === input.times.length > 0)
        throw new DomainError(
          "times_or_as_needed",
          "Indiquez des heures de prise, ou « si besoin », mais pas les deux.",
          400,
        );
      const startsAt = input.startsAt ? new Date(input.startsAt) : new Date();
      const endsAt = input.endsAt ? new Date(input.endsAt) : null;
      if (endsAt && endsAt <= startsAt)
        throw new DomainError("bad_dates", "La fin précède le début.", 400);
      let label = input.kind === "care" ? input.label : "";
      if (input.kind === "medication") {
        const active = (await ordersOf(tx, stayId)).filter((o) => !o.stopped_at);
        if (active.some((o) => o.drug_code === input.drugCode)) throw alreadyOrdered();
        const { alerts, drug } = await alertsFor(tx, stay.patientId, active, input);
        const given = new Set(input.overrides.map((o) => o.key));
        if ([...given].some((k) => !alerts.some((a) => a.key === k)))
          throw new DomainError(
            "unknown_override",
            "Une justification porte sur une alerte qui n'existe pas.",
            400,
          );
        const open = alerts.filter((a) => !given.has(a.key));
        if (open.length > 0)
          throw new DomainError(
            "alerts_require_justification",
            "Alerte bloquante : justifiez par écrit chaque alerte pour continuer, ou changez de médicament.",
            409,
            { alerts: open },
          );
        label = drug ? `${drug.dci} ${drug.strength} (${drug.form})` : input.drugCode;
      }
      const med = input.kind === "medication" ? input : null;
      const res = await tx.query<OrderRow>(
        `insert into inpatient.treatment_orders
           (stay_id, patient_id, kind, drug_code, label, dose, route, times, as_needed, instructions, starts_at, ends_at,
            prescribed_by, prescribed_by_name, overrides)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) returning *`,
        [
          stayId,
          stay.patientId,
          input.kind,
          med?.drugCode ?? null,
          label,
          med?.dose ?? null,
          med?.route ?? null,
          [...new Set(input.times)].sort(),
          input.asNeeded,
          input.instructions ?? null,
          startsAt,
          endsAt,
          ctx.user.id,
          ctx.user.name,
          JSON.stringify(med?.overrides ?? []),
        ],
      );
      const row = res.rows[0] as OrderRow;
      await writeAudit(tx, ctx, {
        action: "inpatient.prescribe",
        entityType: "stay",
        entityId: stayId,
        patientId: stay.patientId,
        detail: {
          orderId: row.id,
          kind: row.kind,
          drugCode: row.drug_code,
          overrides: med?.overrides.map((o) => o.key) ?? [],
        },
      });
      return toOrder(row);
    }
  } catch (error) {
    if ((error as { constraint?: string }).constraint === "treatment_orders_one_active_drug")
      throw alreadyOrdered();
    throw error;
  }
}
const alreadyOrdered = () =>
  new DomainError(
    "drug_already_ordered",
    "Ce médicament est déjà prescrit pendant ce séjour : arrêtez la prescription en cours pour changer la dose.",
    409,
  );

export async function stopTreatment(db: Db, ctx: RequestContext, orderId: string, reason: string) {
  return withTransaction(db, async (tx) => {
    const res = await tx.query<OrderRow>(
      `update inpatient.treatment_orders set stopped_at = now(), stopped_by = $2, stop_reason = $3
        where id = $1 and stopped_at is null returning *`,
      [orderId, ctx.user.id, reason],
    );
    const row = res.rows[0];
    if (!row) {
      const known = await tx.query("select 1 from inpatient.treatment_orders where id = $1", [
        orderId,
      ]);
      if (!known.rowCount) throw notFound("Prescription");
      throw new DomainError("already_stopped", "Cette prescription est déjà arrêtée.", 409);
    }
    await writeAudit(tx, ctx, {
      action: "inpatient.stop",
      entityType: "stay",
      entityId: row.stay_id,
      patientId: row.patient_id,
      detail: { orderId },
    });
    return toOrder(row);
  });
}

/** Sortie du patient : plus rien n'est à donner. */
export async function stopAllAtExit(tx: Tx, ctx: RequestContext, stayId: string): Promise<void> {
  await tx.query(
    `update inpatient.treatment_orders set stopped_at = now(), stopped_by = $2, stop_reason = 'sortie du patient'
      where stay_id = $1 and stopped_at is null`,
    [stayId, ctx.user.id],
  );
}

/* ------------------------------------------------------------------ administration */

/** Prises prévues d'une prescription pour un jour local. */
const dosesOn = (o: OrderRow, date: string): Date[] =>
  o.times
    .map((time) => localToUtc(date, time))
    .filter(
      (at) =>
        at >= o.starts_at && (!o.ends_at || at < o.ends_at) && (!o.stopped_at || at < o.stopped_at),
    );

/**
 * Prises prévues et faites entre deux instants (une journée au plus). Interface pour la feuille de réanimation, dont la
 * journée peut commencer à une autre heure que minuit.
 */
export async function dosesBetween(tx: Tx | Db, stayId: string, from: Date, to: Date) {
  const orders = await ordersOf(tx, stayId);
  const done = await tx.query<AdminRow>(
    `select a.* from inpatient.administrations a join inpatient.treatment_orders o on o.id = a.order_id
      where o.stay_id = $1 and coalesce(a.scheduled_for, a.given_at) >= $2 and coalesce(a.scheduled_for, a.given_at) < $3
      order by a.given_at`,
    [stayId, from, to],
  );
  const byOrder = groupBy(done.rows, (a) => a.order_id);
  const dates = [...new Set([localDate(from), localDate(new Date(to.getTime() - 1))])];
  const scheduled = orders.flatMap((o) => {
    const recorded = byOrder.get(o.id) ?? [];
    return dates
      .flatMap((date) => dosesOn(o, date))
      .filter((at) => at >= from && at < to)
      .map((at) => {
        const a = recorded.find((x) => x.scheduled_for?.getTime() === at.getTime());
        return {
          order: toOrder(o),
          scheduledFor: at.toISOString(),
          administration: a ? toAdministration(a) : null,
        };
      });
  });
  return {
    doses: scheduled.sort((a, b) => a.scheduledFor.localeCompare(b.scheduledFor)),
    asNeeded: orders
      .filter((o) => o.as_needed && (!o.stopped_at || (byOrder.get(o.id) ?? []).length > 0))
      .map((o) => ({
        order: toOrder(o),
        administrations: (byOrder.get(o.id) ?? []).map(toAdministration),
      })),
  };
}

export async function careRound(db: Db, ctx: RequestContext, stayId: string, date: string) {
  return withTransaction(db, async (tx) => {
    const stay = await stayRef(tx, stayId);
    const from = localToUtc(date, "00:00");
    const day = await dosesBetween(tx, stayId, from, new Date(from.getTime() + 86_400_000));
    await writeAudit(tx, ctx, {
      action: "inpatient.round-read",
      entityType: "stay",
      entityId: stayId,
      patientId: stay.patientId,
      detail: { date },
    });
    return { date, ...day };
  });
}

export interface AdministrationInput {
  scheduledFor?: string | undefined;
  outcome: "given" | "refused" | "withheld";
  doseGiven?: number | undefined;
  reason?: string | undefined;
  givenAt?: string | undefined;
}

/** Une dose donnée sort de la réserve du service, lot par lot ; si le stock manque, la pharmacie voit l'écart à régulariser. */
export async function administer(
  db: Db,
  ctx: RequestContext,
  orderId: string,
  input: AdministrationInput,
) {
  return withTransaction(db, (tx) => administerIn(tx, ctx, orderId, input));
}

/** Même chose dans la transaction de l'appelant (ressaisie après une panne). */
export async function administerIn(
  tx: Tx,
  ctx: RequestContext,
  orderId: string,
  input: AdministrationInput,
) {
  try {
    {
      const found = await tx.query<OrderRow>(
        "select * from inpatient.treatment_orders where id = $1 for share",
        [orderId],
      );
      const o = found.rows[0];
      if (!o) throw notFound("Prescription");
      const stay = await stayRef(tx, o.stay_id);
      if (stay.status !== "admitted" && stay.status !== "discharge_pending")
        throw new DomainError("stay_not_admitted", "Ce patient n'est plus hospitalisé.", 409);
      const givenAt = input.givenAt ? new Date(input.givenAt) : new Date();
      if (givenAt.getTime() > Date.now() + 5 * 60_000)
        throw new DomainError("observed_in_future", "L'heure du soin est dans le futur.", 400);
      if (stay.admittedAt && givenAt < stay.admittedAt)
        throw new DomainError(
          "observed_before_stay",
          "L'heure du soin précède l'entrée au lit.",
          400,
        );
      const scheduled = input.scheduledFor ? new Date(input.scheduledFor) : null;
      const stoppedBefore = o.stopped_at !== null && (scheduled ?? givenAt) >= o.stopped_at;
      if (stoppedBefore)
        throw new DomainError(
          "order_stopped",
          "Cette prescription a été arrêtée : ne donnez pas cette prise.",
          409,
        );
      if (
        scheduled
          ? !dosesOn(o, localDate(scheduled)).some((d) => d.getTime() === scheduled.getTime())
          : !o.as_needed || givenAt < o.starts_at || (o.ends_at !== null && givenAt >= o.ends_at)
      )
        throw new DomainError(
          "not_scheduled",
          "Cette prise n'est pas prévue par la prescription.",
          400,
        );
      const given = input.outcome === "given";
      const prescribed = o.dose === null ? null : Number(o.dose);
      const dose = given && prescribed !== null ? (input.doseGiven ?? prescribed) : null;
      if (dose !== null && dose !== prescribed && !input.reason)
        throw new DomainError(
          "dose_differs",
          "La dose donnée n'est pas la dose prescrite : écrivez le motif.",
          400,
        );
      if (!given && !input.reason)
        throw new DomainError("reason_required", "Écrivez pourquoi ce n'est pas fait.", 400);
      // Un demi-comprimé entame une unité : c'est une unité entière qui quitte la réserve.
      const units = dose === null ? 0 : Math.ceil(dose);
      const id = (await tx.query<{ id: string }>("select gen_random_uuid() as id")).rows[0] as {
        id: string;
      };
      const used =
        o.drug_code && units > 0
          ? await consumeForPatient(tx, ctx, {
              itemCode: o.drug_code,
              quantity: units,
              department: DEPARTMENT,
              patientId: o.patient_id,
              refType: "administration",
              refId: stay.number,
            })
          : null;
      const res = await tx.query<AdminRow>(
        `insert into inpatient.administrations
           (id, order_id, scheduled_for, outcome, dose_given, reason, given_at, stock_used, stock_missing, recorded_by, recorded_by_name)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning *`,
        [
          id.id,
          o.id,
          scheduled,
          input.outcome,
          dose,
          input.reason ?? null,
          givenAt,
          units - (used?.missing ?? 0),
          used?.missing ?? 0,
          ctx.user.id,
          ctx.user.name,
        ],
      );
      await writeAudit(tx, ctx, {
        action: "inpatient.administer",
        entityType: "stay",
        entityId: o.stay_id,
        patientId: o.patient_id,
        detail: { orderId: o.id, administrationId: id.id, outcome: input.outcome },
      });
      return toAdministration(res.rows[0] as AdminRow);
    }
  } catch (error) {
    if ((error as { constraint?: string }).constraint === "administrations_once_idx")
      throw new DomainError("already_recorded", "Cette prise est déjà enregistrée.", 409);
    throw error;
  }
}

/** Prises prévues depuis le début du jour et pas encore enregistrées, par séjour (tableau de la tournée). */
export async function pendingDoses(tx: Tx | Db, stayIds: string[], now = new Date()) {
  const orders = await tx.query<OrderRow>(
    "select * from inpatient.treatment_orders where stay_id = any($1::uuid[])",
    [stayIds],
  );
  const recorded = await tx.query<{ order_id: string; scheduled_for: Date }>(
    `select order_id, scheduled_for from inpatient.administrations
      where order_id = any($1::uuid[]) and scheduled_for >= $2`,
    [orders.rows.map((o) => o.id), localToUtc(localDate(now), "00:00")],
  );
  const done = new Set(recorded.rows.map((r) => `${r.order_id}|${r.scheduled_for.getTime()}`));
  const out = new Map<string, { active: number; waiting: number }>();
  for (const o of orders.rows) {
    const v = out.get(o.stay_id) ?? { active: 0, waiting: 0 };
    if (!o.stopped_at && (!o.ends_at || o.ends_at > now)) v.active += 1;
    v.waiting += dosesOn(o, localDate(now)).filter(
      (d) => d <= now && !done.has(`${o.id}|${d.getTime()}`),
    ).length;
    out.set(o.stay_id, v);
  }
  return out;
}

/** Interface pour la ressaisie après une panne : séjour d'une prescription. */
export async function orderStay(tx: Tx | Db, orderId: string): Promise<string> {
  const res = await tx.query<{ stay_id: string }>(
    "select stay_id from inpatient.treatment_orders where id = $1",
    [orderId],
  );
  const row = res.rows[0];
  if (!row) throw notFound("Prescription");
  return row.stay_id;
}

/**
 * Interface pour les fiches de secours : traitements en cours de ces séjours, prises à faire jusqu'à `until`, et prises du
 * jour qui ne sont pas enregistrées à cette heure (`late`). L'appelant trace la lecture.
 */
export async function paperTreatments(
  tx: Tx | Db,
  stayIds: readonly string[],
  now: Date,
  until: Date,
) {
  const orders = await tx.query<OrderRow>(
    `select * from inpatient.treatment_orders
      where stay_id = any($1::uuid[]) and stopped_at is null and (ends_at is null or ends_at > $2) order by label, id`,
    [stayIds, localToUtc(localDate(now), "00:00")],
  );
  const ids = orders.rows.map((o) => o.id);
  const recorded = await tx.query<{ order_id: string; scheduled_for: Date }>(
    `select order_id, scheduled_for from inpatient.administrations
      where order_id = any($1::uuid[]) and scheduled_for >= $2`,
    [ids, localToUtc(localDate(now), "00:00")],
  );
  const done = new Set(recorded.rows.map((r) => `${r.order_id}|${r.scheduled_for.getTime()}`));
  // La dernière prise réelle : sans elle, une dose « si besoin » pourrait être redonnée trop tôt.
  const last = await tx.query<{ order_id: string; given_at: Date }>(
    `select order_id, max(given_at) as given_at from inpatient.administrations
      where order_id = any($1::uuid[]) and outcome = 'given' group by order_id`,
    [ids],
  );
  const lastGiven = new Map(last.rows.map((r) => [r.order_id, r.given_at]));
  const days = [...new Set([localDate(now), localDate(until)])];
  return new Map(
    [...groupBy(orders.rows, (o) => o.stay_id)].map(([stayId, list]) => [
      stayId,
      {
        doses: list
          .flatMap((o) =>
            days
              .flatMap((d) => dosesOn(o, d))
              .filter((at) => at <= until && !done.has(`${o.id}|${at.getTime()}`))
              .map((at) => ({ order: toOrder(o), at, late: at <= now })),
          )
          .sort((a, b) => a.at.getTime() - b.at.getTime()),
        asNeeded: list
          .filter((o) => o.as_needed && (!o.ends_at || o.ends_at > now))
          .map((o) => ({ order: toOrder(o), lastGivenAt: lastGiven.get(o.id) ?? null })),
      },
    ]),
  );
}
