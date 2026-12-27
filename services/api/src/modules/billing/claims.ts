import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { can } from "../../auth/permissions.ts";
import { toCsv } from "../../common/csv.ts";
import { nextNumber } from "../../common/numbering.ts";
import { daysBetween, localDate, localDays } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { listPayers, requirePayer } from "../catalog/service.ts";
import { patientSummaries } from "../identity/interface.ts";
import type { ClaimDecisionInput, NewBatchInput, PayerPaymentInput } from "./claims-schemas.ts";
import { renderClaimBatch } from "./print.ts";

/**
 * Créances des organismes (P3-01) : la part de l'organisme sur les factures réglées par le patient est réclamée par bordereau,
 * acceptée ou refusée ligne par ligne, puis versée. La direction a ce droit sans `patient:read` : elle ne reçoit alors aucun nom.
 */

export type BatchStatus = "draft" | "sent" | "settled" | "cancelled";
export type ClaimStatus = "pending" | "accepted" | "partial" | "rejected";

export interface ClaimBatch {
  id: string;
  number: string;
  payerCode: string;
  payerFr: string;
  payerAr: string;
  from: string;
  to: string;
  status: BatchStatus;
  total: number;
  createdBy: string;
  createdAt: string;
  sentOn: string | null;
  sentBy: string | null;
  cancelReason: string | null;
  lines: number;
  /** Lignes sans décision de l'organisme. */
  pending: number;
  /** Lignes dont la facture a été annulée par un avoir après l'envoi. */
  credited: number;
  accepted: number;
  received: number;
  /** Encore attendu : lignes sans décision comptées en entier, lignes décidées au montant accepté, moins ce qui est reçu. */
  due: number;
  /** Reçu en trop : à rendre à l'organisme. */
  overpaid: number;
}

export interface ClaimLine {
  id: string;
  invoiceId: string;
  invoiceNumber: string;
  paidOn: string;
  total: number;
  patientAmount: number;
  amount: number;
  status: ClaimStatus;
  acceptedAmount: number | null;
  reason: string | null;
  decidedBy: string | null;
  creditNote: string | null;
  patient?: { identifier: string; name: string };
}

interface BatchRow {
  id: string;
  number: string;
  payer_code: string;
  period_from: string;
  period_to: string;
  status: BatchStatus;
  total: number;
  created_by: string;
  created_by_name: string | null;
  created_at: Date;
  sent_on: string | null;
  sent_by: string | null;
  sent_by_name: string | null;
  cancel_reason: string | null;
  lines: number;
  pending: number;
  credited: number;
  accepted: number;
  expected: number;
  received: number;
}

const BATCHES = `select b.*, c.*, p.received
  from billing.claim_batches b
  cross join lateral (
    select count(*)::int as lines,
           count(*) filter (where credited_at is null and status = 'pending')::int as pending,
           count(*) filter (where credited_at is not null)::int as credited,
           coalesce(sum(accepted_amount) filter (where credited_at is null), 0)::int as accepted,
           coalesce(sum(coalesce(accepted_amount, amount)) filter (where credited_at is null), 0)::int as expected
      from billing.claims where batch_id = b.id) c
  cross join lateral (
    select coalesce(sum(amount), 0)::int as received from billing.payer_payments where batch_id = b.id) p`;

type Names = Map<string, { nameFr: string; nameAr: string }>;
const payerNames = async (db: Db | Tx): Promise<Names> =>
  new Map((await listPayers(db)).map((p) => [p.code, p]));

