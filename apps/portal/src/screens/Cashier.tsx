import { useCallback, useId, useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { t } from "../i18n.ts";
import {
  Btn,
  Empty,
  ErrorBox,
  Notice,
  PageHead,
  SearchBox,
  Skeleton,
  confirmAction,
  fdj,
  useLive,
} from "../ui.tsx";

interface Invoice {
  id: string;
  number: string;
  orderNumber: string | null;
  patientAmount: number;
  amountDue: number;
  discount: { amount: number; percent: number | null } | null;
  patient?: { name: string; identifier: string };
}

export function Cashier(): ReactNode {
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<unknown>(null);
  /** Un écart de caisse se recopie : il reste affiché. Un reçu ou un avoir passe en message flottant. */
  const [notice, setNotice] = useState<{ text: string; keep: boolean }>({ text: "", keep: false });

  const live = useLive(
    useCallback(async () => {
      const [s, i, p] = await Promise.all([
        api<{ session: { id: string } | null }>("/api/billing/cash-sessions/current"),
        api<{ invoices: Invoice[] }>("/api/billing/invoices?status=pending&limit=200"),
        api<{ invoices: Invoice[] }>("/api/billing/invoices?status=paid&newest=true&limit=20"),
      ]);
      return { session: s.session, invoices: i.invoices, paid: p.invoices };
    }, []),
    5000,
  );
  const load = live.reload;
  const session = live.data?.session;
  const invoices = live.data?.invoices ?? [];
  const paid = live.data?.paid ?? [];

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
    <section>
      <PageHead title={t("cashier.title")}>
        {session && <span className="flag ok">{t("cashier.sessionOpen")}</span>}
      </PageHead>
      <div className="stack">
        <ErrorBox error={error ?? live.error} />
        <Notice keep={notice.keep}>{notice.text}</Notice>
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
                setNotice({ text: t("cashier.paid", { receipt: r }), keep: false });
                void load();
              }}
            />
          ))}
        </div>
        <div className="cash-foot">
          <details className="card" data-credit-section>
            <summary>{t("cashier.credit.title")}</summary>
            <p className="muted">{t("cashier.credit.hint")}</p>
            {paid.length === 0 && <p className="muted">{t("common.none")}</p>}
            <ul className="plain">
              {paid.map((inv) => (
                <PaidRow
                  key={inv.id}
                  invoice={inv}
                  onCredited={(n) => {
                    setNotice({ text: t("cashier.credit.done", { number: n }), keep: true });
                    void load();
                  }}
                />
              ))}
            </ul>
          </details>
          {session && (
            <CloseSession
              sessionId={session.id}
              onClosed={(text) => {
                setNotice({ text, keep: true });
                void load();
              }}
            />
          )}
        </div>
      </div>
    </section>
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

function PaidRow({
  invoice,
  onCredited,
}: {
  invoice: Invoice;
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
  return (
    <li data-paid-invoice={invoice.number}>
      <p className="item">
        <span className="code">{invoice.number}</span>
        <span className="grow">{invoice.patient?.name}</span>
        <strong>{fdj(invoice.patientAmount)}</strong>
      </p>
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
  onPaid: (receipt: string) => void;
}): ReactNode {
  const [percent, setPercent] = useState("");
  const [reason, setReason] = useState("");
  const [method, setMethod] = useState("cash");
  const [error, setError] = useState<unknown>(null);

  const discount = async (): Promise<void> => {
    setError(null);
    try {
      await api(`/api/billing/invoices/${invoice.id}/discount`, {
        method: "POST",
        body: { percent: Number(percent), reason },
      });
      setPercent("");
      await onChanged();
    } catch (e) {
      setError(e);
    }
  };
  const pay = async (): Promise<void> => {
    setError(null);
    try {
      const r = await api<{ payment: { receiptNumber: string } }>(
        `/api/billing/invoices/${invoice.id}/pay`,
        {
          method: "POST",
          body: {
            method: invoice.amountDue === 0 ? "exempt" : method,
            ...(method === "cash" ? { receivedAmount: invoice.amountDue } : {}),
          },
        },
      );
      onPaid(r.payment.receiptNumber);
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
      <div className="pay">
        <Btn
          className="primary"
          why={!canPay ? t("cashier.needSession") : null}
          onClick={() => void pay()}
        >
          {t("cashier.pay")} {fdj(invoice.amountDue)}
        </Btn>
      </div>
      <details className="discount">
        <summary>{t("cashier.discount")}</summary>
        <div className="inline">
          <input
            aria-label={t("cashier.discountPercent")}
            placeholder={t("cashier.discountPercent")}
            inputMode="decimal"
            value={percent}
            onChange={(e) => setPercent(e.target.value)}
          />
          <input
            aria-label={t("common.reason")}
            placeholder={t("common.reason")}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <Btn
            onClick={() => void discount()}
            why={!percent || reason.trim().length < 3 ? t("why.fields") : null}
          >
            {t("cashier.apply")}
          </Btn>
        </div>
      </details>
      <ErrorBox error={error} />
    </article>
  );
}
