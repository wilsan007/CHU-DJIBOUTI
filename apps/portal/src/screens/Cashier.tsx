import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { api, ApiError } from "../api.ts";
import { t } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import { OrderTrace } from "../OrderTrace.tsx";
import { PrintDialog } from "../Print.tsx";
import { Quote } from "../Quote.tsx";
import { Revenue } from "../Revenue.tsx";
import {
  Btn,
  Empty,
  ErrorBox,
  Notice,
  PageHead,
  SearchBox,
  Skeleton,
  Tabs,
  confirmAction,
  fdj,
  useLive,
  useLiveFor,
} from "../ui.tsx";

interface Invoice {
  id: string;
  number: string;
  status: "pending" | "paid" | "credited";
  orderId: string | null;
  orderNumber: string | null;
  patientAmount: number;
  amountDue: number;
  discount: { amount: number; percent: number | null } | null;
  patient?: { name: string; identifier: string };
  receipt?: { number: string; prints: number };
}
interface Paid {
  invoice: Invoice;
  receiptNumber: string;
  change: number;
}

const TABS = ["pay", "invoices", "quote", "reports"] as const;

export function Cashier(): ReactNode {
  const [tab, setTab] = useState<(typeof TABS)[number]>("pay");
  return (
    <section>
      <PageHead title={t("cashier.title")} />
      <Tabs
        name={t("cashier.title")}
        tabs={TABS}
        current={tab}
        onPick={setTab}
        label={(x) => t(`cashier.tab.${x}`)}
      />
      {tab === "pay" && <Desk />}
      {tab === "invoices" && <Invoices />}
      {tab === "quote" && <Quote />}
      {tab === "reports" && <Revenue />}
    </section>
  );
}

/** Après un paiement en bas de liste, le reçu et la monnaie à rendre doivent être sous les yeux. */
const reveal = (el: HTMLElement | null): void => el?.scrollIntoView({ block: "center" });

/** Impression demandée d'un clic : la page arrive du serveur, puis s'ouvre. Jamais au chargement, qui compterait un duplicata. */
function usePrint(): {
  run: (title: string, load: () => Promise<{ html: string }>) => Promise<void>;
  error: unknown;
  dialog: ReactNode;
} {
  const [page, setPage] = useState<{ title: string; html: string } | null>(null);
  const [error, setError] = useState<unknown>(null);
  return {
    error,
    run: async (title, load) => {
      setError(null);
      try {
        setPage({ title, html: (await load()).html });
      } catch (e) {
        setError(e);
      }
    },
    dialog: page && (
      <PrintDialog title={page.title} html={page.html} onClose={() => setPage(null)} />
    ),
  };
}

const loadReceipt = (invoiceId: string) =>
  api<{ html: string }>(`/api/billing/invoices/${invoiceId}/receipt/print`, { method: "POST" });

/** Juste après le paiement, les tickets partent aux services en une seconde ou deux : on laisse ce temps au bon. */
async function loadVoucher(orderId: string): Promise<{ html: string }> {
  for (let tries = 0; ; tries += 1) {
    try {
      return await api<{ html: string }>(`/api/service-orders/${orderId}/voucher/print`, {
        method: "POST",
      });
    } catch (e) {
      if (!(e instanceof ApiError) || e.code !== "payment_required" || tries >= 5) throw e;
      await new Promise((done) => setTimeout(done, 1000));
    }
  }
}