const toBatch = (r: BatchRow, names: Names): ClaimBatch => {
  const live = r.status === "sent" || r.status === "settled";
  return {
    id: r.id,
    number: r.number,
    payerCode: r.payer_code,
    payerFr: names.get(r.payer_code)?.nameFr ?? r.payer_code,
    payerAr: names.get(r.payer_code)?.nameAr ?? r.payer_code,
    from: r.period_from,
    to: r.period_to,
    status: r.status,
    total: r.total,
    createdBy: r.created_by_name ?? r.created_by,
    createdAt: r.created_at.toISOString(),
    sentOn: r.sent_on,
    sentBy: r.sent_by_name ?? r.sent_by,
    cancelReason: r.cancel_reason,
    lines: r.lines,
    pending: r.pending,
    credited: r.credited,
    accepted: r.accepted,
    received: r.received,
    due: live ? Math.max(0, r.expected - r.received) : 0,
    overpaid: live ? Math.max(0, r.received - r.expected) : 0,
  };
};

const CLAIMABLE = `i.kind = 'invoice' and i.status = 'paid' and i.payer_amount > 0
  and not exists (select 1 from billing.claims c where c.invoice_id = i.id)`;

/** Noms des patients, seulement pour qui a le droit de les lire. */
const namesFor = async (db: Db | Tx, ctx: RequestContext, ids: string[]) =>
  can(ctx.user.roles, "patient:read") ? patientSummaries(db, ids) : null;

/* ------------------------------------------------------------------ à réclamer */

/** Au-delà, l'écran n'apprend plus rien : le nombre et le total portent toujours sur toute la période. */
const PREVIEW = 200;

export async function pendingClaims(
  db: Db,
  ctx: RequestContext,
  input: NewBatchInput,
): Promise<{ count: number; total: number; invoices: object[] }> {
  const where = `${CLAIMABLE} and i.payer_code = $1 and ${localDays("i.paid_at", "$2", "$3")}`;
  const params = [input.payerCode, input.from, input.to];
  const sum = await db.query<{ count: number; total: string | null }>(
    `select count(*)::int as count, sum(i.payer_amount) as total from billing.invoices i where ${where}`,
    params,
  );
  const rows = await db.query<{
    id: string;
    number: string;
    paid_at: Date;
    patient_id: string;
    total: number;
    patient_amount: number;
    payer_amount: number;
  }>(
    `select i.id, i.number, i.paid_at, i.patient_id, i.total, i.patient_amount, i.payer_amount
       from billing.invoices i where ${where} order by i.paid_at, i.number limit ${PREVIEW}`,
    params,
  );
  const people = await namesFor(
    db,
    ctx,
    rows.rows.map((r) => r.patient_id),
  );
  return {
    count: sum.rows[0]?.count ?? 0,
    total: Number(sum.rows[0]?.total ?? 0),
    invoices: rows.rows.map((r) => {
      const p = people?.get(r.patient_id);
      return {
        id: r.id,
        number: r.number,
        paidOn: localDate(r.paid_at),
        total: r.total,
        patientAmount: r.patient_amount,
        amount: r.payer_amount,
        ...(p ? { patient: { identifier: p.identifier, name: p.name } } : {}),
      };
    }),
  };
}

export async function createBatch(
  db: Db,
  ctx: RequestContext,
  input: NewBatchInput,
): Promise<ClaimBatchDetail> {
  return withTransaction(db, async (tx) => {
    const payer = await requirePayer(tx, input.payerCode, { allowInactive: true });
    // Deux créations simultanées pour le même organisme : la seconde attend, puis ne voit plus les factures déjà prises.
    await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`claims:${payer.code}`]);
    const found = await tx.query<{ id: string; payer_amount: number }>(
      `select i.id, i.payer_amount from billing.invoices i
        where ${CLAIMABLE} and i.payer_code = $1 and ${localDays("i.paid_at", "$2", "$3")}
        order by i.id for update of i`,
      [payer.code, input.from, input.to],
    );
    if (found.rows.length === 0)
      throw new DomainError(
        "nothing_to_claim",
        "Aucune facture à réclamer à cet organisme sur cette période.",
        409,
      );
    const total = found.rows.reduce((n, r) => n + r.payer_amount, 0);
    const number = await nextNumber(tx, "billing", "claim_batch", "B");
    const created = await tx.query<{ id: string }>(
      `insert into billing.claim_batches (number, payer_code, period_from, period_to, total, created_by, created_by_name)
       values ($1, $2, $3, $4, $5, $6, $7) returning id`,
      [number, payer.code, input.from, input.to, total, ctx.user.id, ctx.user.name],
    );
    const id = (created.rows[0] as { id: string }).id;
    await tx.query(
      `insert into billing.claims (batch_id, invoice_id, amount)
       select $1, i.id, i.payer_amount from billing.invoices i where i.id = any($2::uuid[])`,
      [id, found.rows.map((r) => r.id)],
    );
    await audit(tx, ctx, "claim.batch-create", id, {
      number,
      payerCode: payer.code,
      from: input.from,
      to: input.to,
      lines: found.rows.length,
      total,
    });
    return getBatch(tx, ctx, id);
  });
}

