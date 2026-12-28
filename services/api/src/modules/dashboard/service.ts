import type { RequestContext } from "../../audit/audit.ts";
import { writeAudit } from "../../audit/audit.ts";
import { LOCAL_OFFSET_HOURS } from "../../common/money.ts";
import { localDate, localDays } from "../../common/time.ts";
import type { Db } from "../../db.ts";
import { DomainError } from "../../errors.ts";
import { assetSummary } from "../assets/service.ts";
import { issuedWithoutCrossmatch } from "../blood/bedside.ts";
import { headcount } from "../staff/service.ts";
import { alerts } from "../stock/service.ts";

/**
 * Condition « cet horodatage tombe le jour local $1 » (Djibouti, UTC+3). Écrite en bornes sur la colonne brute, et non en
 * transformant la colonne : les index sur les dates restent utilisables.
 */
const DAY_START = (day: string): string =>
  `((${day})::timestamp - interval '${LOCAL_OFFSET_HOURS} hours') at time zone 'UTC'`;
const ON_DAY = (column: string): string =>
  `${column} >= ${DAY_START("$1::date")} and ${column} < ${DAY_START("$1::date + 1")}`;
/** Jour local de Djibouti d'un horodatage (pour regrouper par jour). */
const LOCAL_DAY = (column: string): string =>
  `((${column} at time zone 'UTC') + interval '${LOCAL_OFFSET_HOURS} hours')::date`;

const minutes = (v: number | null): number | null => (v === null ? null : Math.round(v * 10) / 10);

/** Demandes de laboratoire terminées, avec l'instant de leur dernière validation biologique. */
const LAB_COMPLETED = `select q.created_at, max(r.bio_at) as done
  from lab.requests q join lab.specimens s on s.request_id = q.id join lab.results r on r.specimen_id = s.id
 where q.status = 'completed' group by q.id`;

interface DashboardRow {
  admissions: number;
  closed: number;
  placed: number;
  released: number;
  emergency_unpaid: number;
  dispensations: number;
  lab_created: number;
  by_method: Record<string, { count: number; amount: number }>;
  credit_notes: { count: number; amount: number };
  shortfalls: number;
  total_beds: number;
  occupied_beds: number;
  bed_places: {
    ward: string;
    floor: number | null;
    room: string | null;
    total: number;
    occupied: number;
  }[];
  er_boxes: { code: string; labelFr: string; labelAr: string; occupied: boolean }[];
  er_present: number;
  admitted_today: number;
  discharged_today: number;
  waiting_now: number;
  avg_wait: number | null;
  waits: { department: string; called: number; avg: number | null }[];
  pending: number;
  oldest_pending: number | null;
  completed: number;
  avg_turnaround: number | null;
}

/**
 * Avoir qui rend de l'argent : sa facture d'origine avait été encaissée. L'annulation d'une facture jamais payée ne retire
 * rien aux recettes (même règle que `credited` dans le rapport de recettes).
 */
const REFUND = `kind = 'credit_note' and exists (select 1 from billing.payments p where p.invoice_id = invoices.credit_of)`;

/**
 * Tableau de bord de direction (F13-1) : uniquement des chiffres agrégés, jamais un dossier.
 * Chaque chiffre est calculé directement dans les tables sources, sans copie intermédiaire :
 * il est donc identique aux sources (un test le recompte indépendamment).
 * Une seule requête SQL pour l'essentiel : la base peut être distante, chaque aller-retour compte.
 */