function Desk(): ReactNode {
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<unknown>(null);
  /** Un écart de caisse se recopie : il reste affiché. Un reçu ou un avoir passe en message flottant. */
  const [notice, setNotice] = useState<{ text: string; keep: boolean }>({ text: "", keep: false });

  const [last, setLast] = useState<Paid | null>(null);
  const [closed, setClosed] = useState<string | null>(null);
  const print = usePrint();

  const live = useLive(
    useCallback(async () => {
      const [s, i] = await Promise.all([
        api<{ session: { id: string } | null }>("/api/billing/cash-sessions/current"),
        api<{ invoices: Invoice[] }>("/api/billing/invoices?status=pending&limit=200"),
      ]);
      return { session: s.session, invoices: i.invoices };
    }, []),
    5000,
  );
  const load = live.reload;
  const session = live.data?.session;
  const invoices = live.data?.invoices ?? [];

  const needle = filter.trim().toLowerCase();
  const shown = invoices.filter(
    (i) =>
      !needle ||
      `${i.number} ${i.patient?.name ?? ""} ${i.patient?.identifier ?? ""} ${i.orderNumber ?? ""}`
        .toLowerCase()
        .includes(needle),
  );

  const open = async (): Promise<void> => {
    setError(null);
    try {
      await api("/api/billing/cash-sessions/open", { method: "POST" });
      await load();
    } catch (e) {
      setError(e);
    }
  };

  return (
    <div className="stack">
      {session && (
        <p>
          <span className="flag ok">{t("cashier.sessionOpen")}</span>
        </p>
      )}
      <ErrorBox error={error ?? live.error ?? print.error} />
      <Notice keep={notice.keep}>{notice.text}</Notice>
      {closed && (
        <div className="actions">
          <button
            className="primary"
            data-print-session
            onClick={() =>
              void print.run(t("till.sheet"), () =>
                api<{ html: string }>(`/api/billing/cash-sessions/${closed}/print`),
              )
            }
          >
            <Icon name="print" size={18} />
            {t("cashier.close.print")}
          </button>
        </div>
      )}
      {last && (
        <div key={last.receiptNumber} ref={reveal} className="card last-paid" data-last-payment>
          <p className="item">
            <strong className="grow">
              {t("cashier.last", {
                name: last.invoice.patient?.name ?? "",
                receipt: last.receiptNumber,
              })}
            </strong>
            {last.change > 0 && (
              <span className="change" data-change>
                {t("cashier.change")} <strong>{fdj(last.change)}</strong>
              </span>
            )}
          </p>
          <div className="actions">
            <button
              className="primary"
              data-print-receipt
              onClick={() =>
                void print.run(t("cashier.receipt"), () => loadReceipt(last.invoice.id))
              }
            >
              <Icon name="print" size={18} />
              {t("cashier.receipt.print")}
            </button>
            {last.invoice.orderId && (
              <button
                data-print-voucher
                onClick={() =>
                  void print.run(t("cashier.voucher"), () =>
                    loadVoucher(last.invoice.orderId as string),
                  )
                }
              >
                <Icon name="print" size={18} />
                {t("cashier.voucher.print")}
              </button>
            )}
            <button onClick={() => setLast(null)}>{t("common.close")}</button>
          </div>
        </div>
      )}
      {print.dialog}
      {session === null && (
        <div className="warn session-closed" data-no-session>
          <p>
            <strong>{t("cashier.needSession")}</strong>
          </p>
          <button className="primary" onClick={() => void open()}>
            {t("cashier.openSession")}
          </button>
        </div>
      )}
      <div className="cash-bar" data-cashier-bar>
        <SearchBox
          type="search"
          aria-label={t("cashier.filter")}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {live.data && (
          <p className="cash-total">
            {t("cashier.count", {
              n: shown.length,
              total: fdj(shown.reduce((a, i) => a + i.amountDue, 0)),
            })}
          </p>
        )}
      </div>
      {!live.data && !live.error && <Skeleton rows={4} />}
      {live.data && invoices.length === 0 && (
        <div className="card">
          <Empty icon="cashier">{t("cashier.empty")}</Empty>
        </div>
      )}
      {invoices.length > 0 && shown.length === 0 && (
        <div className="card">
          <Empty icon="search">{t("common.noMatch", { q: filter.trim() })}</Empty>
        </div>
      )}
      <div className="grid">
        {shown.map((inv) => (
          <InvoiceCard
            key={inv.id}
            invoice={inv}
            canPay={!!session}
            onChanged={load}
            onPaid={(r) => {
              setLast(r);
              setClosed(null);
              setNotice({ text: t("cashier.paid", { receipt: r.receiptNumber }), keep: false });
              void load();
            }}
          />
        ))}
      </div>
      <div className="cash-foot">
        {session && (
          <CloseSession
            sessionId={session.id}
            onClosed={(text) => {
              setLast(null);
              setClosed(session.id);
              setNotice({ text, keep: true });
              void load();
            }}
          />
        )}
      </div>
    </div>
  );
}