const audit = (tx: Tx, ctx: RequestContext, action: string, id: string, detail: object) =>
  writeAudit(tx, ctx, {
    action,
    entityType: "claim_batch",
    entityId: id,
    detail: detail as Record<string, unknown>,
  });

/* ------------------------------------------------------------------ lecture */

export interface PayerPayment {
  id: string;
  amount: number;
  reference: string;
  receivedOn: string;
  recordedBy: string;
  reversed: boolean;
  /** Cette écriture en annule une autre. */
  reversal: boolean;
  reason: string | null;
}
export interface ClaimBatchDetail extends ClaimBatch {
  claims: ClaimLine[];
  payments: PayerPayment[];
}

export async function listBatches(
  db: Db,
  filter: { status?: BatchStatus | "open" | undefined; payerCode?: string | undefined },
): Promise<ClaimBatch[]> {
  const res = await db.query<BatchRow>(
    `${BATCHES} where ($1::text is null or b.status = $1 or ($1 = 'open' and b.status in ('draft', 'sent')))
        and ($2::text is null or b.payer_code = $2)
      order by b.created_at desc, b.number desc limit 300`,
    [filter.status ?? null, filter.payerCode ?? null],
  );
  const names = await payerNames(db);
  return res.rows.map((r) => toBatch(r, names));
}

export async function getBatch(
  db: Db | Tx,
  ctx: RequestContext,
  id: string,
): Promise<ClaimBatchDetail> {
  const found = await db.query<BatchRow>(`${BATCHES} where b.id = $1`, [id]);
  const row = found.rows[0];
  if (!row) throw notFound("Bordereau");
  const lines = await db.query<{
    id: string;
    invoice_id: string;
    number: string;
    paid_at: Date;
    patient_id: string;
    total: number;
    patient_amount: number;
    amount: number;
    status: ClaimStatus;
    accepted_amount: number | null;
    reject_reason: string | null;
    decided_by: string | null;
    credit_note: string | null;
  }>(
    `select c.id, c.invoice_id, i.number, i.paid_at, i.patient_id, i.total, i.patient_amount, c.amount, c.status,
            c.accepted_amount, c.reject_reason, coalesce(c.decided_by_name, c.decided_by) as decided_by,
            case when c.credited_at is not null then n.number end as credit_note
       from billing.claims c join billing.invoices i on i.id = c.invoice_id
       left join billing.invoices n on n.credit_of = i.id
      where c.batch_id = $1 order by i.paid_at, i.number`,
    [id],
  );
  const payments = await db.query<{
    id: string;
    amount: number;
    reference: string;
    received_on: string;
    recorded_by: string;
    reversed: boolean;
    reversal: boolean;
    reason: string | null;
  }>(
    `select p.id, p.amount, p.reference, p.received_on, coalesce(p.recorded_by_name, p.recorded_by) as recorded_by,
            exists (select 1 from billing.payer_payments r where r.reverses = p.id) as reversed,
            p.reverses is not null as reversal, p.reason
       from billing.payer_payments p where p.batch_id = $1 order by p.recorded_at, p.id`,
    [id],
  );
  const people = await namesFor(
    db,
    ctx,
    lines.rows.map((l) => l.patient_id),
  );
  return {
    ...toBatch(row, await payerNames(db)),
    claims: lines.rows.map((l) => {
      const p = people?.get(l.patient_id);
      return {
        id: l.id,
        invoiceId: l.invoice_id,
        invoiceNumber: l.number,
        paidOn: localDate(l.paid_at),
        total: l.total,
        patientAmount: l.patient_amount,
        amount: l.amount,
        status: l.status,
        acceptedAmount: l.accepted_amount,
        reason: l.reject_reason,
        decidedBy: l.decided_by,
        creditNote: l.credit_note,
        ...(p ? { patient: { identifier: p.identifier, name: p.name } } : {}),
      };
    }),
    payments: payments.rows.map((p) => ({
      id: p.id,
      amount: p.amount,
      reference: p.reference,
      receivedOn: p.received_on,
      recordedBy: p.recorded_by,
      reversed: p.reversed,
      reversal: p.reversal,
      reason: p.reason,
    })),
  };
}