export async function dashboard(db: Db, ctx: RequestContext, date?: string) {
  const day = date ?? localDate(new Date());
  const main = db.query<DashboardRow>(
    `select
       (select count(*) from billing.encounters where ${ON_DAY("opened_at")})::int as admissions,
       (select count(*) from clinical.consultations where status = 'closed' and ${ON_DAY("closed_at")})::int as closed,
       (select count(*) from orders.service_orders where ${ON_DAY("placed_at")})::int as placed,
       (select count(*) from orders.service_orders where ${ON_DAY("released_at")})::int as released,
       (select count(*) from orders.service_orders o join billing.invoices i on i.order_id = o.id and i.kind = 'invoice'
         where o.emergency and i.status = 'pending')::int as emergency_unpaid,
       (select count(*) from pharmacy.dispensations where ${ON_DAY("created_at")})::int as dispensations,
       (select count(*) from lab.requests where ${ON_DAY("created_at")})::int as lab_created,
       (select coalesce(json_object_agg(m.method, json_build_object('count', m.n, 'amount', m.amount) order by m.method), '{}')
          from (select method, count(*) as n, sum(amount) as amount from billing.payments
                 where ${ON_DAY("paid_at")} group by method) m) as by_method,
       (select json_build_object('count', count(*), 'amount', coalesce(sum(patient_amount), 0)) from billing.invoices
         where ${REFUND} and ${ON_DAY("issued_at")}) as credit_notes,
       (select count(*) from stock.shortfalls where resolved_at is null)::int as shortfalls,
       (select count(*) from hosp.beds where active)::int as total_beds,
       (select count(*) from hosp.stays where status in ('admitted', 'discharge_pending'))::int as occupied_beds,
       (select coalesce(json_agg(json_build_object('ward', p.ward, 'floor', p.floor, 'room', p.room,
                 'total', p.total, 'occupied', p.occupied) order by p.ward, p.floor nulls last, p.room), '[]')
          from (select b.ward, b.floor, b.room, count(*) filter (where b.active) as total, count(s.id) as occupied
                  from hosp.beds b
                  left join hosp.stays s on s.bed_code = b.code and s.status in ('admitted', 'discharge_pending')
                 where b.active or s.id is not null group by b.ward, b.floor, b.room) p) as bed_places,
       (select coalesce(json_agg(json_build_object('code', x.code, 'labelFr', x.label_fr, 'labelAr', x.label_ar,
                 'occupied', x.occupied) order by x.code), '[]')
          from (select b.code, b.label_fr, b.label_ar, b.active,
                       exists (select 1 from emergency.visits v where v.box_code = b.code and v.closed_at is null) as occupied
                  from emergency.boxes b) x where x.active or x.occupied) as er_boxes,
       (select count(*) from emergency.visits where closed_at is null)::int as er_present,
       (select count(*) from hosp.stays where ${ON_DAY("admitted_at")})::int as admitted_today,
       (select count(*) from hosp.stays where ${ON_DAY("exited_at")})::int as discharged_today,
       (select count(*) from appointments.queue_entries where queue_date = $1::date and status = 'waiting')::int as waiting_now,
       (select avg(extract(epoch from (called_at - arrived_at)) / 60) from appointments.queue_entries
         where queue_date = $1::date and called_at is not null)::float8 as avg_wait,
       (select coalesce(json_agg(json_build_object('department', w.department_code, 'called', w.n, 'avg', w.avg_min)
                 order by w.department_code), '[]')
          from (select department_code, count(*) as n, avg(extract(epoch from (called_at - arrived_at)) / 60) as avg_min
                  from appointments.queue_entries where queue_date = $1::date and called_at is not null
                 group by department_code) w) as waits,
       pending.n::int as pending, pending.oldest::float8 as oldest_pending,
       done.n::int as completed, done.avg_min::float8 as avg_turnaround
     from
       (select count(*) as n, max(extract(epoch from (now() - created_at)) / 60) as oldest
          from lab.requests where status in ('pending', 'in_progress')) pending,
       (select count(*) as n, avg(extract(epoch from (c.done - c.created_at)) / 60) as avg_min
          from (${LAB_COMPLETED}) c where ${ON_DAY("c.done")}) done`,
    [day],
  );
  // Indépendantes les unes des autres : lancées ensemble. La consultation reste tracée, sinon rien n'est rendu.
  const [res, stock, staff, assets, bloodVital] = await Promise.all([
    main,
    alerts(db),
    headcount(db, day),
    assetSummary(db),
    issuedWithoutCrossmatch(db, day),
    writeAudit(db, ctx, {
      action: "dashboard.read",
      entityType: "dashboard",
      detail: { date: day },
    }),
  ]);
  const r = res.rows[0] as DashboardRow;
  const collected = Object.values(r.by_method).reduce((n, m) => n + m.amount, 0);
  return {
    date: day,
    activity: {
      admissions: r.admissions,
      consultationsClosed: r.closed,
      ordersPlaced: r.placed,
      ordersReleased: r.released,
      emergencyUnpaid: r.emergency_unpaid,
      dispensations: r.dispensations,
      labRequestsCreated: r.lab_created,
    },
    revenue: {
      collected,
      byMethod: r.by_method,
      creditNotes: r.credit_notes,
      net: collected + r.credit_notes.amount,
    },
    stock: {
      belowThreshold: stock.belowThreshold.length,
      expiredLots: stock.expiry.filter((e) => e.status === "expired").length,
      expiringLots: stock.expiry.filter((e) => e.status === "expiring").length,
      openShortfalls: r.shortfalls,
    },
    staff,
    /** Biens durables, état du moment : des nombres par service. */
    assets,
    /** Poches de sang sorties ce jour-là sans épreuve de compatibilité, en urgence vitale. */
    blood: { issuedWithoutCrossmatch: bloodVital },
    hospitalization: {
      totalBeds: r.total_beds,
      occupiedBeds: r.occupied_beds,
      /** Les mêmes lits, par service, étage et chambre : des nombres, jamais un patient. */
      places: r.bed_places,
      admittedToday: r.admitted_today,
      dischargedToday: r.discharged_today,
    },
    /** Box de soins des urgences, à part des lits d'hospitalisation. État du moment, quelle que soit la date. */
    emergency: { boxes: r.er_boxes, patientsPresent: r.er_present },
    waiting: {
      waitingNow: r.waiting_now,
      averageWaitMinutes: minutes(r.avg_wait),
      byDepartment: r.waits.map((w) => ({
        department: w.department,
        called: w.called,
        averageWaitMinutes: minutes(w.avg),
      })),
    },
    results: {
      pendingRequests: r.pending,
      oldestPendingMinutes: minutes(r.oldest_pending),
      completedToday: r.completed,
      averageTurnaroundMinutes: minutes(r.avg_turnaround),
    },
  };
}

