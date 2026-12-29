import { useCallback, useRef, useState, type ReactNode, type RefObject } from "react";
import { api, type Me } from "../api.ts";
import { showDate, showTime, VoidDialog } from "../care.tsx";
import { itemLabel, t } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import { PrintDialog } from "../Print.tsx";
import {
  Capped,
  Btn,
  Empty,
  ErrorBox,
  Notice,
  ScrollTable,
  Skeleton,
  useLive,
  useLiveFor,
} from "../ui.tsx";
import {
  DepotSelect,
  ItemPicker,
  managedKinds,
  useDepots,
  wholeNumber,
  type Item,
} from "./StockParts.tsx";

/** Commandes aux fournisseurs : ce qui est attendu, ce qui est arrivé, lot par lot. */

interface Line {
  lineId: string;
  itemCode: string;
  labelFr: string;
  labelAr: string | null;
  kind: string;
  unit: string;
  ordered: number;
  received: number;
}
interface Order {
  id: string;
  number: string;
  supplier: string;
  status: "ordered" | "partially_received" | "received" | "cancelled";
  note: string | null;
  createdBy: string;
  createdByName: string | null;
  createdAt: string;
  cancelled: { at: string; by: string | null; reason: string } | null;
  lines: Line[];
}
type Low = Item & { itemCode: string; total: number; minimum: number; onOrder: number };

const FLAG = {
  ordered: "flag",
  partially_received: "flag abnormal",
  received: "flag ok",
  cancelled: "flag",
} as const;