/* ------------------------------------------------------------------ vie du bordereau */

interface Locked {
  id: string;
  number: string;
  payer_code: string;
  status: BatchStatus;
  total: number;
  period_to: string;
  sent_on: string | null;
}
async function lockBatch(tx: Tx, id: string): Promise<Locked> {
  const res = await tx.query<Locked>(
    "select id, number, payer_code, status, total, period_to, sent_on from billing.claim_batches where id = $1 for update",
    [id],
  );
  const row = res.rows[0];
  if (!row) throw notFound("Bordereau");
  return row;
}
const requireDraft = (b: Locked): void => {
  if (b.status !== "draft")
    throw new DomainError("batch_not_draft", "Ce bordereau n'est plus un brouillon.", 409);
};
const requireSent = (b: Locked): string => {
  if (!b.sent_on)
    throw new DomainError("batch_not_sent", "Ce bordereau n'a pas été envoyé à l'organisme.", 409);
  return b.sent_on;
};

/** Le bordereau dont dépend une ligne, verrouillé, puis la ligne relue sous ce verrou. */
async function lockClaim(tx: Tx, claimId: string) {
  const found = await tx.query<{ batch_id: string }>(
    "select batch_id from billing.claims where id = $1",
    [claimId],
  );
  if (!found.rows[0]) throw notFound("Ligne de bordereau");
  const batch = await lockBatch(tx, found.rows[0].batch_id);
  const claim = await tx.query<{
    id: string;
    amount: number;
    status: ClaimStatus;
    accepted_amount: number | null;
    credited_at: Date | null;
    number: string;
  }>(
    `select c.id, c.amount, c.status, c.accepted_amount, c.credited_at, i.number
       from billing.claims c join billing.invoices i on i.id = c.invoice_id where c.id = $1`,
    [claimId],
  );
  const row = claim.rows[0];
  if (!row) throw notFound("Ligne de bordereau");
  return { batch, claim: row };
}

/** Réglé quand chaque ligne a sa décision et que la somme reçue couvre la somme acceptée ; rouvert si ce n'est plus vrai. */
async function refreshStatus(tx: Tx, id: string): Promise<void> {
  await tx.query(
    `update billing.claim_batches b set status = s.next
       from (select x.id, case when x.pending = 0 and x.received >= x.expected then 'settled' else 'sent' end as next
               from (${BATCHES} where b.id = $1) x) s
      where b.id = s.id and b.status in ('sent', 'settled') and b.status <> s.next`,
    [id],
  );
}

const dropClaim = async (tx: Tx, batchId: string, claimId: string, amount: number) => {
  await tx.query("delete from billing.claims where id = $1", [claimId]);
  await tx.query("update billing.claim_batches set total = total - $2 where id = $1", [
    batchId,
    amount,
  ]);
};