/**
 * Évolution jour par jour, avec les mêmes définitions que le tableau de bord : `days` jours finissant à `date`, du plus
 * ancien au plus récent, jours sans activité compris (zéros). Une seule requête, quel que soit le nombre de jours.
 */
export async function dashboardTrends(db: Db, ctx: RequestContext, date?: string, days = 14) {
  const to = date ?? localDate(new Date());
  const START = DAY_START("$1::date - ($2::int - 1)");
  const END = DAY_START("$1::date + 1");
  const during = (column: string): string => `${column} >= ${START} and ${column} < ${END}`;
  const [res] = await Promise.all([
    db.query<{
      date: string;
      admissions: number;
      closed: number;
      collected: number;
      credits: number;
      completed: number;
      avg_wait: number | null;
    }>(
      `with
         adm as (select ${LOCAL_DAY("opened_at")} as d, count(*) as n from billing.encounters
                  where ${during("opened_at")} group by 1),
         con as (select ${LOCAL_DAY("closed_at")} as d, count(*) as n from clinical.consultations
                  where status = 'closed' and ${during("closed_at")} group by 1),
         pay as (select ${LOCAL_DAY("paid_at")} as d, sum(amount) as n from billing.payments
                  where ${during("paid_at")} group by 1),
         cre as (select ${LOCAL_DAY("issued_at")} as d, sum(patient_amount) as n from billing.invoices
                  where ${REFUND} and ${during("issued_at")} group by 1),
         lab as (select ${LOCAL_DAY("c.done")} as d, count(*) as n from (${LAB_COMPLETED}) c
                  where ${during("c.done")} group by 1),
         att as (select queue_date as d, avg(extract(epoch from (called_at - arrived_at)) / 60) as n
                   from appointments.queue_entries
                  where queue_date between $1::date - ($2::int - 1) and $1::date and called_at is not null group by 1)
       select to_char(j.d, 'YYYY-MM-DD') as date,
              coalesce(adm.n, 0)::int as admissions, coalesce(con.n, 0)::int as closed,
              coalesce(pay.n, 0)::float8 as collected, coalesce(cre.n, 0)::float8 as credits,
              coalesce(lab.n, 0)::int as completed, att.n::float8 as avg_wait
         from (select $1::date - g as d from generate_series(0, $2::int - 1) g) j
         left join adm on adm.d = j.d left join con on con.d = j.d left join pay on pay.d = j.d
         left join cre on cre.d = j.d left join lab on lab.d = j.d left join att on att.d = j.d
        order by j.d`,
      [to, days],
    ),
    writeAudit(db, ctx, {
      action: "dashboard.trends",
      entityType: "dashboard",
      detail: { date: to, days },
    }),
  ]);
  const rows = res.rows.map((r) => ({
    date: r.date,
    admissions: r.admissions,
    consultationsClosed: r.closed,
    collected: r.collected,
    creditNotes: r.credits,
    net: r.collected + r.credits,
    labCompleted: r.completed,
    averageWaitMinutes: minutes(r.avg_wait),
  }));
  return { from: rows[0]?.date ?? to, to, days: rows };
}