export function StockOrders({ me }: { me: Me }): ReactNode {
  const [all, setAll] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [receiving, setReceiving] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<Order | null>(null);
  const [html, setHtml] = useState<string | null>(null);
  const live = useLiveFor(
    useCallback(
      async () =>
        (await api<{ orders: Order[] }>(`/api/stock/orders${all ? "" : "?status=open"}`)).orders,
      [all],
    ),
    15_000,
  );
  const kinds = managedKinds(me);
  const supplier = useRef<HTMLInputElement>(null);
  const done = async (message: string): Promise<void> => {
    setReceiving(null);
    setNotice(message);
    await live.reload();
  };
  const print = async (id: string): Promise<void> => {
    setError(null);
    try {
      setHtml((await api<{ html: string }>(`/api/stock/orders/${id}/print`)).html);
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="cols wide-first">
      <div className="stack">
        <Notice>{notice}</Notice>
        <div className="fields">
          <label>
            {t("order.filter")}
            <select
              value={all ? "all" : "open"}
              onChange={(e) => setAll(e.target.value === "all")}
              data-order-filter
            >
              <option value="open">{t("order.open")}</option>
              <option value="all">{t("order.all")}</option>
            </select>
          </label>
          <div className="bottom">
            <button onClick={() => supplier.current?.focus()} data-order-new>
              {t("order.new")}
            </button>
          </div>
        </div>
        <ErrorBox error={error ?? live.error} />
        <Capped list="purchaseOrders" count={live.data?.length} />
        {!live.data && !live.error && <Skeleton rows={5} />}
        {live.data?.length === 0 && (
          <div className="card">
            <Empty icon="stock">{t(all ? "order.noneAll" : "order.none")}</Empty>
          </div>
        )}
        {live.data?.map((o) => {
          const open = o.status === "ordered" || o.status === "partially_received";
          const mine = o.lines.every((l) => kinds.includes(l.kind));
          return (
            <article key={o.id} className="card form" data-order={o.number}>
              <p className="item">
                <span className="code">{o.number}</span>
                <strong className="grow">{o.supplier}</strong>
                <span className={FLAG[o.status]} data-order-status={o.status}>
                  {t(`order.status.${o.status}`)}
                </span>
              </p>
              <p className="muted">
                {showTime(o.createdAt)} · {o.createdByName ?? o.createdBy}
              </p>
              {o.note && <p>{o.note}</p>}
              {o.cancelled && (
                <p>
                  {t("order.cancelledBy", {
                    date: showDate(o.cancelled.at),
                    by: o.cancelled.by ?? "—",
                    reason: o.cancelled.reason,
                  })}
                </p>
              )}
              <ScrollTable name={o.number}>
                <table className="table stacked">
                  <thead>
                    <tr>
                      <th>{t("stock.item")}</th>
                      <th className="num">{t("order.ordered")}</th>
                      <th className="num">{t("order.received")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {o.lines.map((l) => (
                      <tr key={l.lineId} data-order-line={l.itemCode}>
                        <td>
                          <strong>{itemLabel(l)}</strong>{" "}
                          <span className="muted code">{l.itemCode}</span>
                        </td>
                        <td className="num" data-label={t("order.ordered")}>
                          {l.ordered} {l.unit}
                        </td>
                        <td className="num" data-label={t("order.received")}>
                          <strong>{l.received}</strong>{" "}
                          {open && l.received < l.ordered && (
                            <span className="muted">
                              ({t("order.remaining", { n: l.ordered - l.received })})
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollTable>
              {receiving === o.id && open ? (
                <Receive
                  order={o}
                  onClose={() => setReceiving(null)}
                  onDone={() => done(t("order.receiveDone", { number: o.number }))}
                />
              ) : (
                <div className="actions">
                  {open && (
                    <Btn
                      className="primary"
                      why={mine ? null : t("order.otherFamily")}
                      onClick={() => {
                        setNotice("");
                        setReceiving(o.id);
                      }}
                      data-order-receive
                    >
                      {t("order.receive")}
                    </Btn>
                  )}
                  <button onClick={() => void print(o.id)} data-order-print>
                    <Icon name="print" size={18} />
                    {t("order.print")}
                  </button>
                  {open && mine && (
                    <button onClick={() => setCancelling(o)} data-order-cancel>
                      {t("order.cancel")}
                    </button>
                  )}
                </div>
              )}
            </article>
          );
        })}
      </div>
      <NewOrder me={me} first={supplier} onSaved={(number) => done(t("order.sent", { number }))} />
      <VoidDialog
        path={cancelling && `/api/stock/orders/${cancelling.id}/cancel`}
        title={t("order.cancelTitle", { number: cancelling?.number ?? "" })}
        help={t("order.cancelHelp")}
        action={t("order.cancel")}
        onClose={() => setCancelling(null)}
        onDone={live.reload}
      />
      {html !== null && (
        <PrintDialog title={t("order.print")} html={html} onClose={() => setHtml(null)} />
      )}
    </div>
  );
}

interface Arrival {
  key: number;
  itemCode: string;
  lot: string;
  expires: string;
  qty: string;
}

function Receive({
  order,
  onClose,
  onDone,
}: {
  order: Order;
  onClose: () => void;
  onDone: () => Promise<void>;
}): ReactNode {
  const [error, setError] = useState<unknown>(null);
  const depots = useDepots(setError);
  const [depot, setDepot] = useState("");
  const waiting = order.lines.filter((l) => l.received < l.ordered);
  const [rows, setRows] = useState<Arrival[]>(() =>
    waiting.map((l, key) => ({ key, itemCode: l.itemCode, lot: "", expires: "", qty: "" })),
  );
  const set = (key: number, patch: Partial<Arrival>): void =>
    setRows(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const filled = rows.filter((r) => r.lot.trim() || r.expires || r.qty.trim());
  const over = waiting.find(
    (l) =>
      filled
        .filter((r) => r.itemCode === l.itemCode)
        .reduce((n, r) => n + (wholeNumber(r.qty) || 0), 0) >
      l.ordered - l.received,
  );
  const why = !depot
    ? t("why.depotFirst")
    : filled.length === 0 || filled.some((r) => !r.lot.trim() || !r.expires || !r.qty.trim())
      ? t("why.receipt")
      : filled.some((r) => !(wholeNumber(r.qty) > 0))
        ? t("why.wholeQty")
        : over
          ? t("why.overReceipt", { item: over.itemCode, n: over.ordered - over.received })
          : null;
  const save = async (): Promise<void> => {
    setError(null);
    try {
      await api("/api/stock/receipts", {
        method: "POST",
        body: {
          depot,
          orderId: order.id,
          lines: filled.map((r) => ({
            itemCode: r.itemCode,
            lotNumber: r.lot.trim(),
            expiresOn: r.expires,
            quantity: wholeNumber(r.qty),
          })),
        },
      });
      await onDone();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="form" data-receiving>
      <h3>{t("order.receive")}</h3>
      <p className="muted">{t("order.receiveHelp")}</p>
      <DepotSelect depots={depots} value={depot} onChange={setDepot} />
      {waiting.map((l) => (
        <fieldset key={l.lineId} data-arrival={l.itemCode}>
          <legend>
            {itemLabel(l)} ({t("order.remaining", { n: l.ordered - l.received })})
          </legend>
          {rows
            .filter((r) => r.itemCode === l.itemCode)
            .map((r) => (
              <div key={r.key} className="fields">
                <label>
                  {t("stock.lotNumber")}
                  <input
                    value={r.lot}
                    maxLength={60}
                    onChange={(e) => set(r.key, { lot: e.target.value })}
                  />
                </label>
                <label>
                  {t("stock.expires")}
                  <input
                    type="date"
                    value={r.expires}
                    onChange={(e) => set(r.key, { expires: e.target.value })}
                  />
                </label>
                <label>
                  {t("stock.quantity")}
                  <input
                    inputMode="numeric"
                    value={r.qty}
                    onChange={(e) => set(r.key, { qty: e.target.value })}
                  />
                </label>
              </div>
            ))}
          <button
            className="ghost"
            aria-label={`${t("order.anotherLot")} · ${l.itemCode}`}
            onClick={() =>
              setRows([
                ...rows,
                {
                  key: Math.max(...rows.map((r) => r.key)) + 1,
                  itemCode: l.itemCode,
                  lot: "",
                  expires: "",
                  qty: "",
                },
              ])
            }
          >
            + {t("order.anotherLot")}
          </button>
        </fieldset>
      ))}
      <ErrorBox error={error} />
      <div className="actions">
        <button onClick={onClose}>{t("common.cancel")}</button>
        <Btn className="primary" why={why} onClick={() => void save()} data-receipt-save>
          {t("stock.receive")}
        </Btn>
      </div>
    </div>
  );
}

interface Wanted {
  item: Pick<Item, "code" | "labelFr" | "labelAr" | "unit">;
  qty: string;
}

function NewOrder({
  me,
  first,
  onSaved,
}: {
  me: Me;
  first: RefObject<HTMLInputElement | null>;
  onSaved: (number: string) => Promise<void>;
}): ReactNode {
  const kinds = managedKinds(me);
  const [supplier, setSupplier] = useState("");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<Wanted[]>([]);
  const [error, setError] = useState<unknown>(null);
  const low = useLive(
    useCallback(
      async () => (await api<{ belowThreshold: Low[] }>("/api/stock/alerts")).belowThreshold,
      [],
    ),
    30_000,
  );
  const missing = (low.data ?? []).filter(
    (b) =>
      kinds.includes(b.kind) &&
      b.minimum - b.total - b.onOrder > 0 &&
      !lines.some((l) => l.item.code === b.itemCode),
  );
  const add = (added: Wanted[]): void =>
    setLines([...lines, ...added.filter((a) => !lines.some((l) => l.item.code === a.item.code))]);
  const save = async (): Promise<void> => {
    setError(null);
    try {
      const o = await api<Order>("/api/stock/orders", {
        method: "POST",
        body: {
          supplier: supplier.trim(),
          ...(note.trim() ? { note: note.trim() } : {}),
          lines: lines.map((l) => ({ itemCode: l.item.code, quantity: wholeNumber(l.qty) })),
        },
      });
      setSupplier("");
      setNote("");
      setLines([]);
      await Promise.all([onSaved(o.number), low.reload()]);
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="card form" data-new-order>
      <h2>{t("order.new")}</h2>
      <label>
        {t("order.supplier")}
        <input
          ref={first}
          value={supplier}
          maxLength={200}
          onChange={(e) => setSupplier(e.target.value)}
        />
      </label>
      {missing.length > 0 && (
        <>
          <button
            onClick={() =>
              add(
                missing.map((b) => ({
                  item: { code: b.itemCode, labelFr: b.labelFr, labelAr: b.labelAr, unit: b.unit },
                  qty: String(b.minimum - b.total - b.onOrder),
                })),
              )
            }
            data-order-low
          >
            {t("order.low", { n: missing.length })}
          </button>
          <p className="muted">{t("order.lowHelp")}</p>
        </>
      )}
      <ItemPicker kinds={kinds} onPick={(i) => add([{ item: i, qty: "" }])} />
      {lines.map((l) => (
        <div key={l.item.code} className="picked" data-wanted={l.item.code}>
          <span className="grow">
            {itemLabel(l.item)} <span className="muted">({l.item.unit})</span>
          </span>
          <input
            className="short"
            aria-label={`${t("stock.quantity")} ${l.item.code}`}
            inputMode="numeric"
            value={l.qty}
            onChange={(e) =>
              setLines(lines.map((x) => (x === l ? { ...x, qty: e.target.value } : x)))
            }
          />
          <button
            className="icon-btn"
            aria-label={`${t("common.remove")} ${l.item.code}`}
            onClick={() => setLines(lines.filter((x) => x !== l))}
          >
            <Icon name="close" size={18} />
          </button>
        </div>
      ))}
      <label>
        {t("order.note")}
        <input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
      </label>
      <ErrorBox error={error} />
      <Btn
        className="primary"
        why={
          !supplier.trim()
            ? t("why.supplier")
            : lines.length === 0
              ? t("why.orderLines")
              : lines.some((l) => !(wholeNumber(l.qty) > 0))
                ? t("why.wholeQty")
                : null
        }
        onClick={() => void save()}
        data-order-save
      >
        {t("order.send")}
      </Btn>
    </div>
  );
}