/** Retire une facture d'un brouillon : elle redevient réclamable. */
export async function removeClaim(
  db: Db,
  ctx: RequestContext,
  claimId: string,
): Promise<ClaimBatchDetail> {
  return withTransaction(db, async (tx) => {
    const { batch, claim } = await lockClaim(tx, claimId);
    requireDraft(batch);
    await dropClaim(tx, batch.id, claim.id, claim.amount);
    await audit(tx, ctx, "claim.remove", batch.id, {
      number: batch.number,
      invoiceNumber: claim.number,
      amount: claim.amount,
    });
    return getBatch(tx, ctx, batch.id);
  });
}

export async function cancelBatch(
  db: Db,
  ctx: RequestContext,
  id: string,
  reason: string,
): Promise<ClaimBatchDetail> {
  return withTransaction(db, async (tx) => {
    const batch = await lockBatch(tx, id);
    requireDraft(batch);
    await tx.query("delete from billing.claims where batch_id = $1", [id]);
    await tx.query(
      "update billing.claim_batches set status = 'cancelled', total = 0, cancel_reason = $2 where id = $1",
      [id, reason],
    );
    await audit(tx, ctx, "claim.batch-cancel", id, {
      number: batch.number,
      total: batch.total,
      reason,
    });
    return getBatch(tx, ctx, id);
  });
}

export async function sendBatch(
  db: Db,
  ctx: RequestContext,
  id: string,
  sentOn: string,
): Promise<ClaimBatchDetail> {
  return withTransaction(db, async (tx) => {
    const batch = await lockBatch(tx, id);
    requireDraft(batch);
    if (batch.total === 0)
      throw new DomainError("batch_empty", "Ce bordereau n'a plus aucune ligne.", 409);
    if (sentOn < batch.period_to)
      throw new DomainError(
        "sent_before_period",
        "La date d'envoi précède la fin de la période réclamée.",
        400,
      );
    await tx.query(
      "update billing.claim_batches set status = 'sent', sent_on = $2, sent_by = $3, sent_by_name = $4 where id = $1",
      [id, sentOn, ctx.user.id, ctx.user.name],
    );
    await audit(tx, ctx, "claim.batch-send", id, {
      number: batch.number,
      total: batch.total,
      sentOn,
    });
    return getBatch(tx, ctx, id);
  });
}

/* ------------------------------------------------------------------ décision de l'organisme */

export async function decideClaim(
  db: Db,
  ctx: RequestContext,
  claimId: string,
  input: ClaimDecisionInput,
): Promise<ClaimBatchDetail> {
  return withTransaction(db, async (tx) => {
    const { batch, claim } = await lockClaim(tx, claimId);
    requireSent(batch);
    if (claim.credited_at)
      throw new DomainError(
        "claim_credited",
        "Cette facture a été annulée par un avoir : rien n'est plus à accepter.",
        409,
      );
    const accepted =
      input.status === "accepted"
        ? claim.amount
        : input.status === "rejected"
          ? 0
          : (input.acceptedAmount as number);
    if (input.status === "partial" && accepted >= claim.amount)
      throw new DomainError(
        "accepted_too_large",
        `Le montant accepté doit être inférieur au montant réclamé (${claim.amount} FDJ).`,
        400,
        { amount: claim.amount },
      );
    const reason = input.status === "accepted" ? null : (input.reason ?? null);
    await tx.query(
      `update billing.claims set status = $2, accepted_amount = $3, reject_reason = $4, decided_by = $5,
              decided_by_name = $6, decided_at = now() where id = $1`,
      [claimId, input.status, accepted, reason, ctx.user.id, ctx.user.name],
    );
    await audit(tx, ctx, "claim.decide", batch.id, {
      number: batch.number,
      invoiceNumber: claim.number,
      status: input.status,
      accepted,
      ...(reason ? { reason } : {}),
      // Une décision corrigée garde la trace de la précédente.
      previous: claim.status,
      previousAccepted: claim.accepted_amount,
    });
    await refreshStatus(tx, batch.id);
    return getBatch(tx, ctx, batch.id);
  });
}

