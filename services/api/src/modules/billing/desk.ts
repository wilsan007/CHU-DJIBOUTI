import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { can } from "../../auth/permissions.ts";
import { localDays } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { requirePayer } from "../catalog/service.ts";
import { requireActivePatient } from "../identity/interface.ts";
import { renderQuote, renderReceipt, renderSession, type SessionDocument } from "./print.ts";
import { getReceipt, quote, type CashSession } from "./service.ts";

/* ------------------------------------------------------------------ reçu et duplicata */

/**
 * Imprime le reçu. La première impression est l'original ; toutes les suivantes sont des duplicatas numérotés, quel que soit
 * l'agent : un même paiement ne donne jamais deux originaux.
 */
export async function printReceipt(
  db: Db,
  ctx: RequestContext,
  invoiceId: string,
): Promise<{ html: string; copy: number }> {
  return withTransaction(db, async (tx) => {
    // Deux impressions simultanées : la seconde attend et reçoit un duplicata.
    await tx.query("select 1 from billing.invoices where id = $1 for update", [invoiceId]);
    const receipt = await getReceipt(tx, invoiceId);
    const payment = await tx.query<{ id: string; copies: number }>(
      `select p.id, (select count(*)::int from billing.receipt_prints r where r.payment_id = p.id) as copies
         from billing.payments p where p.invoice_id = $1`,
      [invoiceId],
    );
    const { id: paymentId, copies: copy } = payment.rows[0] as { id: string; copies: number };
    const printed = await tx.query<{ printed_at: Date }>(
      `insert into billing.receipt_prints (payment_id, copy, printed_by, printed_by_name)
       values ($1, $2, $3, $4) returning printed_at`,
      [paymentId, copy, ctx.user.id, ctx.user.name],
    );
    const credit = await tx.query<{ number: string }>(
      "select number from billing.invoices where credit_of = $1 and kind = 'credit_note'",
      [invoiceId],
    );
    await writeAudit(tx, ctx, {
      action: "receipt.print",
      entityType: "invoice",
      entityId: invoiceId,
      ...(receipt.patient ? { patientId: receipt.patient.id } : {}),
      detail: { receiptNumber: receipt.receiptNumber, copy },
    });
    return {
      copy,
      html: renderReceipt(
        { ...receipt, creditNoteNumber: credit.rows[0]?.number ?? null },
        {
          copy,
          by: ctx.user.name ?? ctx.user.id,
          at: (printed.rows[0] as { printed_at: Date }).printed_at.toISOString(),
        },
      ),
    };
  });
}

/* ------------------------------------------------------------------ devis */

/** Devis imprimable : rien n'est enregistré dans la facturation ; s'il est remis à un patient, l'impression est tracée. */
export async function printQuote(
  db: Db,
  ctx: RequestContext,
  input: {
    payerCode: string;
    items: { actCode: string; quantity: number }[];
    patientId?: string | undefined;
  },
): Promise<{ html: string }> {
  return withTransaction(db, async (tx) => {
    const payer = await requirePayer(tx, input.payerCode);
    const patient = input.patientId ? await requireActivePatient(tx, input.patientId) : null;
    const result = await quote(tx, input);
    if (patient)
      await writeAudit(tx, ctx, {
        action: "quote.print",
        entityType: "quote",
        patientId: patient.id,
        detail: { total: result.total, patientAmount: result.patientAmount },
      });
    return {
      html: renderQuote({
        ...result,
        at: new Date().toISOString(),
        payer,
        patient,
        by: ctx.user.name ?? ctx.user.id,
      }),
    };
  });
}

/* ------------------------------------------------------------------ caisses */

export interface SessionReport extends CashSession {
  cashierName: string | null;
  receipts: number;
  collected: number;
}

interface Row {
  id: string;
  cashier_id: string;
  cashier_name: string | null;
  opened_at: Date;
  closed_at: Date | null;
  expected_cash: number | null;
  counted_cash: number | null;
  difference: number | null;
}
const COLUMNS =
  "s.id, s.cashier_id, s.cashier_name, s.opened_at, s.closed_at, s.expected_cash, s.counted_cash, s.difference";