function CloseSession({
  sessionId,
  onClosed,
}: {
  sessionId: string;
  onClosed: (message: string) => void;
}): ReactNode {
  const [counted, setCounted] = useState("");
  const [error, setError] = useState<unknown>(null);
  const close = async (): Promise<void> => {
    if (
      !(await confirmAction(
        t("confirm.closeCash", { counted: Number(counted).toLocaleString("fr-FR") }),
        t("cashier.close.go"),
      ))
    )
      return;
    setError(null);
    try {
      const r = await api<{ expectedCash: number; countedCash: number; difference: number }>(
        `/api/billing/cash-sessions/${sessionId}/close`,
        { method: "POST", body: { countedCash: Number(counted) } },
      );
      onClosed(
        t("cashier.close.done", {
          expected: r.expectedCash,
          counted: r.countedCash,
          difference: r.difference,
        }),
      );
    } catch (e) {
      setError(e);
    }
  };
  return (
    <details className="card" data-close-session>
      <summary>{t("cashier.close.title")}</summary>
      <div className="inline">
        <input
          aria-label={t("cashier.close.counted")}
          placeholder={t("cashier.close.counted")}
          inputMode="numeric"
          value={counted}
          onChange={(e) => setCounted(e.target.value.replace(/\D/g, ""))}
        />
        <Btn
          className="primary"
          why={counted === "" ? t("why.counted") : null}
          onClick={() => void close()}
        >
          {t("cashier.close.go")}
        </Btn>
      </div>
      <ErrorBox error={error} />
    </details>
  );
}

/** Retrouver une facture : reçu ou duplicata, bon de prestations, suivi de la demande, avoir. */
function Invoices(): ReactNode {
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [notice, setNotice] = useState("");
  const [traced, setTraced] = useState<string | null>(null);
  const print = usePrint();
  useEffect(() => {
    const timer = setTimeout(() => setQ(text.trim().length >= 2 ? text.trim() : ""), 300);
    return () => clearTimeout(timer);
  }, [text]);
  const live = useLiveFor(
    useCallback(
      async () =>
        (
          await api<{ invoices: Invoice[] }>(
            q
              ? `/api/billing/invoices?newest=true&limit=50&q=${encodeURIComponent(q)}`
              : "/api/billing/invoices?status=paid&newest=true&limit=20",
          )
        ).invoices,
      [q],
    ),
    15_000,
  );
  const printed = async (title: string, load: () => Promise<{ html: string }>): Promise<void> => {
    await print.run(title, load);
    void live.reload();
  };
  return (
    <div className="stack" data-credit-section>
      <Notice keep>{notice}</Notice>
      <SearchBox
        type="search"
        aria-label={t("invoices.search")}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <p className="muted">{q ? t("invoices.hint") : t("invoices.recent")}</p>
      <ErrorBox error={print.error ?? live.error} />
      {!live.data && !live.error && <Skeleton rows={4} />}
      {live.data?.length === 0 && (
        <div className="card">
          <Empty icon="search">{q ? t("common.noMatch", { q }) : t("common.none")}</Empty>
        </div>
      )}
      {live.data && live.data.length > 0 && (
        <ul className="plain stack">
          {live.data.map((inv) => (
            <InvoiceRow
              key={inv.id}
              invoice={inv}
              onReceipt={() => void printed(t("cashier.receipt"), () => loadReceipt(inv.id))}
              onVoucher={() =>
                void printed(t("cashier.voucher"), () => loadVoucher(inv.orderId as string))
              }
              onTrace={() => setTraced(inv.orderId)}
              onCredited={(n) => {
                setNotice(t("cashier.credit.done", { number: n }));
                void live.reload();
              }}
            />
          ))}
        </ul>
      )}
      {print.dialog}
      {traced && <OrderTrace orderId={traced} onClose={() => setTraced(null)} />}
    </div>
  );
}