/** L'organisme a tout accepté, ou tout sauf les lignes déjà refusées une à une. */
export async function acceptPending(
  db: Db,
  ctx: RequestContext,
  id: string,
): Promise<ClaimBatchDetail> {
  return withTransaction(db, async (tx) => {
    const batch = await lockBatch(tx, id);
    requireSent(batch);
    const res = await tx.query(
      `update billing.claims set status = 'accepted', accepted_amount = amount, decided_by = $2, decided_by_name = $3,
              decided_at = now() where batch_id = $1 and status = 'pending' and credited_at is null`,
      [id, ctx.user.id, ctx.user.name],
    );
    if (!res.rowCount)
      throw new DomainError("nothing_pending", "Toutes les lignes ont déjà une décision.", 409);
    await audit(tx, ctx, "claim.accept-pending", id, {
      number: batch.number,
      lines: res.rowCount,
    });
    await refreshStatus(tx, id);
    return getBatch(tx, ctx, id);
  });
}

/* ------------------------------------------------------------------ versements */

const moneyOf = async (tx: Tx, id: string) => {
  const res = await tx.query<BatchRow>(`${BATCHES} where b.id = $1`, [id]);
  return res.rows[0] as BatchRow;
};

export async function recordPayerPayment(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: PayerPaymentInput,
): Promise<ClaimBatchDetail> {
  return withTransaction(db, async (tx) => {
    const batch = await lockBatch(tx, id);
    const sentOn = requireSent(batch);
    if (input.receivedOn < sentOn)
      throw new DomainError(
        "received_before_sent",
        "La date du versement précède l'envoi du bordereau.",
        400,
      );
    const { received, expected } = await moneyOf(tx, id);
    if (input.amount > 0 && received + input.amount > batch.total)
      throw new DomainError(
        "payment_too_large",
        `Ce versement dépasse le montant réclamé : il reste au plus ${batch.total - received} FDJ à recevoir.`,
        409,
        { max: batch.total - received },
      );
    if (input.amount < 0 && -input.amount > received - expected)
      throw new DomainError(
        "refund_too_large",
        `Somme à rendre à l'organisme : ${Math.max(0, received - expected)} FDJ au plus.`,
        409,
        { max: Math.max(0, received - expected) },
      );
    // Le même virement saisi deux fois ; une référence annulée peut être ressaisie. Le bordereau est verrouillé.
    const same = await tx.query(
      `select 1 from billing.payer_payments p where p.batch_id = $1 and lower(p.reference) = lower($2) and p.reverses is null
          and not exists (select 1 from billing.payer_payments r where r.reverses = p.id)`,
      [id, input.reference],
    );
    if (same.rowCount)
      throw new DomainError(
        "reference_exists",
        "Un versement avec cette référence est déjà enregistré sur ce bordereau.",
        409,
      );
    await tx.query(
      `insert into billing.payer_payments (batch_id, amount, reference, received_on, recorded_by, recorded_by_name)
       values ($1, $2, $3, $4, $5, $6)`,
      [id, input.amount, input.reference, input.receivedOn, ctx.user.id, ctx.user.name],
    );
    await audit(tx, ctx, "claim.payment", id, { number: batch.number, ...input });
    await refreshStatus(tx, id);
    return getBatch(tx, ctx, id);
  });
}