/** La direction et l'administration voient toutes les caisses ; la personne qui encaisse ne voit que les siennes. */
const seesAll = (ctx: RequestContext): boolean =>
  can(ctx.user.roles, "dashboard:read") || can(ctx.user.roles, "admin:manage");

export async function listCashSessions(
  db: Db,
  ctx: RequestContext,
  range: { from: string; to: string },
): Promise<SessionReport[]> {
  const res = await db.query<Row & { receipts: number; collected: number }>(
    `select ${COLUMNS}, count(p.id)::int as receipts, coalesce(sum(p.amount), 0)::int as collected
       from billing.cash_sessions s left join billing.payments p on p.cash_session_id = s.id
      where ${localDays("s.opened_at", "$1", "$2")} and ($3::text is null or s.cashier_id = $3)
      group by s.id order by s.opened_at desc limit 500`,
    [range.from, range.to, seesAll(ctx) ? null : ctx.user.id],
  );
  return res.rows.map((r) => ({
    id: r.id,
    cashierId: r.cashier_id,
    cashierName: r.cashier_name,
    openedAt: r.opened_at.toISOString(),
    closedAt: r.closed_at ? r.closed_at.toISOString() : null,
    expectedCash: r.expected_cash,
    countedCash: r.counted_cash,
    difference: r.difference,
    receipts: r.receipts,
    collected: r.collected,
  }));
}

async function sessionDocument(db: Db | Tx, r: Row): Promise<SessionDocument> {
  const methods = await db.query<{ method: string; receipts: number; amount: number }>(
    `select method, count(*)::int as receipts, sum(amount)::int as amount
       from billing.payments where cash_session_id = $1 group by method order by method`,
    [r.id],
  );
  // Un avoir n'est pas rattaché à une caisse : ce sont ceux que cette personne a émis entre l'ouverture et la clôture.
  const credits = await db.query<{ count: number; amount: number; cash: number }>(
    `select count(*)::int as count, coalesce(sum(-c.patient_amount), 0)::int as amount,
            coalesce(sum(-c.patient_amount) filter (where p.method = 'cash'), 0)::int as cash
       from billing.invoices c join billing.payments p on p.invoice_id = c.credit_of
      where c.kind = 'credit_note' and c.issued_by = $1 and c.issued_at >= $2 and c.issued_at <= $3`,
    [r.cashier_id, r.opened_at, r.closed_at],
  );
  const c = credits.rows[0] as { count: number; amount: number; cash: number };
  return {
    cashierId: r.cashier_id,
    cashierName: r.cashier_name,
    openedAt: r.opened_at.toISOString(),
    closedAt: (r.closed_at as Date).toISOString(),
    expectedCash: r.expected_cash ?? 0,
    countedCash: r.counted_cash ?? 0,
    difference: r.difference ?? 0,
    methods: methods.rows,
    credits: { count: c.count, amount: c.amount, cashAmount: c.cash },
  };
}

/** Fiche de clôture : seulement après la clôture, pour que les espèces soient comptées sans connaître le montant attendu. */
export async function printCashSession(
  db: Db,
  ctx: RequestContext,
  id: string,
): Promise<{ html: string }> {
  const found = await db.query<Row>(
    `select ${COLUMNS} from billing.cash_sessions s where s.id = $1`,
    [id],
  );
  const r = found.rows[0];
  if (!r) throw notFound("Session de caisse");
  if (r.cashier_id !== ctx.user.id && !seesAll(ctx))
    throw new DomainError("forbidden", "Cette caisse n'est pas la vôtre.", 403);
  if (!r.closed_at)
    throw new DomainError(
      "cash_session_not_closed",
      "Clôturez la caisse avant d'imprimer sa fiche.",
      409,
    );
  return { html: renderSession(await sessionDocument(db, r)) };
}