function InvoiceRow({
  invoice,
  onReceipt,
  onVoucher,
  onTrace,
  onCredited,
}: {
  invoice: Invoice;
  onReceipt: () => void;
  onVoucher: () => void;
  onTrace: () => void;
  onCredited: (creditNumber: string) => void;
}): ReactNode {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<unknown>(null);
  const credit = async (): Promise<void> => {
    if (
      !(await confirmAction(
        t("confirm.credit", { number: invoice.number }),
        t("cashier.credit.go"),
      ))
    )
      return;
    setError(null);
    try {
      const r = await api<{ creditNote: { number: string } }>(
        `/api/billing/invoices/${invoice.id}/credit-note`,
        { method: "POST", body: { reason } },
      );
      onCredited(r.creditNote.number);
    } catch (e) {
      setError(e);
    }
  };
  const prints = invoice.receipt?.prints ?? 0;
  return (
    <li
      className="card"
      data-paid-invoice={invoice.status === "paid" ? invoice.number : undefined}
      data-invoice-row={invoice.number}
    >
      <p className="item">
        <span className="code">{invoice.number}</span>
        <span className="grow">
          {invoice.patient?.name}{" "}
          <span className="muted">
            <span className="code">{invoice.patient?.identifier}</span>
          </span>
        </span>
        <span className={invoice.status === "paid" ? "flag ok" : "flag abnormal"}>
          {t(`invoice.status.${invoice.status}`)}
        </span>
        <strong>{fdj(invoice.amountDue)}</strong>
      </p>
      <p className="muted">
        {invoice.receipt && (
          <>
            {t("cashier.receipt")} <span className="code">{invoice.receipt.number}</span>
          </>
        )}
        {invoice.receipt && invoice.orderNumber && " · "}
        {invoice.orderNumber && t("cashier.order", { number: invoice.orderNumber })}
      </p>
      <div className="actions">
        {invoice.receipt && (
          <button onClick={onReceipt} data-print-receipt>
            <Icon name="print" size={18} />
            {prints > 0
              ? t("cashier.receipt.duplicate", { n: prints })
              : t("cashier.receipt.print")}
          </button>
        )}
        {invoice.orderId && invoice.status === "paid" && (
          <button onClick={onVoucher} data-print-voucher>
            <Icon name="print" size={18} />
            {t("cashier.voucher.print")}
          </button>
        )}
        {invoice.orderId && (
          <button onClick={onTrace} data-open-trace>
            {t("trace.open")}
          </button>
        )}
      </div>
      {invoice.status === "paid" && (
        <details data-credit>
          <summary>{t("cashier.credit.title")}</summary>
          <p className="muted">{t("cashier.credit.hint")}</p>
          <div className="inline">
            <input
              aria-label={t("cashier.credit.reason")}
              placeholder={t("cashier.credit.reason")}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <Btn
              why={reason.trim().length < 5 ? t("why.reason", { n: 5 }) : null}
              onClick={() => void credit()}
            >
              {t("cashier.credit.go")}
            </Btn>
          </div>
        </details>
      )}
      <ErrorBox error={error} />
    </li>
  );
}

