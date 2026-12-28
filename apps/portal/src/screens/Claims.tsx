import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, saveCsv } from "../api.ts";
import { showDate, showTime, todayLocal, VoidDialog } from "../care.tsx";
import { label, t } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import { PrintDialog } from "../Print.tsx";
import {
  Capped,
  Btn,
  Callout,
  Empty,
  ErrorBox,
  Modal,
  Notice,
  PageHead,
  ScrollTable,
  Skeleton,
  Split,
  Tabs,
  confirmAction,
  fdj,
  useLive,
  useLiveFor,
} from "../ui.tsx";

/** Créances des organismes payeurs : ce qui reste à réclamer, les bordereaux envoyés, les décisions et les versements. */

type BatchStatus = "draft" | "sent" | "settled" | "cancelled";
type ClaimStatus = "pending" | "accepted" | "partial" | "rejected";
interface Payer {
  payerCode: string;
  payerFr: string;
  payerAr: string;
}
interface Receivable extends Payer {
  unclaimed: { count: number; amount: number; oldest: string | null };
  claimed: number;
  accepted: number;
  received: number;
  due: number;
  overpaid: number;
  ages: Record<(typeof AGES)[number], number>;
}
interface Batch extends Payer {
  id: string;
  number: string;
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
  pending: number;
  credited: number;
  accepted: number;
  received: number;
  due: number;
  overpaid: number;
}
interface Person {
  identifier: string;
  name: string;
}
interface Claim {
  id: string;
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
  patient?: Person;
}
interface Payment {
  id: string;
  amount: number;
  reference: string;
  receivedOn: string;
  recordedBy: string;
  reversed: boolean;
  reversal: boolean;
  reason: string | null;
}
interface Detail extends Batch {
  claims: Claim[];
  payments: Payment[];
}

const AGES = ["d30", "d60", "d90", "older"] as const;
const TABS = ["situation", "prepare", "batches"] as const;
const BATCH_FLAG = {
  draft: "flag",
  sent: "flag abnormal",
  settled: "flag ok",
  cancelled: "flag",
} as const;
const CLAIM_FLAG = {
  pending: "flag",
  accepted: "flag ok",
  partial: "flag abnormal",
  rejected: "flag critical",
} as const;
const PAGE = 100;
const payerName = (p: Payer): string => label(p.payerFr, p.payerAr);
/** Montant saisi, avec ou sans espaces ; `NaN` si ce n'est pas un entier positif. */
const francs = (s: string): number => {
  const digits = s.replace(/\s/g, "");
  return /^\d{1,10}$/.test(digits) && Number(digits) > 0 ? Number(digits) : Number.NaN;
};

export function Claims(): ReactNode {
  const [tab, setTab] = useState<(typeof TABS)[number]>("situation");
  const [payer, setPayer] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const situation = useLive(
    useCallback(
      async () => (await api<{ payers: Receivable[] }>("/api/billing/receivables")).payers,
      [],
    ),
    60_000,
  );
  return (
    <section>
      <PageHead title={t("claims.title")} sub={t("claims.sub")} />
      <Tabs
        name={t("claims.title")}
        tabs={TABS}
        current={tab}
        onPick={(x) => {
          setTab(x);
          void situation.reload();
        }}
        label={(x) => t(`claims.tab.${x}`)}
      />
      {tab !== "batches" && <ErrorBox error={situation.error} />}
      {tab !== "batches" && !situation.data && !situation.error && <Skeleton rows={5} />}
      {tab === "situation" && situation.data && (
        <Situation
          rows={situation.data}
          onPrepare={(code) => {
            setPayer(code);
            setTab("prepare");
          }}
        />
      )}
      {tab === "prepare" && situation.data && (
        <Prepare
          payers={situation.data.filter((p) => p.unclaimed.count > 0)}
          payer={payer}
          onPayer={setPayer}
          onCreated={(id) => {
            setOpen(id);
            setTab("batches");
            void situation.reload();
          }}
        />
      )}
      {tab === "batches" && <Batches open={open} onOpen={setOpen} />}
    </section>
  );
}

/* ------------------------------------------------------------------ situation */

