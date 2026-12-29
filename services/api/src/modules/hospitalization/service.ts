import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { can, canServeDepartment } from "../../auth/permissions.ts";
import { localDate } from "../../common/time.ts";
import { nextNumber } from "../../common/numbering.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { appendEvent } from "../../events/outbox.ts";
import { getEncounter, getInvoice, issueInvoice, unpaidInvoices } from "../billing/service.ts";
import { getActs, requirePayer } from "../catalog/service.ts";
import { careAllergies } from "../clinical/service.ts";
import {
  patientSummaries,
  requireActivePatient,
  survivingActivePatient,
} from "../identity/interface.ts";
import { consumeForAct } from "../stock/service.ts";
import {
  completeTicketIn,
  emergencyReleases,
  getOrder,
  orderStatuses,
  placeOrderIn,
  startTicketIn,
  ticketsOf,
} from "../orders/service.ts";

/** Acte de la nuitée au catalogue (code d'exemple de l'import du catalogue ; à confirmer, question Q24). */
export const NIGHT_ACT = "HOSP-1J";

const person = (ctx: RequestContext) => ({ userId: ctx.user.id, name: ctx.user.name });

/** Nombre de jours entre deux dates AAAA-MM-JJ. */
const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const addDays = (date: string, n: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Nuitées passées à une date de sortie : la première est dans le forfait payé d'avance ; une nuit de plus par jour
 * calendaire écoulé. Une sortie le jour même de l'entrée compte une nuit (le forfait).
 */
export function nightsSpent(admittedDate: string, exitDate: string): number {
  return Math.max(1, daysBetween(admittedDate, exitDate));
}

interface StayRow {
  id: string;
  number: string;
  patient_id: string;
  encounter_id: string;
  status: "awaiting_payment" | "admitted" | "discharge_pending" | "discharged" | "cancelled";
  initial_order_id: string;
  initial_order_number: string;
  requested_by: string;
  created_at: Date;
  bed_code: string | null;
  admitted_at: Date | null;
  nights: number | null;
  final_invoice_id: string | null;
  exited_at: Date | null;
  exit_unpaid_reason: string | null;
  discharge_ordered_at: Date | null;
  closed_by_death: string | null;
  status_before_death: "awaiting_payment" | "admitted" | "discharge_pending" | null;
  earlier_invoice_ids: string[];
}
const COLS = `id, number, patient_id, encounter_id, status, initial_order_id, initial_order_number, requested_by, created_at,
  bed_code, admitted_at, nights, final_invoice_id, exited_at, exit_unpaid_reason, discharge_ordered_at,
  closed_by_death, status_before_death, earlier_invoice_ids`;

const toStay = (r: StayRow) => ({
  id: r.id,
  number: r.number,
  patientId: r.patient_id,
  encounterId: r.encounter_id,
  status: r.status,
  initialOrderId: r.initial_order_id,
  initialOrderNumber: r.initial_order_number,
  requestedBy: r.requested_by,
  createdAt: r.created_at.toISOString(),
  bedCode: r.bed_code,
  admittedAt: r.admitted_at?.toISOString() ?? null,
  nights: r.nights,
  finalInvoiceId: r.final_invoice_id,
  dischargeOrderedAt: r.discharge_ordered_at?.toISOString() ?? null,
  exitedAt: r.exited_at?.toISOString() ?? null,
  exitUnpaidReason: r.exit_unpaid_reason,
  /** Séjour terminé par un décès : la sortie n'attend pas le règlement, la facture reste due. */
  endedByDeath: r.closed_by_death !== null,
});
export type Stay = ReturnType<typeof toStay>;

async function lockStay(tx: Tx, id: string): Promise<StayRow> {
  const res = await tx.query<StayRow>(`select ${COLS} from hosp.stays where id = $1 for update`, [
    id,
  ]);
  const row = res.rows[0];
  if (!row) throw notFound("Séjour");
  return row;
}

/* ------------------------------------------------------------------ lits */

export const BED_LEVELS = ["ward", "intermediate", "icu"] as const;
/** Niveau de soins d'un lit : service, surveillance continue, réanimation. */
export type BedLevel = (typeof BED_LEVELS)[number];

export async function listBeds(db: Db) {
  const res = await db.query<{
    code: string;
    ward: string;
    label: string;
    active: boolean;
    floor: number | null;
    room: string | null;
    level: BedLevel;
    stay_id: string | null;
    number: string | null;
    patient_id: string | null;
  }>(
    `select b.code, b.ward, b.label, b.active, b.floor, b.room, b.level, s.id as stay_id, s.number, s.patient_id
       from hosp.beds b left join hosp.stays s on s.bed_code = b.code and s.status in ('admitted', 'discharge_pending')
      order by b.ward, b.code`,
  );
  const people = await patientSummaries(
    db,
    res.rows.flatMap((r) => (r.patient_id ? [r.patient_id] : [])),
  );
  return res.rows.map((r) => ({
    code: r.code,
    ward: r.ward,
    label: r.label,
    active: r.active,
    floor: r.floor,
    room: r.room,
    level: r.level,
    occupied: r.stay_id !== null,
    stay: r.stay_id
      ? { id: r.stay_id, number: r.number, patient: people.get(r.patient_id as string) ?? null }
      : null,
  }));
}

export async function createBed(
  db: Db,
  ctx: RequestContext,
  input: {
    code: string;
    ward: string;
    label: string;
    floor?: number | null | undefined;
    room?: string | null | undefined;
    level?: BedLevel | undefined;
  },
) {
  return withTransaction(db, async (tx) => {
    const dup = await tx.query("select 1 from hosp.beds where code = $1", [input.code]);
    if (dup.rowCount) throw new DomainError("bed_exists", "Ce lit existe déjà.", 409);
    const bed = {
      code: input.code,
      ward: input.ward,
      label: input.label,
      floor: input.floor ?? null,
      room: input.room ?? null,
      level: input.level ?? "ward",
    };
    await tx.query(
      "insert into hosp.beds (code, ward, label, floor, room, level) values ($1, $2, $3, $4, $5, $6)",
      [bed.code, bed.ward, bed.label, bed.floor, bed.room, bed.level],
    );
    await writeAudit(tx, ctx, {
      action: "hosp.bed.create",
      entityType: "bed",
      entityId: input.code,
    });
    return { ...bed, active: true };
  });
}

/** Un lit occupé ne se désactive pas : le patient n'apparaîtrait plus nulle part à sa place. */
export async function updateBed(
  db: Db,
  ctx: RequestContext,
  code: string,
  input: {
    ward?: string | undefined;
    label?: string | undefined;
    active?: boolean | undefined;
    floor?: number | null | undefined;
    room?: string | null | undefined;
    level?: BedLevel | undefined;
  },
) {
  return withTransaction(db, async (tx) => {
    const res = await tx.query<{
      ward: string;
      label: string;
      active: boolean;
      floor: number | null;
      room: string | null;
      level: BedLevel;
    }>("select ward, label, active, floor, room, level from hosp.beds where code = $1 for update", [
      code,
    ]);
    const before = res.rows[0];
    if (!before) throw notFound(`Lit ${code}`);
    const next = {
      ward: input.ward ?? before.ward,
      label: input.label ?? before.label,
      active: input.active ?? before.active,
      // `null` efface la valeur ; absent, elle ne change pas.
      floor: input.floor === undefined ? before.floor : input.floor,
      room: input.room === undefined ? before.room : input.room,
      level: input.level ?? before.level,
    };
    const leveled = next.level !== before.level;
    if ((before.active && !next.active) || leveled) {
      const taken = await tx.query(
        "select 1 from hosp.stays where bed_code = $1 and status in ('admitted', 'discharge_pending')",
        [code],
      );
      // Reclasser un lit occupé ferait entrer le patient en réanimation, ou l'en ferait sortir, sans qu'il ait bougé.
      if (taken.rowCount)
        throw leveled
          ? new DomainError(
              "bed_level_occupied",
              "Ce lit est occupé : son niveau de soins se change quand il est libre.",
              409,
            )
          : new DomainError(
              "bed_occupied",
              "Ce lit est occupé : attendez la sortie du patient pour le désactiver.",
              409,
            );
    }
    await tx.query(
      "update hosp.beds set ward = $2, label = $3, active = $4, floor = $5, room = $6, level = $7 where code = $1",
      [code, next.ward, next.label, next.active, next.floor, next.room, next.level],
    );
    await writeAudit(tx, ctx, {
      action: "hosp.bed.update",
      entityType: "bed",
      entityId: code,
      detail: { before, after: next },
    });
    return { code, ...next };
  });
}

/* ------------------------------------------------------------------ séjour : forfait initial */

export interface CreateStayInput {
  patientId: string;
  encounterId: string;
  /** Forfait initial : la nuitée (une seule) et l'acte initial éventuel. */
  items: { actCode: string; quantity: number }[];
  note?: string | undefined;
  /** Urgence vitale (médecin seul) : le ticket part sans attendre la caisse ; à régulariser avant la sortie. */
  emergency?: { justification: string } | undefined;
}

/**
 * Le médecin décide l'hospitalisation. Le forfait initial (première nuit et acte initial) est une demande payée
 * à la caisse d'abord, avec ou sans remise : l'entrée au lit n'est possible qu'ensuite (règle de la caisse).
 */
export async function createStay(db: Db, ctx: RequestContext, input: CreateStayInput) {
  return withTransaction(db, (tx) => createStayIn(tx, ctx, input));
}

/** Même chose dans la transaction de l'appelant (décision prise aux urgences). */
export async function createStayIn(tx: Tx, ctx: RequestContext, input: CreateStayInput) {
  {
    const night = input.items.filter((i) => i.actCode === NIGHT_ACT);
    if (night.length !== 1 || night[0]?.quantity !== 1)
      throw new DomainError(
        "first_night_required",
        `Le forfait initial comprend exactement une nuitée (acte ${NIGHT_ACT}) : les nuits suivantes se facturent à la sortie.`,
        400,
      );
    const patient = await requireActivePatient(tx, input.patientId);
    // Un séjour dont le forfait a été annulé à la caisse (avoir) n'aura jamais lieu : il ne bloque plus le patient.
    const abandoned = await tx.query<{ id: string }>(
      `update hosp.stays s set status = 'cancelled' from orders.service_orders o
        where o.id = s.initial_order_id and o.status = 'cancelled'
          and s.patient_id = $1 and s.status = 'awaiting_payment' returning s.id`,
      [patient.id],
    );
    for (const { id } of abandoned.rows)
      await writeAudit(tx, ctx, {
        action: "stay.cancel",
        entityType: "stay",
        entityId: id,
        patientId: patient.id,
        detail: { reason: "forfait initial annulé par un avoir" },
      });
    const open = await tx.query(
      "select 1 from hosp.stays where patient_id = $1 and status in ('awaiting_payment', 'admitted', 'discharge_pending')",
      [patient.id],
    );
    if (open.rowCount)
      throw new DomainError("stay_already_open", "Ce patient a déjà un séjour en cours.", 409);
    const order = await placeOrderIn(tx, ctx, {
      patientId: patient.id,
      encounterId: input.encounterId,
      items: input.items,
      ...(input.note ? { note: input.note } : {}),
      ...(input.emergency ? { emergency: input.emergency } : {}),
    });
    const number = await nextNumber(tx, "hosp", "stay", "H");
    const created = await tx.query<StayRow>(
      `insert into hosp.stays (number, patient_id, encounter_id, initial_order_id, initial_order_number, requested_by, requested_by_name)
       values ($1, $2, $3, $4, $5, $6, $7) returning ${COLS}`,
      [number, patient.id, input.encounterId, order.id, order.number, ctx.user.id, ctx.user.name],
    );
    const stay = created.rows[0] as StayRow;
    await tx.query(
      "insert into hosp.stay_orders (stay_id, order_id, order_number, kind, placed_by) values ($1, $2, $3, 'initial', $4)",
      [stay.id, order.id, order.number, ctx.user.id],
    );
    await writeAudit(tx, ctx, {
      action: "stay.create",
      entityType: "stay",
      entityId: stay.id,
      patientId: patient.id,
      detail: { number, orderNumber: order.number },
    });
    return { ...toStay(stay), order };
  }
}

/** Séjour demandé par erreur : annulé tant que le patient n'est pas au lit et qu'aucun service n'a commencé. */
export async function cancelStayIn(
  tx: Tx,
  ctx: RequestContext,
  stayId: string,
  reason: string,
): Promise<void> {
  const stay = await lockStay(tx, stayId);
  if (stay.status === "cancelled") return;
  const started = (await ticketsOf(tx, stay.initial_order_id)).some(
    (t) => t.status === "in_progress" || t.status === "completed",
  );
  if (stay.status !== "awaiting_payment" || started)
    throw new DomainError(
      "stay_started",
      "Le séjour a déjà commencé : il se termine par une sortie, pas par une annulation.",
      409,
    );
  await tx.query("update hosp.stays set status = 'cancelled' where id = $1", [stayId]);
  await writeAudit(tx, ctx, {
    action: "stay.cancel",
    entityType: "stay",
    entityId: stayId,
    patientId: stay.patient_id,
    detail: { number: stay.number, reason },
  });
}

/** Entrée au lit : possible seulement quand la caisse a validé le forfait initial et que le ticket est libéré. */
export async function admitToBed(db: Db, ctx: RequestContext, stayId: string, bedCode: string) {
  return withTransaction(db, (tx) => admitToBedIn(tx, ctx, stayId, bedCode));
}

/**
 * Même chose dans la transaction de l'appelant. `admittedAt` : heure réelle d'une entrée faite pendant une panne ; les nuits
 * et les soins se comptent à partir d'elle. L'appelant contrôle que cette heure tombe dans la panne déclarée.
 */
export async function admitToBedIn(
  tx: Tx,
  ctx: RequestContext,
  stayId: string,
  bedCode: string,
  admittedAt = new Date(),
) {
  {
    const stay = await lockStay(tx, stayId);
    if (stay.status !== "awaiting_payment")
      throw new DomainError(
        "not_awaiting_admission",
        "Ce séjour n'attend pas d'entrée au lit.",
        409,
      );
    await survivingActivePatient(tx, stay.patient_id);
    const order = await getOrder(tx as unknown as Db, stay.initial_order_id);
    if (order.status === "awaiting_payment" || order.status === "cancelled")
      throw new DomainError(
        "payment_required",
        "Le forfait initial n'est pas encore payé à la caisse : entrée impossible.",
        409,
      );
    const ticket = (await ticketsOf(tx, stay.initial_order_id)).find(
      (t) => t.departmentCode === "HOSP",
    );
    if (!ticket)
      throw new DomainError(
        "ticket_required",
        "Aucun ticket d'hospitalisation libéré par la caisse.",
        409,
      );
    const bed = await tx.query<{ active: boolean; level: BedLevel }>(
      // Verrou partagé : le lit ne peut pas être désactivé ni reclassé pendant l'entrée du patient.
      "select active, level from hosp.beds where code = $1 for share",
      [bedCode],
    );
    if (!bed.rows[0]?.active) throw new DomainError("unknown_bed", "Lit inconnu ou inactif.", 400);
    const taken = await tx.query(
      "select 1 from hosp.stays where bed_code = $1 and status in ('admitted', 'discharge_pending')",
      [bedCode],
    );
    if (taken.rowCount) throw new DomainError("bed_occupied", "Ce lit est déjà occupé.", 409);
    if (ticket.status === "sent") await startTicketIn(tx, ctx, ticket.id);
    await tx.query(
      "update hosp.stays set status = 'admitted', bed_code = $2, admitted_at = $5, admitted_by = $3, admitted_level = $4 where id = $1",
      [stayId, bedCode, ctx.user.id, bed.rows[0].level, admittedAt],
    );
    await writeAudit(tx, ctx, {
      action: "stay.admit",
      entityType: "stay",
      entityId: stayId,
      patientId: stay.patient_id,
      detail: {
        number: stay.number,
        bed: bedCode,
        ticket: ticket.code,
        level: bed.rows[0].level,
      },
    });
    await appendEvent(tx, ctx, {
      type: "StayAdmitted",
      patientId: stay.patient_id,
      payload: {
        stayId,
        stayNumber: stay.number,
        bedCode,
        initialOrderId: stay.initial_order_id,
        admittedBy: person(ctx),
      },
    });
    return toStay(await lockStay(tx, stayId));
  }
}

/* ------------------------------------------------------------------ interface pour les autres modules */

/** Ce qu'un autre module a le droit de savoir d'un séjour : il ne lit jamais `hosp.stays` directement. */
export async function stayRef(tx: Tx | Db, stayId: string) {
  const res = await tx.query<StayRow>(`select ${COLS} from hosp.stays where id = $1`, [stayId]);
  const row = res.rows[0];
  if (!row) throw notFound("Séjour");
  return {
    id: row.id,
    number: row.number,
    patientId: row.patient_id,
    encounterId: row.encounter_id,
    status: row.status,
    bedCode: row.bed_code,
    admittedAt: row.admitted_at,
    endedByDeath: row.closed_by_death !== null,
    exitedAt: row.exited_at,
  };
}

interface MoveRow {
  from_bed: string;
  to_bed: string;
  from_level: BedLevel;
  to_level: BedLevel;
  reason: string;
  moved_by_name: string | null;
  moved_at: Date;
}
const movesOf = async (tx: Tx | Db, stayId: string): Promise<MoveRow[]> =>
  (
    await tx.query<MoveRow>(
      `select from_bed, to_bed, from_level, to_level, reason, moved_by_name, moved_at
         from hosp.bed_moves where stay_id = $1 order by id`,
      [stayId],
    )
  ).rows;

export interface Passage {
  level: BedLevel;
  beds: string[];
  from: string;
  /** Nul : le patient y est encore. */
  to: string | null;
  /** Motif et auteur du changement de lit qui a ouvert ce passage ; nuls à l'entrée dans le séjour. */
  reason: string | null;
  by: string | null;
}
/**
 * Passages par niveau de soins, déduits des changements de lit : l'entrée et la sortie de réanimation ne se saisissent
 * jamais à part, elles ne peuvent donc pas contredire le lit. Deux lits de même niveau à la suite font un seul passage.
 */
export async function stayPassages(tx: Tx | Db, stayId: string): Promise<Passage[]> {
  const res = await tx.query<{
    bed_code: string | null;
    admitted_at: Date | null;
    exited_at: Date | null;
    admitted_level: BedLevel;
  }>("select bed_code, admitted_at, exited_at, admitted_level from hosp.stays where id = $1", [
    stayId,
  ]);
  const s = res.rows[0];
  if (!s) throw notFound("Séjour");
  if (!s.admitted_at || !s.bed_code) return [];
  const moves = await movesOf(tx, stayId);
  const passages: Passage[] = [
    {
      level: s.admitted_level,
      beds: [moves[0]?.from_bed ?? s.bed_code],
      from: s.admitted_at.toISOString(),
      to: null,
      reason: null,
      by: null,
    },
  ];
  for (const m of moves) {
    const last = passages.at(-1) as Passage;
    if (last.level === m.to_level) {
      last.beds.push(m.to_bed);
      continue;
    }
    last.to = m.moved_at.toISOString();
    passages.push({
      level: m.to_level,
      beds: [m.to_bed],
      from: last.to,
      to: null,
      reason: m.reason,
      by: m.moved_by_name,
    });
  }
  (passages.at(-1) as Passage).to = s.exited_at?.toISOString() ?? null;
  return passages;
}

/** Interface pour les autres modules : où sont ces patients (lit, unité), sans rien d'autre du séjour. */
export async function stayPlaces(tx: Tx | Db, stayIds: readonly string[]) {
  const res = await tx.query<{
    id: string;
    number: string;
    status: StayRow["status"];
    bed_code: string | null;
    ward: string | null;
  }>(
    `select s.id, s.number, s.status, s.bed_code, b.ward from hosp.stays s left join hosp.beds b on b.code = s.bed_code
      where s.id = any($1::uuid[])`,
    [stayIds],
  );
  return new Map(
    res.rows.map((r) => [
      r.id,
      {
        number: r.number,
        bedCode: r.bed_code,
        ward: r.ward,
        inBed: r.status === "admitted" || r.status === "discharge_pending",
      },
    ]),
  );
}

/* ------------------------------------------------------------------ pendant le séjour */
/** Patients au lit d'une unité, dans l'ordre des lits (tournée du médecin, préparation des soins). */
export async function wardStays(tx: Tx | Db, ward: string) {
  const res = await tx.query<StayRow & { label: string }>(
    `select ${COLS.split(",")
      .map((c) => `s.${c.trim()}`)
      .join(", ")}, b.label
       from hosp.stays s join hosp.beds b on b.code = s.bed_code
      where b.ward = $1 and s.status in ('admitted', 'discharge_pending') order by b.code`,
    [ward],
  );
  const people = await patientSummaries(
    tx,
    res.rows.map((r) => r.patient_id),
  );
  return res.rows.map((r) => ({
    ...toStay(r),
    bedLabel: r.label,
    patient: people.get(r.patient_id) ?? null,
  }));
}

/**
 * Interface pour les autres modules : qui est dans quel lit, sans nom ni motif. Sans `ids`, les patients au lit
 * (d'une unité, ou de tout l'hôpital) ; avec `ids`, ces séjours-là, même terminés.
 */
export async function bedStays(
  tx: Tx | Db,
  filter: { ward?: string | undefined; ids?: readonly string[] | undefined } = {},
) {
  const res = await tx.query<{
    id: string;
    number: string;
    patient_id: string;
    status: StayRow["status"];
    code: string | null;
    ward: string | null;
    label: string | null;
    floor: number | null;
    room: string | null;
  }>(
    `select s.id, s.number, s.patient_id, s.status, b.code, b.ward, b.label, b.floor, b.room
       from hosp.stays s left join hosp.beds b on b.code = s.bed_code
      where case when $2::uuid[] is null then s.status in ('admitted', 'discharge_pending') else s.id = any($2::uuid[]) end
        and ($1::text is null or b.ward = $1)
      order by b.ward, b.code`,
    [filter.ward ?? null, filter.ids ?? null],
  );
  return res.rows.map((r) => ({
    id: r.id,
    number: r.number,
    patientId: r.patient_id,
    inBed: r.status === "admitted" || r.status === "discharge_pending",
    bedCode: r.code,
    ward: r.ward,
    bedLabel: r.label,
    floor: r.floor,
    room: r.room,
  }));
}

export async function requireWard(tx: Tx | Db, ward: string): Promise<void> {
  const res = await tx.query("select 1 from hosp.beds where ward = $1 and active limit 1", [ward]);
  if (!res.rowCount) throw new DomainError("unknown_ward", `Unité inconnue : ${ward}.`, 400);
}

/** Changement de lit, avec son motif. L'ancien lit est libre aussitôt ; deux patients vers le même lit : un seul passe. */
export async function moveBed(
  db: Db,
  ctx: RequestContext,
  stayId: string,
  input: { bedCode: string; reason: string },
) {
  return withTransaction(db, async (tx) => {
    const stay = await lockStay(tx, stayId);
    if (stay.status !== "admitted" || !stay.bed_code)
      throw new DomainError("stay_not_admitted", "Ce patient n'est pas hospitalisé.", 409);
    if (stay.bed_code === input.bedCode)
      throw new DomainError("same_bed", "Le patient est déjà dans ce lit.", 400);
    const bed = await tx.query<{ active: boolean; level: BedLevel; from_level: BedLevel }>(
      `select active, level, (select level from hosp.beds where code = $2) as from_level
         from hosp.beds where code = $1 for update`,
      [input.bedCode, stay.bed_code],
    );
    if (!bed.rows[0]?.active) throw new DomainError("unknown_bed", "Lit inconnu ou inactif.", 400);
    const taken = await tx.query(
      "select 1 from hosp.stays where bed_code = $1 and status in ('admitted', 'discharge_pending')",
      [input.bedCode],
    );
    if (taken.rowCount) throw new DomainError("bed_occupied", "Ce lit est déjà occupé.", 409);
    await tx.query("update hosp.stays set bed_code = $2 where id = $1", [stayId, input.bedCode]);
    await tx.query(
      `insert into hosp.bed_moves (stay_id, from_bed, to_bed, reason, moved_by, moved_by_name, from_level, to_level)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        stayId,
        stay.bed_code,
        input.bedCode,
        input.reason,
        ctx.user.id,
        ctx.user.name,
        bed.rows[0].from_level,
        bed.rows[0].level,
      ],
    );
    await writeAudit(tx, ctx, {
      action: "stay.move",
      entityType: "stay",
      entityId: stayId,
      patientId: stay.patient_id,
      detail: {
        number: stay.number,
        from: stay.bed_code,
        to: input.bedCode,
        fromLevel: bed.rows[0].from_level,
        toLevel: bed.rows[0].level,
      },
    });
    return toStay(await lockStay(tx, stayId));
  });
}

/** Forfait initial annulé par un avoir de la caisse avant l'entrée au lit : le séjour n'aura pas lieu. */
export async function cancelStayOfOrder(tx: Tx, ctx: RequestContext, orderId: string) {
  const res = await tx.query<{ id: string; patient_id: string }>(
    "select id, patient_id from hosp.stays where initial_order_id = $1 and status = 'awaiting_payment' for update",
    [orderId],
  );
  const stay = res.rows[0];
  if (!stay) return;
  // Un acte du forfait déjà commencé (opération en urgence) : la demande est conservée, le séjour aussi.
  const tickets = await ticketsOf(tx, orderId);
  if (tickets.some((t) => t.status === "in_progress" || t.status === "completed")) return;
  await tx.query("update hosp.stays set status = 'cancelled' where id = $1", [stay.id]);
  await writeAudit(tx, ctx, {
    action: "stay.cancel",
    entityType: "stay",
    entityId: stay.id,
    patientId: stay.patient_id,
    detail: { reason: "forfait initial annulé par un avoir" },
  });
}

/* ------------------------------------------------------------------ pendant le séjour */

export interface ExtraOrderInput {
  items: { actCode: string; quantity: number }[];
  note?: string | undefined;
  emergency?: { justification: string } | undefined;
}

/** Acte lourd en cours de séjour : demande à part, payée à la caisse avant exécution (comme une radio). */
export async function placeExtraOrder(
  db: Db,
  ctx: RequestContext,
  stayId: string,
  input: ExtraOrderInput,
) {
  return withTransaction(db, (tx) => placeExtraOrderIn(tx, ctx, stayId, input));
}

/** Même chose dans la transaction de l'appelant (la rééducation lie son programme à la demande). */
export async function placeExtraOrderIn(
  tx: Tx,
  ctx: RequestContext,
  stayId: string,
  input: ExtraOrderInput,
) {
  const stay = await lockStay(tx, stayId);
  if (stay.status !== "admitted")
    throw new DomainError(
      "stay_not_admitted",
      "Les demandes se font pendant le séjour, avant l'ordre de sortie.",
      409,
    );
  if (input.items.some((i) => i.actCode === NIGHT_ACT))
    throw new DomainError(
      "nights_accrue",
      "Les nuitées ne se demandent pas : elles se facturent à la sortie.",
      400,
    );
  const order = await placeOrderIn(tx, ctx, {
    patientId: (await survivingActivePatient(tx, stay.patient_id)).id,
    encounterId: stay.encounter_id,
    items: input.items,
    ...(input.note ? { note: input.note } : {}),
    ...(input.emergency ? { emergency: input.emergency } : {}),
  });
  await tx.query(
    "insert into hosp.stay_orders (stay_id, order_id, order_number, kind, placed_by) values ($1, $2, $3, 'extra', $4)",
    [stayId, order.id, order.number, ctx.user.id],
  );
  await writeAudit(tx, ctx, {
    action: "stay.order",
    entityType: "stay",
    entityId: stayId,
    patientId: stay.patient_id,
    detail: { number: stay.number, orderNumber: order.number },
  });
  return order;
}

/**
 * Soins courants et consommables ajoutés au séjour, facturés à la sortie. Seuls les actes d'hospitalisation du catalogue
 * s'ajoutent ainsi ; tout autre acte (opération, radio, analyse) doit être demandé et payé à la caisse d'abord.
 */
export async function addCharge(
  db: Db,
  ctx: RequestContext,
  stayId: string,
  input: { actCode: string; quantity: number; note?: string | undefined },
) {
  return withTransaction(db, async (tx) => {
    const stay = await lockStay(tx, stayId);
    if (stay.status !== "admitted")
      throw new DomainError(
        "stay_not_admitted",
        "Les soins s'ajoutent pendant le séjour, avant l'ordre de sortie.",
        409,
      );
    if (input.actCode === NIGHT_ACT)
      throw new DomainError(
        "nights_accrue",
        "Les nuitées sont calculées à la sortie : ne les ajoutez pas à la main.",
        400,
      );
    const act = (await getActs(tx, [input.actCode])).get(input.actCode);
    if (!act) throw notFound(`Acte ${input.actCode}`);
    if (!act.active)
      throw new DomainError("act_inactive", `L'acte ${input.actCode} n'est plus proposé.`, 409);
    if (act.category !== "hospitalization")
      throw new DomainError(
        "must_be_ordered",
        "Cet acte se règle à la caisse avant son exécution : faites une demande de prestation pour ce séjour.",
        409,
      );
    const res = await tx.query<{ id: string }>(
      `insert into hosp.charges (stay_id, kind, act_code, quantity, unit_price, note, added_by, added_by_name)
       values ($1, 'care', $2, $3, $4, $5, $6, $7) returning id`,
      [
        stayId,
        act.code,
        input.quantity,
        act.tariff,
        input.note ?? null,
        ctx.user.id,
        ctx.user.name,
      ],
    );
    // Les soins courants consomment leur recette (seringues, compresses...) dans le dépôt d'hospitalisation.
    await consumeForAct(tx, ctx, {
      actCode: act.code,
      times: input.quantity,
      department: "HOSP",
      patientId: stay.patient_id,
      refType: "stay",
      refId: stay.number,
    });
    await writeAudit(tx, ctx, {
      action: "stay.charge",
      entityType: "stay",
      entityId: stayId,
      patientId: stay.patient_id,
      detail: { act: act.code, quantity: input.quantity, unitPrice: act.tariff },
    });
    return {
      id: Number(res.rows[0]?.id),
      actCode: act.code,
      quantity: input.quantity,
      unitPrice: act.tariff,
    };
  });
}

/* ------------------------------------------------------------------ lecture */

export async function getStay(db: Db, ctx: RequestContext, stayId: string) {
  const res = await db.query<StayRow>(`select ${COLS} from hosp.stays where id = $1`, [stayId]);
  const row = res.rows[0];
  if (!row) throw notFound("Séjour");
  const stay = toStay(row);
  const people = await patientSummaries(db, [row.patient_id]);
  const allergies = await careAllergies(db, [row.patient_id]);
  const orders = await db.query<{ order_id: string; order_number: string; kind: string }>(
    "select order_id, order_number, kind from hosp.stay_orders where stay_id = $1 order by id",
    [stayId],
  );
  const statuses = await orderStatuses(
    db,
    orders.rows.map((o) => o.order_id),
  );
  const orderViews = orders.rows.map((o) => ({
    id: o.order_id,
    number: o.order_number,
    kind: o.kind,
    status: statuses.get(o.order_id),
  }));
  const charges = await db.query<{
    id: string;
    kind: string;
    night_date: string | null;
    act_code: string;
    quantity: number;
    unit_price: number;
    note: string | null;
    invoice_id: string | null;
  }>(
    "select id, kind, night_date::text as night_date, act_code, quantity, unit_price, note, invoice_id from hosp.charges where stay_id = $1 order by id",
    [stayId],
  );
  // Solde prévisionnel : nuitées accumulées à ce jour et soins non encore facturés (rien n'est écrit tant que la sortie n'est pas ordonnée).
  let projected: {
    nights: number;
    extraNights: number;
    extraNightsAmount: number;
    careAmount: number;
    total: number;
  } | null = null;
  if (row.status === "admitted" && row.admitted_at) {
    const nights = nightsSpent(localDate(row.admitted_at), localDate(new Date()));
    const act = (await getActs(db, [NIGHT_ACT])).get(NIGHT_ACT);
    const extraNights = nights - 1;
    const extraNightsAmount = extraNights * (act?.tariff ?? 0);
    const careAmount = charges.rows
      .filter((c) => c.kind === "care" && !c.invoice_id)
      .reduce((n, c) => n + c.quantity * c.unit_price, 0);
    projected = {
      nights,
      extraNights,
      extraNightsAmount,
      careAmount,
      total: extraNightsAmount + careAmount,
    };
  }
  const invoice = row.final_invoice_id ? await getInvoice(db, row.final_invoice_id) : null;
  const moves = await movesOf(db, stayId);
  await writeAudit(db as unknown as Tx, ctx, {
    action: "stay.read",
    entityType: "stay",
    entityId: stayId,
    patientId: row.patient_id,
  });
  return {
    ...stay,
    patient: people.get(row.patient_id) ?? null,
    allergies: allergies.get(row.patient_id) ?? [],
    orders: orderViews,
    charges: charges.rows.map((c) => ({
      id: Number(c.id),
      kind: c.kind,
      nightDate: c.night_date,
      actCode: c.act_code,
      quantity: c.quantity,
      unitPrice: c.unit_price,
      note: c.note,
      invoiced: c.invoice_id !== null,
    })),
    projected,
    moves: moves.map((m) => ({
      from: m.from_bed,
      to: m.to_bed,
      fromLevel: m.from_level,
      toLevel: m.to_level,
      reason: m.reason,
      by: m.moved_by_name,
      at: m.moved_at.toISOString(),
    })),
    finalInvoice: invoice
      ? {
          id: invoice.id,
          number: invoice.number,
          status: invoice.status,
          total: invoice.total,
          patientAmount: invoice.patientAmount,
          amountDue: invoice.amountDue,
          discount: invoice.discount,
        }
      : null,
  };
}

export async function listStays(db: Db, status?: string) {
  const res = await db.query<StayRow>(
    // Les séjours en cours d'abord : un patient présent depuis longtemps ne sort jamais de la liste.
    `select ${COLS} from hosp.stays where ($1::text is null or status = $1)
      order by status in ('discharged', 'cancelled'), created_at desc limit 500`,
    [status ?? null],
  );
  const people = await patientSummaries(
    db,
    res.rows.map((r) => r.patient_id),
  );
  return res.rows.map((r) => ({ ...toStay(r), patient: people.get(r.patient_id) ?? null }));
}

/* ------------------------------------------------------------------ sortie */

/**
 * Nuitées passées jusqu'à `until` et soins pas encore facturés, réunis dans la facture de sortie. Une facture de sortie déjà
 * émise (séjour rouvert après une déclaration de décès annulée) reste due : elle est gardée à côté de la nouvelle.
 */
async function issueFinalInvoice(
  tx: Tx,
  ctx: RequestContext,
  stay: StayRow,
  until: Date,
): Promise<{ nights: number; invoiceId: string | null }> {
  const admittedDate = localDate(stay.admitted_at as Date);
  const nights = nightsSpent(admittedDate, localDate(until));
  // Nuits à facturer : toutes sauf la première (déjà dans le forfait payé).
  const nightAct = (await getActs(tx, [NIGHT_ACT])).get(NIGHT_ACT);
  if (!nightAct)
    throw new DomainError(
      "night_act_missing",
      `L'acte de nuitée ${NIGHT_ACT} est absent du catalogue.`,
      409,
    );
  for (let k = 1; k < nights; k += 1) {
    await tx.query(
      `insert into hosp.charges (stay_id, kind, night_date, act_code, quantity, unit_price, added_by, added_by_name)
       values ($1, 'night', $2, $3, 1, $4, $5, $6) on conflict do nothing`,
      [stay.id, addDays(admittedDate, k), NIGHT_ACT, nightAct.tariff, ctx.user.id, ctx.user.name],
    );
  }
  const due = await tx.query<{
    id: string;
    act_code: string;
    quantity: number;
    unit_price: number;
  }>(
    "select id, act_code, quantity, unit_price from hosp.charges where stay_id = $1 and invoice_id is null order by id for update",
    [stay.id],
  );
  let invoiceId: string | null = null;
  if (due.rows.length > 0) {
    // Lignes regroupées par acte et prix : les nuits ensemble, chaque soin avec son prix du jour.
    const grouped = new Map<string, { actCode: string; unitPrice: number; quantity: number }>();
    for (const c of due.rows) {
      const key = `${c.act_code}|${c.unit_price}`;
      const g = grouped.get(key) ?? { actCode: c.act_code, unitPrice: c.unit_price, quantity: 0 };
      g.quantity += c.quantity;
      grouped.set(key, g);
    }
    const acts = await getActs(tx, [...new Set([...grouped.values()].map((g) => g.actCode))]);
    const encounter = await getEncounter(tx, stay.encounter_id);
    const payer = await requirePayer(tx, encounter.payerCode, { allowInactive: true });
    const invoice = await issueInvoice(tx, ctx, {
      encounterId: stay.encounter_id,
      orderId: null,
      orderNumber: stay.number,
      patientId: stay.patient_id,
      payer,
      lines: [...grouped.values()].map((g) => ({
        act: acts.get(g.actCode) as NonNullable<ReturnType<typeof acts.get>>,
        unitPrice: g.unitPrice,
        quantity: g.quantity,
      })),
    });
    invoiceId = invoice.id;
    await tx.query("update hosp.charges set invoice_id = $2 where id = any($1::bigint[])", [
      due.rows.map((c) => c.id),
      invoiceId,
    ]);
  }
  if (stay.final_invoice_id && invoiceId)
    await tx.query(
      "update hosp.stays set earlier_invoice_ids = array_append(earlier_invoice_ids, final_invoice_id) where id = $1",
      [stay.id],
    );
  return { nights, invoiceId: invoiceId ?? stay.final_invoice_id };
}

/**
 * Ordre de sortie du médecin : les nuitées accumulées et les soins courants forment la facture de sortie, émise à la caisse.
 * Les demandes d'actes encore impayées bloquent la sortie : elles se règlent ou s'annulent d'abord.
 */
export async function orderDischarge(db: Db, ctx: RequestContext, stayId: string) {
  return withTransaction(db, async (tx) => {
    const stay = await lockStay(tx, stayId);
    if (stay.status !== "admitted" || !stay.admitted_at)
      throw new DomainError("stay_not_admitted", "Seul un patient hospitalisé peut sortir.", 409);
    const unpaid = await tx.query<{ order_number: string }>(
      `select so.order_number from hosp.stay_orders so join orders.service_orders o on o.id = so.order_id
        where so.stay_id = $1 and o.status = 'awaiting_payment'`,
      [stayId],
    );
    if (unpaid.rowCount)
      throw new DomainError(
        "orders_unpaid",
        "Des demandes de prestations de ce séjour n'ont pas été payées à la caisse : réglez-les ou annulez-les avant la sortie.",
        409,
        {
          orders: unpaid.rows.map((r) => r.order_number),
        },
      );
    const { nights, invoiceId } = await issueFinalInvoice(tx, ctx, stay, new Date());
    await tx.query(
      "update hosp.stays set status = 'discharge_pending', discharge_ordered_at = now(), discharge_ordered_by = $2, nights = $3, final_invoice_id = $4 where id = $1",
      [stayId, ctx.user.id, nights, invoiceId],
    );
    await writeAudit(tx, ctx, {
      action: "stay.discharge-order",
      entityType: "stay",
      entityId: stayId,
      patientId: stay.patient_id,
      detail: { number: stay.number, nights, invoiceId },
    });
    return toStay(await lockStay(tx, stayId));
  });
}

/** Factures de sortie du séjour : la dernière, et celles d'avant une réouverture. */
const invoicesOf = (s: Pick<StayRow, "final_invoice_id" | "earlier_invoice_ids">): string[] => [
  ...s.earlier_invoice_ids,
  ...(s.final_invoice_id ? [s.final_invoice_id] : []),
];

/** Demandes urgentes du séjour dont la facture n'est pas réglée (ou pas encore émise). */
async function unpaidEmergencies(tx: Tx, stayId: string): Promise<string[]> {
  const res = await tx.query<{ order_number: string }>(
    `select so.order_number from hosp.stay_orders so join orders.service_orders o on o.id = so.order_id
      where so.stay_id = $1 and o.emergency and o.status <> 'cancelled'
        and not exists (select 1 from billing.invoices i
                         where i.order_id = o.id and i.kind = 'invoice' and i.status in ('paid', 'credited'))
      order by so.id`,
    [stayId],
  );
  return res.rows.map((r) => r.order_number);
}

/**
 * Sortie effective du patient : la facture de sortie doit être payée à la caisse. La direction peut autoriser une sortie
 * avec facture impayée, avec motif écrit, tracé et publié dans l'événement.
 */
export async function exitStay(db: Db, ctx: RequestContext, stayId: string, unpaidReason?: string) {
  return withTransaction(db, async (tx) => {
    const stay = await lockStay(tx, stayId);
    if (stay.status !== "discharge_pending")
      throw new DomainError(
        "discharge_not_ordered",
        "Le médecin n'a pas encore ordonné la sortie.",
        409,
      );
    // Urgences vitales exécutées avant paiement : elles se régularisent au plus tard à la sortie.
    const emergencies = await unpaidEmergencies(tx, stayId);
    if (emergencies.length > 0 && !can(ctx.user.roles, "stay:exit-unpaid"))
      throw new DomainError(
        "emergency_unpaid",
        "Des prestations faites en urgence ne sont pas encore réglées à la caisse.",
        409,
        { orders: emergencies },
      );
    if (emergencies.length > 0 && (unpaidReason ?? "").trim().length < 5)
      throw new DomainError(
        "unpaid_reason_required",
        "Un motif écrit est obligatoire pour une sortie avec facture impayée.",
        400,
      );
    let exitedUnpaid = emergencies.length > 0;
    for (const invoiceId of invoicesOf(stay)) {
      const inv = await getInvoice(tx as unknown as Db, invoiceId);
      if (inv.status !== "paid") {
        if (!can(ctx.user.roles, "stay:exit-unpaid"))
          throw new DomainError(
            "final_invoice_unpaid",
            `La facture de sortie ${inv.number} (${inv.amountDue} FDJ) n'est pas payée à la caisse.`,
            409,
            { invoiceNumber: inv.number, amountDue: inv.amountDue },
          );
        if (!unpaidReason || unpaidReason.trim().length < 5)
          throw new DomainError(
            "unpaid_reason_required",
            "Un motif écrit est obligatoire pour une sortie avec facture impayée.",
            400,
          );
        exitedUnpaid = true;
      }
    }
    await tx.query(
      "update hosp.stays set status = 'discharged', exited_at = now(), exited_by = $2, exit_unpaid_reason = $3 where id = $1",
      [stayId, ctx.user.id, exitedUnpaid ? unpaidReason : null],
    );
    // Le forfait initial est terminé : le ticket se clôture si l'auteur de la sortie sert l'hospitalisation.
    if (canServeDepartment(ctx.user.roles, "HOSP")) {
      const ticket = (await ticketsOf(tx, stay.initial_order_id)).find(
        (t) => t.departmentCode === "HOSP",
      );
      if (ticket?.status === "in_progress") await completeTicketIn(tx, ctx, ticket.id);
    }
    await writeAudit(tx, ctx, {
      action: "stay.exit",
      entityType: "stay",
      entityId: stayId,
      patientId: stay.patient_id,
      detail: { number: stay.number, exitedUnpaid, reason: exitedUnpaid ? unpaidReason : null },
    });
    await appendEvent(tx, ctx, {
      type: "StayDischarged",
      patientId: stay.patient_id,
      payload: {
        stayId,
        stayNumber: stay.number,
        nights: stay.nights ?? 1,
        finalInvoiceId: stay.final_invoice_id,
        exitedUnpaid,
        exitedBy: person(ctx),
      },
    });
    return toStay(await lockStay(tx, stayId));
  });
}

/* ------------------------------------------------------------------ décès (interface pour la morgue) */

/** Séjour en cours de cette personne, verrouillé : une sortie ordonnée au même moment attend. */
export async function openStayIn(tx: Tx, patientIds: readonly string[]) {
  const res = await tx.query<StayRow>(
    `select ${COLS} from hosp.stays
      where patient_id = any($1::uuid[]) and status in ('awaiting_payment', 'admitted', 'discharge_pending')
      order by created_at desc for update`,
    [patientIds],
  );
  return res.rows.map((r) => ({
    id: r.id,
    encounterId: r.encounter_id,
    admittedAt: r.admitted_at,
  }));
}

/**
 * Le patient est mort : son séjour se termine tout de suite et le lit se libère. Les nuitées s'arrêtent au jour du décès ; la
 * facture de sortie est émise et reste due, mais aucune somme impayée ne retient le séjour.
 */
export async function closeStayByDeathIn(
  tx: Tx,
  ctx: RequestContext,
  stayId: string,
  death: { id: string; diedAt: Date },
): Promise<void> {
  const stay = await lockStay(tx, stayId);
  const before = stay.status;
  if (before === "discharged" || before === "cancelled") return;
  const inBed = before !== "awaiting_payment";
  let nights = stay.nights;
  let invoiceId = stay.final_invoice_id;
  if (before === "admitted")
    ({ nights, invoiceId } = await issueFinalInvoice(tx, ctx, stay, death.diedAt));
  await tx.query(
    `update hosp.stays set status = $2, exited_at = $3, exited_by = $4, nights = $5, final_invoice_id = $6,
            closed_by_death = $7, status_before_death = $8 where id = $1`,
    [
      stayId,
      inBed ? "discharged" : "cancelled",
      inBed ? new Date() : null,
      inBed ? ctx.user.id : null,
      nights,
      invoiceId,
      death.id,
      before,
    ],
  );
  await writeAudit(tx, ctx, {
    action: "stay.close-death",
    entityType: "stay",
    entityId: stayId,
    patientId: stay.patient_id,
    detail: { number: stay.number, before, nights, invoiceId },
  });
  if (!inBed) return;
  if (canServeDepartment(ctx.user.roles, "HOSP")) {
    const ticket = (await ticketsOf(tx, stay.initial_order_id)).find(
      (t) => t.departmentCode === "HOSP",
    );
    if (ticket?.status === "in_progress") await completeTicketIn(tx, ctx, ticket.id);
  }
  const unpaid = invoiceId
    ? (await getInvoice(tx as unknown as Db, invoiceId)).status !== "paid"
    : false;
  await appendEvent(tx, ctx, {
    type: "StayDischarged",
    patientId: stay.patient_id,
    payload: {
      stayId,
      stayNumber: stay.number,
      nights: nights ?? 1,
      finalInvoiceId: invoiceId,
      exitedUnpaid: unpaid,
      exitedBy: person(ctx),
    },
  });
}

/**
 * Déclaration de décès annulée : le séjour reprend où il en était, dans le même lit ou dans un autre s'il est pris. La facture
 * déjà émise reste due. Les traitements arrêtés ne reprennent pas seuls : le médecin les prescrit de nouveau.
 */
export async function reopenAfterDeathIn(
  tx: Tx,
  ctx: RequestContext,
  stayId: string,
  deathId: string,
  bedCode?: string,
): Promise<void> {
  const stay = await lockStay(tx, stayId);
  if (stay.closed_by_death !== deathId || !stay.status_before_death) return;
  const status = stay.status_before_death;
  const inBed = status !== "awaiting_payment";
  const bed = inBed ? (bedCode ?? stay.bed_code) : null;
  if (inBed) {
    const free = await tx.query<{ active: boolean; taken: boolean }>(
      `select b.active, exists (select 1 from hosp.stays s where s.bed_code = b.code
               and s.status in ('admitted', 'discharge_pending')) as taken
         from hosp.beds b where b.code = $1 for update`,
      [bed],
    );
    if (!free.rows[0]?.active) throw new DomainError("unknown_bed", "Lit inconnu ou inactif.", 400);
    if (free.rows[0].taken)
      throw new DomainError(
        "bed_occupied",
        "Le lit de ce patient a été donné à un autre : choisissez un lit libre.",
        409,
        { bedCode: bed },
      );
  }
  const other = await tx.query(
    `select 1 from hosp.stays where patient_id = $1 and id <> $2
        and status in ('awaiting_payment', 'admitted', 'discharge_pending')`,
    [stay.patient_id, stayId],
  );
  if (other.rowCount)
    throw new DomainError("stay_already_open", "Ce patient a déjà un séjour en cours.", 409);
  await tx.query(
    `update hosp.stays set status = $2, bed_code = $3, exited_at = null, exited_by = null,
            closed_by_death = null, status_before_death = null where id = $1`,
    [stayId, status, bed],
  );
  if (bed && bed !== stay.bed_code)
    await tx.query(
      `insert into hosp.bed_moves (stay_id, from_bed, to_bed, reason, moved_by, moved_by_name, from_level, to_level)
       values ($1, $2, $3, 'séjour rouvert', $4, $5,
               (select level from hosp.beds where code = $2), (select level from hosp.beds where code = $3))`,
      [stayId, stay.bed_code, bed, ctx.user.id, ctx.user.name],
    );
  await writeAudit(tx, ctx, {
    action: "stay.reopen-death",
    entityType: "stay",
    entityId: stayId,
    patientId: stay.patient_id,
    detail: { number: stay.number, status, bed },
  });
}

/** Interface pour les autres modules : séjours au lit de ce patient, avec le service d'admission et ceux qui l'ont demandé ou admis. */
export async function currentStays(tx: Tx | Db, patientIds: readonly string[]) {
  const res = await tx.query<{
    encounter_id: string;
    requested_by: string;
    admitted_by: string | null;
  }>(
    `select encounter_id, requested_by, admitted_by from hosp.stays
      where patient_id = any($1::uuid[]) and status in ('admitted', 'discharge_pending')`,
    [patientIds],
  );
  const stays = [];
  for (const r of res.rows)
    stays.push({
      caregivers: [r.requested_by, r.admitted_by],
      departmentCode: (await getEncounter(tx, r.encounter_id)).departmentCode,
    });
  return stays;
}

/** Interface pour la facturation : séjours terminés auxquels se rattachent ces factures de sortie ou ces demandes. */
export async function finishedStays(
  tx: Tx | Db,
  refs: { invoiceIds: readonly string[]; orderIds: readonly string[] },
) {
  const res = await tx.query<{
    number: string;
    exited_at: Date;
    exit_unpaid_reason: string | null;
    final_invoice_id: string | null;
    earlier_invoice_ids: string[];
    orders: string[];
  }>(
    `select s.number, s.exited_at, s.exit_unpaid_reason, s.final_invoice_id, s.earlier_invoice_ids, o.ids as orders
       from hosp.stays s
       cross join lateral (
         select coalesce(array_agg(so.order_id::text), '{}') as ids
           from hosp.stay_orders so where so.stay_id = s.id and so.order_id = any($2::uuid[])) o
      where s.status = 'discharged' and (s.final_invoice_id = any($1::uuid[]) or s.earlier_invoice_ids && $1::uuid[] or cardinality(o.ids) > 0)`,
    [refs.invoiceIds, refs.orderIds],
  );
  return res.rows.map((r) => ({
    number: r.number,
    exitedAt: r.exited_at,
    unpaidReason: r.exit_unpaid_reason,
    invoiceIds: invoicesOf(r),
    orderIds: r.orders,
  }));
}

/**
 * Sorties ordonnées par le médecin et retenues par une facture impayée : seule la direction peut les autoriser. Elle n'a pas
 * le droit de lire les séjours : elle reçoit un numéro de séjour, un service et des montants, jamais un nom.
 */
export async function heldExits(db: Db) {
  const res = await db.query<{
    id: string;
    number: string;
    ward: string | null;
    discharge_ordered_at: Date;
    final_invoice_id: string | null;
    earlier_invoice_ids: string[];
    orders: string[];
  }>(
    `select s.id, s.number, b.ward, s.discharge_ordered_at, s.final_invoice_id, s.earlier_invoice_ids,
            array(select so.order_id::text from hosp.stay_orders so where so.stay_id = s.id) as orders
       from hosp.stays s left join hosp.beds b on b.code = s.bed_code
      where s.status = 'discharge_pending' order by s.discharge_ordered_at`,
  );
  if (res.rows.length === 0) return [];
  // Sans filtre par patient : après une fusion de dossiers, le séjour et une demande peuvent porter deux identifiants.
  const unpaid = await unpaidInvoices(db);
  const urgent = await emergencyReleases(
    db,
    unpaid.flatMap((i) => i.orderId ?? []),
  );
  return res.rows
    .map((r) => {
      const invoices = unpaid.filter(
        (i) =>
          invoicesOf(r).includes(i.id) ||
          (i.orderId !== null && urgent.has(i.orderId) && r.orders.includes(i.orderId)),
      );
      return {
        id: r.id,
        number: r.number,
        ward: r.ward,
        dischargeOrderedAt: r.discharge_ordered_at.toISOString(),
        invoices: invoices.map((i) => ({ number: i.number, amountDue: i.amountDue })),
        amountDue: invoices.reduce((n, i) => n + i.amountDue, 0),
      };
    })
    .filter((s) => s.invoices.length > 0);
}