function InvoiceCard({
  invoice,
  canPay,
  onChanged,
  onPaid,
}: {
  invoice: Invoice;
  canPay: boolean;
  onChanged: () => Promise<void>;
  onPaid: (paid: Paid) => void;
}): ReactNode {
  const [unit, setUnit] = useState<"percent" | "amount">("percent");
  const [discountText, setDiscountText] = useState("");
  const [received, setReceived] = useState("");
  const [reason, setReason] = useState("");
  const [method, setMethod] = useState("cash");
  const [error, setError] = useState<unknown>(null);

  const discountValue = Number(discountText.replace(",", "."));
  const cash = method === "cash" && invoice.amountDue > 0;
  // Champ vide : l'appoint exact.
  const given = received === "" ? invoice.amountDue : Number(received);
  const change = cash ? given - invoice.amountDue : 0;

  const discount = async (): Promise<void> => {
    setError(null);
    try {
      await api(`/api/billing/invoices/${invoice.id}/discount`, {
        method: "POST",
        body: { [unit]: discountValue, reason },
      });
      setDiscountText("");
      await onChanged();
    } catch (e) {
      setError(e);
    }
  };
  const pay = async (): Promise<void> => {
    setError(null);
    try {
      const r = await api<{ payment: { receiptNumber: string }; change: number }>(
        `/api/billing/invoices/${invoice.id}/pay`,
        {
          method: "POST",
          body: {
            method: invoice.amountDue === 0 ? "exempt" : method,
            ...(cash ? { receivedAmount: given } : {}),
          },
        },
      );
      onPaid({ invoice, receiptNumber: r.payment.receiptNumber, change: r.change });
    } catch (e) {
      setError(e);
    }
  };

  const group = useId();
  return (
    <article className="card invoice" data-invoice={invoice.number}>
      <div className="invoice-head">
        <div>
          <h2>{invoice.patient?.name}</h2>
          <p className="muted">
            <span className="code">{invoice.patient?.identifier}</span>
          </p>
        </div>
        <p className="muted invoice-ref">
          {t("cashier.invoice")} <span className="code">{invoice.number}</span>
          {invoice.orderNumber && (
            <>
              <br />
              {t("cashier.order", { number: invoice.orderNumber })}
            </>
          )}
        </p>
      </div>
      <p className="amount">
        <span>{t("cashier.due")}</span>
        <strong>{fdj(invoice.amountDue)}</strong>
      </p>
      {invoice.discount && (
        <p className="muted">
          {t("cashier.discount")} : {fdj(invoice.discount.amount)}
        </p>
      )}
      <div className="segmented" role="radiogroup" aria-label={t("cashier.method")}>
        {["cash", "mobile", "card"].map((m) => (
          <label key={m}>
            <input
              type="radio"
              name={group}
              value={m}
              checked={method === m}
              onChange={() => setMethod(m)}
            />
            {t(`cashier.method.${m}`)}
          </label>
        ))}
      </div>
      {cash && (
        <div className="received">
          <input
            aria-label={t("cashier.received")}
            placeholder={t("cashier.received")}
            inputMode="numeric"
            value={received}
            onChange={(e) => setReceived(e.target.value.replace(/\D/g, ""))}
            data-received
          />
          {change > 0 && (
            <span className="change">
              {t("cashier.change")} <strong>{fdj(change)}</strong>
            </span>
          )}
        </div>
      )}
      <div className="pay">
        <Btn
          className="primary"
          why={
            !canPay
              ? t("cashier.needSession")
              : change < 0
                ? t("why.received", { missing: fdj(-change) })
                : null
          }
          onClick={() => void pay()}
        >
          {t("cashier.pay")} {fdj(invoice.amountDue)}
        </Btn>
      </div>
      <details className="discount">
        <summary>{t("cashier.discount")}</summary>
        <div className="inline">
          <select
            aria-label={t("cashier.discountUnit")}
            value={unit}
            onChange={(e) => {
              setUnit(e.target.value as "percent" | "amount");
              setDiscountText("");
            }}
            data-discount-unit
          >
            <option value="percent">{t("cashier.discountPercent")}</option>
            <option value="amount">{t("cashier.discountAmount")}</option>
          </select>
          <input
            aria-label={t(
              unit === "percent" ? "cashier.discountPercent" : "cashier.discountAmount",
            )}
            placeholder={t(
              unit === "percent" ? "cashier.discountPercent" : "cashier.discountAmount",
            )}
            inputMode={unit === "percent" ? "decimal" : "numeric"}
            value={discountText}
            onChange={(e) =>
              setDiscountText(
                unit === "percent" ? e.target.value : e.target.value.replace(/\D/g, ""),
              )
            }
          />
          <input
            aria-label={t("common.reason")}
            placeholder={t("common.reason")}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <Btn
            onClick={() => void discount()}
            why={
              discountText === "" || Number.isNaN(discountValue) || reason.trim().length < 3
                ? t("why.fields")
                : null
            }
          >
            {t("cashier.apply")}
          </Btn>
        </div>
      </details>
      <ErrorBox error={error} />
    </article>
  );
}