/** Une écriture fausse ne s'efface pas : une écriture inverse l'annule, avec son motif. */
export async function reversePayerPayment(
  db: Db,
  ctx: RequestContext,
  paymentId: string,
  reason: string,
): Promise<ClaimBatchDetail> {
  return withTransaction(db, async (tx) => {
    const found = await tx.query<{
      batch_id: string;
      amount: number;
      reference: string;
      reverses: string | null;
    }>("select batch_id, amount, reference, reverses from billing.payer_payments where id = $1", [
      paymentId,
    ]);
    const p = found.rows[0];
    if (!p) throw notFound("Versement");
    const batch = await lockBatch(tx, p.batch_id);
    const done = await tx.query("select 1 from billing.payer_payments where reverses = $1", [
      paymentId,
    ]);
    if (p.reverses || done.rowCount)
      throw new DomainError("already_reversed", "Cette écriture est déjà annulée.", 409);
    // Annuler un versement déjà en partie rendu donnerait une somme reçue négative ; annuler une somme rendue, un trop-reçu.
    const received = (await moneyOf(tx, batch.id)).received - p.amount;
    if (received < 0 || received > batch.total)
      throw new DomainError(
        "reversal_order",
        "Annulez d'abord les écritures suivantes : le total reçu deviendrait impossible.",
        409,
      );
    await tx.query(
      `insert into billing.payer_payments (batch_id, amount, reference, received_on, reverses, reason, recorded_by, recorded_by_name)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        batch.id,
        -p.amount,
        p.reference,
        localDate(new Date()),
        paymentId,
        reason,
        ctx.user.id,
        ctx.user.name,
      ],
    );
    await audit(tx, ctx, "claim.payment-reverse", batch.id, {
      number: batch.number,
      amount: p.amount,
      reference: p.reference,
      reason,
    });
    await refreshStatus(tx, batch.id);
    return getBatch(tx, ctx, batch.id);
  });
}

/* ------------------------------------------------------------------ avoir sur une facture réclamée */

/** Appelé par l'avoir, dans sa transaction : brouillon, la ligne part ; bordereau envoyé, elle est à régulariser. */
export async function creditClaimed(tx: Tx, ctx: RequestContext, invoiceId: string): Promise<void> {
  const found = await tx.query<{ id: string }>(
    "select id from billing.claims where invoice_id = $1",
    [invoiceId],
  );
  if (!found.rows[0]) return;
  const { batch, claim } = await lockClaim(tx, found.rows[0].id);
  if (batch.status === "draft") {
    await dropClaim(tx, batch.id, claim.id, claim.amount);
  } else {
    await tx.query("update billing.claims set credited_at = now() where id = $1", [claim.id]);
    await refreshStatus(tx, batch.id);
  }
  await audit(tx, ctx, "claim.credited", batch.id, {
    number: batch.number,
    invoiceNumber: claim.number,
    amount: claim.amount,
    removed: batch.status === "draft",
  });
}

/* ------------------------------------------------------------------ situation par organisme */

export const AGES = ["d30", "d60", "d90", "older"] as const;
type Age = (typeof AGES)[number];
const ageOf = (days: number): Age =>
  days <= 30 ? "d30" : days <= 60 ? "d60" : days <= 90 ? "d90" : "older";

export interface Receivable {
  payerCode: string;
  payerFr: string;
  payerAr: string;
  /** Factures payées par le patient et pas encore réclamées. */
  unclaimed: { count: number; amount: number; oldest: string | null };
  claimed: number;
  accepted: number;
  received: number;
  due: number;
  overpaid: number;
  /** Reste dû selon le nombre de jours écoulés depuis l'envoi du bordereau. */
  ages: Record<Age, number>;
}

export async function receivables(
  db: Db,
  today = localDate(new Date()),
): Promise<{ today: string; payers: Receivable[] }> {
  const names = await payerNames(db);
  const sent = (
    await db.query<BatchRow>(`${BATCHES} where b.status in ('sent', 'settled') order by b.number`)
  ).rows.map((r) => toBatch(r, names));
  const open = await db.query<{ payer_code: string; count: number; amount: string; oldest: Date }>(
    `select i.payer_code, count(*)::int as count, sum(i.payer_amount) as amount, min(i.paid_at) as oldest
       from billing.invoices i where ${CLAIMABLE} group by i.payer_code`,
  );
  const rows = new Map<string, Receivable>();
  const of = (code: string): Receivable => {
    const known = rows.get(code);
    if (known) return known;
    const made: Receivable = {
      payerCode: code,
      payerFr: names.get(code)?.nameFr ?? code,
      payerAr: names.get(code)?.nameAr ?? code,
      unclaimed: { count: 0, amount: 0, oldest: null },
      claimed: 0,
      accepted: 0,
      received: 0,
      due: 0,
      overpaid: 0,
      ages: { d30: 0, d60: 0, d90: 0, older: 0 },
    };
    rows.set(code, made);
    return made;
  };
  for (const o of open.rows)
    of(o.payer_code).unclaimed = {
      count: o.count,
      amount: Number(o.amount),
      oldest: localDate(o.oldest),
    };
  for (const b of sent) {
    const r = of(b.payerCode);
    r.claimed += b.total;
    r.accepted += b.accepted;
    r.received += b.received;
    r.due += b.due;
    r.overpaid += b.overpaid;
    r.ages[ageOf(daysBetween(b.sentOn as string, today))] += b.due;
  }
  return {
    today,
    payers: [...rows.values()].sort((a, b) => a.payerCode.localeCompare(b.payerCode)),
  };
}

export const receivablesCsv = (payers: readonly Receivable[]): string =>
  toCsv([
    [
      "organisme",
      "libelle",
      "a_reclamer",
      "reclame",
      "accepte",
      "recu",
      "reste_du",
      "0_30_jours",
      "31_60_jours",
      "61_90_jours",
      "plus_90_jours",
      "a_rendre",
    ],
    ...payers.map((p) => [
      p.payerCode,
      p.payerFr,
      p.unclaimed.amount,
      p.claimed,
      p.accepted,
      p.received,
      p.due,
      ...AGES.map((a) => p.ages[a]),
      p.overpaid,
    ]),
  ]);

/* ------------------------------------------------------------------ bordereau remis à l'organisme */

const DECISIONS: Record<ClaimStatus, string> = {
  pending: "en attente",
  accepted: "accepté",
  partial: "accepté en partie",
  rejected: "refusé",
};

/** Le fichier et la page sortent du CHU avec des noms de patients : chaque sortie est tracée. */
async function released(db: Db, ctx: RequestContext, id: string, format: "csv" | "print") {
  return withTransaction(db, async (tx) => {
    const batch = await getBatch(tx, ctx, id);
    if (batch.status === "cancelled")
      throw new DomainError("batch_cancelled", "Ce bordereau est annulé.", 409);
    await audit(tx, ctx, "claim.batch-export", id, { number: batch.number, format });
    return batch;
  });
}

export async function exportBatch(db: Db, ctx: RequestContext, id: string): Promise<string> {
  const b = await released(db, ctx, id, "csv");
  const named = can(ctx.user.roles, "patient:read");
  return toCsv([
    [
      "bordereau",
      "organisme",
      "facture",
      "date_paiement",
      ...(named ? ["identifiant", "patient"] : []),
      "total_facture",
      "part_patient",
      "montant_reclame",
      "decision",
      "montant_accepte",
      "motif",
      "avoir",
    ],
    ...b.claims.map((c) => [
      b.number,
      b.payerFr,
      c.invoiceNumber,
      c.paidOn,
      ...(named ? [c.patient?.identifier ?? "", c.patient?.name ?? ""] : []),
      c.total,
      c.patientAmount,
      c.amount,
      DECISIONS[c.status],
      c.acceptedAmount ?? "",
      c.reason ?? "",
      c.creditNote ?? "",
    ]),
  ]);
}

export async function printBatch(
  db: Db,
  ctx: RequestContext,
  id: string,
): Promise<{ html: string }> {
  return { html: renderClaimBatch(await released(db, ctx, id, "print")) };
}