export interface DepartmentStat {
  code: string;
  nameFr: string;
  nameAr: string;
  /** Consultations ouvertes dans la période, quel que soit leur état. */
  consultations: number;
  /** Tickets de prestation terminés dans la période (y compris urgences non payées). */
  actsCompleted: number;
  /** Délai moyen, en minutes, entre le paiement et la fin de l'acte ; nul si aucun acte payé. */
  avgPaymentToDoneMinutes: number | null;
}

/**
 * P9-08 : chiffres agrégés par service et par période. Aucun nom de patient, aucun dossier : uniquement des compteurs et
 * une moyenne. Un ticket d'urgence vitale non payé compte dans les actes terminés mais pas dans le délai (aucun paiement).
 */
export async function departmentStats(
  db: Db,
  ctx: RequestContext,
  query: { from?: string | undefined; to?: string | undefined } = {},
) {
  const to = query.to ?? localDate(new Date());
  const from = query.from ?? localDate(new Date(Date.now() - 29 * 86_400_000));
  const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
  if (span < 1)
    throw new DomainError("invalid_period", "La date de début doit précéder la date de fin.", 400);
  if (span > 366)
    throw new DomainError("invalid_period", "La période ne peut pas dépasser 366 jours.", 400);

  const [res] = await Promise.all([
    db.query<{
      code: string;
      name_fr: string;
      name_ar: string;
      consultations: number;
      acts_completed: number;
      avg_minutes: number | null;
    }>(
      `select d.code, d.name_fr, d.name_ar,
         (select count(*)
            from clinical.consultations c join billing.encounters e on e.id = c.encounter_id
           where e.department_code = d.code and ${localDays("c.opened_at", "$1", "$2")})::int as consultations,
         coalesce(t.acts_completed, 0)::int as acts_completed,
         t.avg_minutes
       from catalog.departments d
       left join lateral (
         select count(*) as acts_completed,
                round(avg(extract(epoch from (tk.completed_at - pay.paid_at)) / 60.0)::numeric, 1)::float8 as avg_minutes
           from orders.department_tickets tk
           left join lateral (
             select min(p.paid_at) as paid_at
               from billing.invoices i join billing.payments p on p.invoice_id = i.id
              where i.order_id = tk.order_id and i.kind = 'invoice'
           ) pay on true
          where tk.department_code = d.code and tk.status = 'completed'
            and ${localDays("tk.completed_at", "$1", "$2")}
       ) t on true
       where d.active
       order by d.code`,
      [from, to],
    ),
    writeAudit(db, ctx, {
      action: "dashboard.departments",
      entityType: "dashboard",
      detail: { from, to },
    }),
  ]);
  const departments: DepartmentStat[] = res.rows.map((r) => ({
    code: r.code,
    nameFr: r.name_fr,
    nameAr: r.name_ar,
    consultations: r.consultations,
    actsCompleted: r.acts_completed,
    avgPaymentToDoneMinutes: minutes(r.avg_minutes),
  }));
  return { from, to, departments };
}