function Situation({
  rows,
  onPrepare,
}: {
  rows: Receivable[];
  onPrepare: (payerCode: string) => void;
}): ReactNode {
  const [error, setError] = useState<unknown>(null);
  const sum = (f: (r: Receivable) => number): number => rows.reduce((n, r) => n + f(r), 0);
  const over = rows.some((r) => r.overpaid > 0);
  const columns: { key: string; name: string; of: (r: Receivable) => number }[] = [
    { key: "unclaimed", name: t("claims.unclaimed"), of: (r) => r.unclaimed.amount },
    { key: "claimed", name: t("claims.claimed"), of: (r) => r.claimed },
    { key: "accepted", name: t("claims.accepted"), of: (r) => r.accepted },
    { key: "received", name: t("claims.received"), of: (r) => r.received },
    { key: "due", name: t("claims.due"), of: (r) => r.due },
    ...(over
      ? [{ key: "overpaid", name: t("claims.overpaid"), of: (r: Receivable) => r.overpaid }]
      : []),
  ];
  const table = (name: string, cols: typeof columns, action: boolean): ReactNode => (
    <ScrollTable name={name}>
      <table className="table stacked">
        <thead>
          <tr>
            <th>{t("claims.payer")}</th>
            {cols.map((c) => (
              <th key={c.key} className="num">
                {c.name}
              </th>
            ))}
            {action && <th>{t("care.action")}</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.payerCode} data-payer={action ? r.payerCode : undefined}>
              <td>
                <strong>{payerName(r)}</strong>
              </td>
              {cols.map((c) => (
                <td key={c.key} className="num" data-label={c.name} data-col={c.key}>
                  {c.key === "due" ? <strong>{fdj(c.of(r))}</strong> : fdj(c.of(r))}
                </td>
              ))}
              {action && (
                <td>
                  {r.unclaimed.count > 0 && (
                    <button onClick={() => onPrepare(r.payerCode)} data-prepare>
                      {t("claims.prepare", { n: r.unclaimed.count })}
                    </button>
                  )}
                </td>
              )}
            </tr>
          ))}
          <tr>
            <th scope="row">{t("claims.total")}</th>
            {cols.map((c) => (
              <td key={c.key} className="num" data-label={c.name}>
                <strong>{fdj(sum(c.of))}</strong>
              </td>
            ))}
            {action && <td />}
          </tr>
        </tbody>
      </table>
    </ScrollTable>
  );
  if (rows.length === 0)
    return (
      <div className="card">
        <Empty icon="claims">{t("claims.nothing")}</Empty>
      </div>
    );
  return (
    <div className="stack">
      <div className="card" data-situation>
        <h2>{t("claims.byPayer")}</h2>
        <p className="muted">{t("claims.byPayerHelp")}</p>
        {table(t("claims.byPayer"), columns, true)}
        <ErrorBox error={error} />
        <div className="actions">
          <button
            onClick={() => {
              setError(null);
              saveCsv("/api/billing/receivables?format=csv", `creances-${todayLocal()}.csv`).catch(
                setError,
              );
            }}
            data-receivables-csv
          >
            <Icon name="table" size={18} />
            {t("revenue.csv")}
          </button>
        </div>
      </div>
      <div className="card" data-ages>
        <h2>{t("claims.ages")}</h2>
        <p className="muted">{t("claims.agesHelp")}</p>
        {table(
          t("claims.ages"),
          AGES.map((a) => ({ key: a, name: t(`claims.age.${a}`), of: (r) => r.ages[a] })),
          false,
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ préparer un bordereau */

interface Preview {
  count: number;
  total: number;
  invoices: {
    id: string;
    number: string;
    paidOn: string;
    total: number;
    patientAmount: number;
    amount: number;
    patient?: Person;
  }[];
}

function Prepare({
  payers,
  payer,
  onPayer,
  onCreated,
}: {
  payers: Receivable[];
  payer: string;
  onPayer: (code: string) => void;
  onCreated: (id: string) => void;
}): ReactNode {
  const today = todayLocal();
  const chosen = payers.find((p) => p.payerCode === payer);
  const oldest = chosen?.unclaimed.oldest ?? today;
  const [from, setFrom] = useState(oldest);
  const [to, setTo] = useState(today);
  const [error, setError] = useState<unknown>(null);
  // Un autre organisme : repartir de sa plus ancienne facture, pour n'en oublier aucune.
  useEffect(() => {
    setFrom(oldest);
    setError(null);
  }, [payer]);
  const known = Boolean(chosen);
  const preview = useLiveFor(
    useCallback(
      async () =>
        known
          ? await api<Preview>(
              `/api/billing/claims/pending?payerCode=${encodeURIComponent(payer)}&from=${from}&to=${to}`,
            )
          : null,
      [known, payer, from, to],
    ),
  );
  const p = preview.data;
  const create = async (): Promise<void> => {
    setError(null);
    try {
      const made = await api<Detail>("/api/billing/claim-batches", {
        method: "POST",
        body: { payerCode: payer, from, to },
      });
      onCreated(made.id);
    } catch (e) {
      setError(e);
      await preview.reload();
    }
  };
  if (payers.length === 0)
    return (
      <div className="card">
        <Empty icon="claims">{t("claims.allClaimed")}</Empty>
      </div>
    );
  return (
    <div className="card form" data-claims-prepare>
      <h2>{t("claims.newBatch")}</h2>
      <p className="muted">{t("claims.newBatchHelp")}</p>
      <div className="fields">
        <label>
          {t("claims.payer")}
          <select
            value={known ? payer : ""}
            onChange={(e) => onPayer(e.target.value)}
            data-claims-payer
          >
            <option value="">{t("claims.choosePayer")}</option>
            {payers.map((x) => (
              <option key={x.payerCode} value={x.payerCode}>
                {payerName(x)} ({x.unclaimed.count})
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("claims.paidFrom")}
          <input
            type="date"
            value={from}
            max={to}
            onChange={(e) => {
              if (!e.target.value) return;
              setFrom(e.target.value);
              if (e.target.value > to) setTo(e.target.value);
            }}
            data-claims-from
          />
        </label>
        <label>
          {t("claims.paidTo")}
          <input
            type="date"
            value={to}
            min={from}
            max={today}
            onChange={(e) => {
              if (!e.target.value) return;
              setTo(e.target.value);
              if (e.target.value < from) setFrom(e.target.value);
            }}
            data-claims-to
          />
        </label>
      </div>
      <ErrorBox error={error ?? preview.error} />
      {known && !p && !preview.error && <Skeleton rows={4} />}
      {p && p.count === 0 && <p className="muted">{t("claims.nonePeriod")}</p>}
      {p && p.count > 0 && (
        <>
          <p data-claims-sum>
            <strong>{t("claims.sum", { n: p.count, amount: fdj(p.total) })}</strong>
          </p>
          <ScrollTable name={t("claims.newBatch")}>
            <table className="table stacked">
              <thead>
                <tr>
                  <th>{t("claims.invoice")}</th>
                  {p.invoices[0]?.patient && <th>{t("claims.patient")}</th>}
                  <th>{t("claims.paidOn")}</th>
                  <th className="num">{t("claims.invoiceTotal")}</th>
                  <th className="num">{t("claims.share")}</th>
                </tr>
              </thead>
              <tbody>
                {p.invoices.map((i) => (
                  <tr key={i.id} data-claimable={i.number}>
                    <td className="code">{i.number}</td>
                    {i.patient && (
                      <td data-label={t("claims.patient")}>
                        {i.patient.name} <span className="muted">{i.patient.identifier}</span>
                      </td>
                    )}
                    <td data-label={t("claims.paidOn")}>{showDate(i.paidOn)}</td>
                    <td className="num" data-label={t("claims.invoiceTotal")}>
                      {fdj(i.total)}
                    </td>
                    <td className="num" data-label={t("claims.share")}>
                      <strong>{fdj(i.amount)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
          {p.count > p.invoices.length && (
            <p className="muted">{t("claims.previewCut", { n: p.invoices.length })}</p>
          )}
        </>
      )}
      <div className="actions">
        <Btn
          className="primary"
          why={
            !known
              ? t("claims.why.payer")
              : !p
                ? t("common.loading")
                : p.count === 0
                  ? t("claims.why.none")
                  : null
          }
          onClick={() => void create()}
          data-claims-create
        >
          {t("claims.create")}
        </Btn>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ bordereaux */

const FILTERS = ["open", "settled", "cancelled", "all"] as const;

function Batches({
  open,
  onOpen,
}: {
  open: string | null;
  onOpen: (id: string | null) => void;
}): ReactNode {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("open");
  const list = useLiveFor(
    useCallback(
      async () =>
        (
          await api<{ batches: Batch[] }>(
            `/api/billing/claim-batches${filter === "all" ? "" : `?status=${filter}`}`,
          )
        ).batches,
      [filter],
    ),
    30_000,
  );
  return (
    <Split
      picked={open}
      list={
        <>
          <label>
            {t("claims.show")}
            <select
              value={filter}
              onChange={(e) => setFilter(e.target.value as typeof filter)}
              data-batch-filter
            >
              {FILTERS.map((f) => (
                <option key={f} value={f}>
                  {t(`claims.filter.${f}`)}
                </option>
              ))}
            </select>
          </label>
          <ErrorBox error={list.error} />
          <Capped list="claims" count={list.data?.length} />
          {!list.data && !list.error && <Skeleton rows={5} />}
          {list.data?.length === 0 && <Empty icon="claims">{t("claims.noBatch")}</Empty>}
          <ul className="list">
            {list.data?.map((b) => (
              <li key={b.id}>
                <button
                  className={open === b.id ? "row active" : "row"}
                  aria-current={open === b.id ? "true" : undefined}
                  onClick={() => onOpen(b.id)}
                  data-batch={b.number}
                >
                  <span className="item">
                    <span className="code">{b.number}</span>
                    <span className={BATCH_FLAG[b.status]}>{t(`claims.status.${b.status}`)}</span>
                  </span>
                  <strong>{payerName(b)}</strong>
                  <span className="muted">
                    {fdj(b.total)}
                    {b.due > 0 && ` · ${t("claims.dueShort", { amount: fdj(b.due) })}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      }
    >
      {open ? (
        <BatchDetail key={open} id={open} onChanged={list.reload} />
      ) : (
        <Empty big icon="claims">
          {t("claims.pick")}
        </Empty>
      )}
    </Split>
  );
}

const LINE_FILTERS = ["all", "pending", "refused", "credited"] as const;
const inFilter = (c: Claim, f: (typeof LINE_FILTERS)[number]): boolean =>
  f === "all" ||
  (f === "credited"
    ? c.creditNote !== null
    : c.creditNote === null &&
      (f === "pending" ? c.status === "pending" : ["partial", "rejected"].includes(c.status)));

function BatchDetail({ id, onChanged }: { id: string; onChanged: () => Promise<void> }): ReactNode {
  const live = useLive(
    useCallback(() => api<Detail>(`/api/billing/claim-batches/${id}`), [id]),
    60_000,
  );
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const [html, setHtml] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [sending, setSending] = useState(false);
  const [deciding, setDeciding] = useState<Claim | null>(null);
  const [filter, setFilter] = useState<(typeof LINE_FILTERS)[number]>("all");
  const [shown, setShown] = useState(PAGE);
  const b = live.data;
  const url = `/api/billing/claim-batches/${id}`;
  const refresh = async (): Promise<void> => {
    await Promise.all([live.reload(), onChanged()]);
  };
  const run = async (work: () => Promise<string | null>): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      const said = await work();
      if (said === null) return;
      setNotice(said);
    } catch (e) {
      setError(e);
    }
    await refresh();
  };
  if (!b)
    return (
      <>
        <ErrorBox error={live.error} />
        {!live.error && <Skeleton rows={6} />}
      </>
    );
  const draft = b.status === "draft";
  const sent = b.status === "sent" || b.status === "settled";
  const lines = b.claims.filter((c) => inFilter(c, filter));
  const facts: [string, string, string][] = [
    ["total", t("claims.claimed"), fdj(b.total)],
    ...(sent
      ? ([
          ["accepted", t("claims.accepted"), fdj(b.accepted)],
          ["received", t("claims.received"), fdj(b.received)],
          ["due", t("claims.due"), fdj(b.due)],
        ] as [string, string, string][])
      : []),
  ];
  return (
    <div className="stack claim-batch" data-batch-detail={b.number}>
      <div className="form">
        <p className="item">
          <span className="code">{b.number}</span>
          <strong className="grow">{payerName(b)}</strong>
          <span className={BATCH_FLAG[b.status]} data-batch-status={b.status}>
            {t(`claims.status.${b.status}`)}
          </span>
        </p>
        <p className="muted">
          {t("claims.period", { from: showDate(b.from), to: showDate(b.to) })} ·{" "}
          {t("claims.madeBy", { by: b.createdBy, date: showTime(b.createdAt) })}
          {b.sentOn && (
            <> · {t("claims.sentBy", { by: b.sentBy ?? "—", date: showDate(b.sentOn) })}</>
          )}
        </p>
        {b.cancelReason && <p>{t("claims.cancelledFor", { reason: b.cancelReason })}</p>}
        <dl className="claim-facts">
          {facts.map(([key, name, value]) => (
            <div key={key} data-fact={key}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        {b.credited > 0 && (
          <Callout tone="warn">
            <p data-to-regularize>{t("claims.credited", { n: b.credited })}</p>
          </Callout>
        )}
        {b.overpaid > 0 && (
          <Callout tone="warn">
            <p data-overpaid>{t("claims.overpaidHelp", { amount: fdj(b.overpaid) })}</p>
          </Callout>
        )}
        <ErrorBox error={error ?? live.error} />
        <Notice>{notice}</Notice>
        <div className="actions">
          {draft && (
            <Btn
              className="primary"
              why={b.lines === 0 ? t("claims.why.empty") : null}
              onClick={() => setSending(true)}
              data-batch-send
            >
              {t("claims.send")}
            </Btn>
          )}
          {b.status !== "cancelled" && (
            <>
              <button
                onClick={() =>
                  void run(async () => {
                    setHtml((await api<{ html: string }>(`${url}/print`)).html);
                    return null;
                  })
                }
                data-batch-print
              >
                <Icon name="print" size={18} />
                {t("doc.print")}
              </button>
              <button
                onClick={() =>
                  void run(async () => {
                    await saveCsv(`${url}/export`, `bordereau-${b.number}.csv`);
                    return null;
                  })
                }
                data-batch-csv
              >
                <Icon name="table" size={18} />
                {t("revenue.csv")}
              </button>
            </>
          )}
          {draft && (
            <button onClick={() => setCancelling(true)} data-batch-cancel>
              {t("claims.cancel")}
            </button>
          )}
        </div>
      </div>

      {b.lines > 0 && (
        <div className="form" data-claim-lines>
          <h2>{t("claims.lines", { n: b.lines })}</h2>
          {sent && (
            <div className="fields">
              <label>
                {t("claims.show")}
                <select
                  value={filter}
                  onChange={(e) => {
                    setFilter(e.target.value as typeof filter);
                    setShown(PAGE);
                  }}
                  data-line-filter
                >
                  {LINE_FILTERS.map((f) => (
                    <option key={f} value={f}>
                      {t(`claims.line.${f}`)} ({b.claims.filter((c) => inFilter(c, f)).length})
                    </option>
                  ))}
                </select>
              </label>
              <div className="bottom">
                <Btn
                  why={b.pending === 0 ? t("claims.why.decided") : null}
                  onClick={() =>
                    void run(async () => {
                      if (
                        !(await confirmAction(
                          t("claims.acceptAllAsk", { n: b.pending }),
                          t("claims.acceptAll"),
                        ))
                      )
                        return null;
                      await api(`${url}/accept-pending`, { method: "POST" });
                      return t("claims.acceptedAll", { n: b.pending });
                    })
                  }
                  data-accept-all
                >
                  {t("claims.acceptAll")}
                </Btn>
              </div>
            </div>
          )}
          {lines.length === 0 && <p className="muted">{t("common.none")}</p>}
          {lines.length > 0 && (
            <ScrollTable name={t("claims.lines", { n: b.lines })}>
              <table className="table stacked">
                <thead>
                  <tr>
                    <th>{t("claims.invoice")}</th>
                    <th className="num">{t("claims.claimed")}</th>
                    {sent && <th>{t("claims.decision")}</th>}
                    <th>{t("care.action")}</th>
                  </tr>
                </thead>
                <tbody>
                  {lines.slice(0, shown).map((c) => (
                    <tr key={c.id} data-claim={c.invoiceNumber}>
                      <td>
                        <span className="code">{c.invoiceNumber}</span>
                        {c.patient && (
                          <span className="claim-person">
                            {c.patient.name} <span className="muted">{c.patient.identifier}</span>
                          </span>
                        )}
                        <span className="claim-person muted">
                          {t("claims.paidOn")} {showDate(c.paidOn)}
                        </span>
                      </td>
                      <td className="num nowrap" data-label={t("claims.claimed")}>
                        {fdj(c.amount)}
                      </td>
                      {sent && (
                        <td data-label={t("claims.decision")}>
                          {c.creditNote ? (
                            <span className="flag abnormal">
                              {t("claims.creditNote", { number: c.creditNote })}
                            </span>
                          ) : (
                            <span className={CLAIM_FLAG[c.status]} data-claim-status={c.status}>
                              {t(`claims.decided.${c.status}`)}
                              {c.status === "partial" && ` · ${fdj(c.acceptedAmount ?? 0)}`}
                            </span>
                          )}
                          {c.reason && !c.creditNote && (
                            <span className="claim-person muted">{c.reason}</span>
                          )}
                        </td>
                      )}
                      <td>
                        {draft && (
                          <button
                            className="ghost"
                            aria-label={`${t("common.remove")} ${c.invoiceNumber}`}
                            onClick={() =>
                              void run(async () => {
                                await api(`/api/billing/claims/${c.id}`, { method: "DELETE" });
                                return t("claims.removed", { number: c.invoiceNumber });
                              })
                            }
                            data-claim-remove
                          >
                            {t("common.remove")}
                          </button>
                        )}
                        {sent && !c.creditNote && (
                          <button
                            className="ghost"
                            aria-label={`${t(c.status === "pending" ? "claims.decide" : "claims.redecide")} ${c.invoiceNumber}`}
                            onClick={() => setDeciding(c)}
                            data-claim-decide
                          >
                            {t(
                              c.status === "pending"
                                ? "claims.decideShort"
                                : "claims.redecideShort",
                            )}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollTable>
          )}
          {lines.length > shown && (
            <button onClick={() => setShown(shown + PAGE)} data-lines-more>
              {t("claims.more", { n: lines.length - shown })}
            </button>
          )}
        </div>
      )}

      {sent && <Payments batch={b} run={run} onDone={refresh} />}

      {sending && (
        <SendDialog
          batch={b}
          onClose={() => setSending(false)}
          onDone={async () => {
            setSending(false);
            setNotice(t("claims.sentDone", { number: b.number }));
            await refresh();
          }}
        />
      )}
      {deciding && (
        <DecisionDialog
          claim={deciding}
          onClose={() => setDeciding(null)}
          onDone={async () => {
            setDeciding(null);
            await refresh();
          }}
        />
      )}
      <VoidDialog
        path={cancelling ? `${url}/cancel` : null}
        title={t("claims.cancelTitle", { number: b.number })}
        help={t("claims.cancelHelp")}
        action={t("claims.cancel")}
        onClose={() => setCancelling(false)}
        onDone={refresh}
      />
      {html !== null && <PrintDialog title={b.number} html={html} onClose={() => setHtml(null)} />}
    </div>
  );
}

function SendDialog({
  batch,
  onClose,
  onDone,
}: {
  batch: Batch;
  onClose: () => void;
  onDone: () => Promise<void>;
}): ReactNode {
  const [sentOn, setSentOn] = useState(todayLocal());
  const [error, setError] = useState<unknown>(null);
  const go = async (): Promise<void> => {
    setError(null);
    try {
      await api(`/api/billing/claim-batches/${batch.id}/send`, {
        method: "POST",
        body: { sentOn },
      });
      await onDone();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <Modal
      title={t("claims.sendTitle", { number: batch.number })}
      describe={t("claims.sendHelp", { n: batch.lines, amount: fdj(batch.total) })}
      onClose={onClose}
    >
      <div className="form">
        <label>
          {t("claims.sentOn")}
          <input
            type="date"
            value={sentOn}
            min={batch.to}
            max={todayLocal()}
            onChange={(e) => setSentOn(e.target.value)}
            data-sent-on
          />
        </label>
        <ErrorBox error={error} />
        <div className="actions end">
          <button onClick={onClose} data-autofocus>
            {t("common.cancel")}
          </button>
          <Btn
            className="primary"
            why={sentOn ? null : t("claims.why.date")}
            onClick={() => void go()}
            data-send-confirm
          >
            {t("claims.send")}
          </Btn>
        </div>
      </div>
    </Modal>
  );
}

function DecisionDialog({
  claim,
  onClose,
  onDone,
}: {
  claim: Claim;
  onClose: () => void;
  onDone: () => Promise<void>;
}): ReactNode {
  const [status, setStatus] = useState<ClaimStatus | "">(
    claim.status === "pending" ? "" : claim.status,
  );
  const [accepted, setAccepted] = useState(
    claim.status === "partial" ? String(claim.acceptedAmount) : "",
  );
  const [reason, setReason] = useState(claim.reason ?? "");
  const [error, setError] = useState<unknown>(null);
  const n = francs(accepted);
  const why = !status
    ? t("claims.why.decision")
    : status === "partial" && !(n < claim.amount)
      ? t("claims.why.partial", { amount: fdj(claim.amount) })
      : status !== "accepted" && reason.trim().length < 5
        ? t("why.reason", { n: 5 })
        : null;
  const go = async (): Promise<void> => {
    setError(null);
    try {
      await api(`/api/billing/claims/${claim.id}/decision`, {
        method: "POST",
        body: {
          status,
          ...(status === "partial" ? { acceptedAmount: n } : {}),
          ...(status !== "accepted" ? { reason: reason.trim() } : {}),
        },
      });
      await onDone();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <Modal
      title={t("claims.decisionTitle", { number: claim.invoiceNumber })}
      describe={t("claims.decisionHelp", { amount: fdj(claim.amount) })}
      onClose={onClose}
    >
      <div className="form" data-decision>
        <label>
          {t("claims.decision")}
          <select
            data-autofocus
            value={status}
            onChange={(e) => setStatus(e.target.value as ClaimStatus)}
          >
            <option value="">{t("claims.choose")}</option>
            {(["accepted", "partial", "rejected"] as const).map((s) => (
              <option key={s} value={s}>
                {t(`claims.decided.${s}`)}
              </option>
            ))}
          </select>
        </label>
        {status === "partial" && (
          <label>
            {t("claims.acceptedAmount")}
            <input
              inputMode="numeric"
              value={accepted}
              onChange={(e) => setAccepted(e.target.value)}
              data-accepted-amount
            />
          </label>
        )}
        {(status === "partial" || status === "rejected") && (
          <label>
            {t("claims.reason")}
            <input
              value={reason}
              maxLength={300}
              onChange={(e) => setReason(e.target.value)}
              data-decision-reason
            />
          </label>
        )}
        <ErrorBox error={error} />
        <div className="actions end">
          <button onClick={onClose}>{t("common.cancel")}</button>
          <Btn className="primary" why={why} onClick={() => void go()} data-decision-save>
            {t("common.save")}
          </Btn>
        </div>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ versements */

function Payments({
  batch: b,
  run,
  onDone,
}: {
  batch: Detail;
  run: (work: () => Promise<string | null>) => Promise<void>;
  onDone: () => Promise<void>;
}): ReactNode {
  const [refund, setRefund] = useState(false);
  const [amount, setAmount] = useState("");
  const [reference, setReference] = useState("");
  const [on, setOn] = useState(todayLocal());
  const [reversing, setReversing] = useState<Payment | null>(null);
  const [error, setError] = useState<unknown>(null);
  // La somme à rendre a disparu (écriture d'un autre poste) : le formulaire ne reste pas dans ce sens.
  const back = refund && b.overpaid > 0;
  const full = b.received >= b.total;
  const n = francs(amount);
  const max = back ? b.overpaid : b.total - b.received;
  const why =
    full && !back
      ? t("claims.why.full")
      : Number.isNaN(n)
        ? t("claims.why.amount")
        : n > max
          ? t("claims.why.max", { amount: fdj(max) })
          : !reference.trim()
            ? t("claims.why.reference")
            : !on
              ? t("claims.why.date")
              : null;
  const save = (): Promise<void> => {
    setError(null);
    return run(async () => {
      try {
        await api(`/api/billing/claim-batches/${b.id}/payments`, {
          method: "POST",
          body: { amount: back ? -n : n, reference: reference.trim(), receivedOn: on },
        });
      } catch (e) {
        setError(e);
        return null;
      }
      setAmount("");
      setReference("");
      setRefund(false);
      return t(back ? "claims.refundDone" : "claims.paymentDone", { amount: fdj(n) });
    });
  };
  return (
    <div className="form" data-payments>
      <h2>{t("claims.payments")}</h2>
      {b.payments.length === 0 && <p className="muted">{t("claims.noPayment")}</p>}
      {b.payments.length > 0 && (
        <ScrollTable name={t("claims.payments")}>
          <table className="table stacked">
            <thead>
              <tr>
                <th>{t("claims.reference")}</th>
                <th>{t("claims.date")}</th>
                <th className="num">{t("common.amount")}</th>
                <th>{t("care.by")}</th>
                <th>{t("care.action")}</th>
              </tr>
            </thead>
            <tbody>
              {b.payments.map((p) => (
                <tr
                  key={p.id}
                  className={p.reversed || p.reversal ? "voided" : undefined}
                  data-payment={p.reference}
                >
                  <td>
                    <strong>{p.reference}</strong>
                    {p.reversal && (
                      <span className="void-reason">
                        {t("claims.reversalOf", { reason: p.reason ?? "" })}
                      </span>
                    )}
                    {!p.reversal && p.amount < 0 && (
                      <span className="muted"> {t("claims.refund")}</span>
                    )}
                  </td>
                  <td className="nowrap" data-label={t("claims.date")}>
                    {showDate(p.receivedOn)}
                  </td>
                  <td className="num nowrap" data-label={t("common.amount")}>
                    {fdj(p.amount)}
                  </td>
                  <td data-label={t("care.by")}>{p.recordedBy}</td>
                  <td>
                    {!p.reversed && !p.reversal && (
                      <button
                        className="ghost"
                        aria-label={`${t("claims.reverse")} ${p.reference}`}
                        onClick={() => setReversing(p)}
                        data-payment-reverse
                      >
                        {t("common.cancel")}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      )}
      <h3>{t("claims.addPayment")}</h3>
      <div className="fields">
        {b.overpaid > 0 && (
          <label>
            {t("claims.way")}
            <select
              value={back ? "refund" : "payment"}
              onChange={(e) => setRefund(e.target.value === "refund")}
              data-payment-way
            >
              <option value="payment">{t("claims.fromPayer")}</option>
              <option value="refund">{t("claims.refund")}</option>
            </select>
          </label>
        )}
        <label>
          {t("common.amount")} (FDJ)
          <input
            inputMode="numeric"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            data-payment-amount
          />
        </label>
        <label>
          {t("claims.reference")}
          <input
            value={reference}
            maxLength={80}
            onChange={(e) => setReference(e.target.value)}
            data-payment-reference
          />
        </label>
        <label>
          {t("claims.date")}
          <input
            type="date"
            value={on}
            min={b.sentOn ?? undefined}
            max={todayLocal()}
            onChange={(e) => setOn(e.target.value)}
            data-payment-date
          />
        </label>
      </div>
      <p className="muted">{t("claims.referenceHelp")}</p>
      <ErrorBox error={error} />
      <div className="actions">
        <Btn className="primary" why={why} onClick={() => void save()} data-payment-save>
          {t("claims.savePayment")}
        </Btn>
      </div>
      <VoidDialog
        path={reversing && `/api/billing/payer-payments/${reversing.id}/reverse`}
        title={t("claims.reverseTitle", { reference: reversing?.reference ?? "" })}
        help={t("claims.reverseHelp")}
        action={t("claims.reverse")}
        onClose={() => setReversing(null)}
        onDone={onDone}
      />
    </div>
  );
}
