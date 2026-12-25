import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, type Me } from "../api.ts";
import { itemLabel, label, t } from "../i18n.ts";
import {
  Btn,
  Empty,
  ErrorBox,
  Notice,
  PageHead,
  ScrollTable,
  SearchBox,
  Skeleton,
  Tabs,
  useLive,
} from "../ui.tsx";

export interface Item {
  code: string;
  labelFr: string;
  labelAr: string | null;
  kind: string;
  unit: string;
}
interface Depot {
  code: string;
  name: string;
  kind: string;
}
interface Lot {
  lotId: string;
  itemCode: string;
  labelFr: string;
  labelAr: string | null;
  kind: string;
  unit: string;
  lotNumber: string;
  expiresOn: string;
  depot: string;
  quantity: number;
  status: "expired" | "expiring" | "ok";
}
interface Alerts {
  belowThreshold: {
    itemCode: string;
    labelFr: string;
    labelAr: string | null;
    total: number;
    minimum: number;
  }[];
  expiry: {
    lotId: string;
    itemCode: string;
    lotNumber: string;
    expiresOn: string;
    status: string;
    depot: string;
  }[];
}
interface Act {
  code: string;
  labelFr: string;
  labelAr: string;
}
interface RecipeLine {
  itemCode: string;
  labelFr: string;
  unit: string;
  quantity: number;
}
interface Shortfall {
  id: number;
  actCode: string | null;
  itemCode: string;
  labelFr: string;
  depot: string;
  missing: number;
  refId: string | null;
}

type Tab = "levels" | "receive" | "transfer" | "recipes" | "shortfalls" | "items";

/** Recherche d'article avec liste de choix : partagée par les formulaires du stock. */
export function ItemPicker({
  onPick,
  kinds,
}: {
  onPick: (item: Item) => void;
  kinds?: string[];
}): ReactNode {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Item[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) {
      setHits([]);
      return;
    }
    const timer = setTimeout(() => {
      api<{ items: Item[] }>(`/api/stock/items?q=${encodeURIComponent(q.trim())}`)
        .then((r) => setHits(kinds ? r.items.filter((i) => kinds.includes(i.kind)) : r.items))
        .catch(() => setHits([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [q, kinds]);
  return (
    <div className="picker">
      <SearchBox
        aria-label={t("stock.item.search")}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <ul className="list">
        {hits.map((i) => (
          <li key={i.code}>
            <button
              className="row"
              data-item={i.code}
              onClick={() => {
                onPick(i);
                setQ("");
              }}
            >
              <span className="row-top">
                <strong>{itemLabel(i)}</strong>
                <span className="code">{i.code}</span>
              </span>
              <span className="muted">
                {t(`stock.kind.${i.kind}`)} · {i.unit}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Stock({ me }: { me: Me }): ReactNode {
  const [tab, setTab] = useState<Tab>("levels");
  const tabs: Tab[] = [
    "levels",
    "receive",
    "transfer",
    ...(me.permissions.includes("stock:recipes") ? (["recipes"] as Tab[]) : []),
    "shortfalls",
    "items",
  ];
  return (
    <section>
      <PageHead title={t("stock.title")} />
      <Tabs
        name={t("stock.title")}
        tabs={tabs}
        current={tab}
        onPick={setTab}
        label={(x) => t(`stock.tab.${x}`)}
      />
      {tab === "levels" && <Levels />}
      {tab === "receive" && <Receive />}
      {tab === "transfer" && <Transfer />}
      {tab === "recipes" && <Recipes />}
      {tab === "shortfalls" && <Shortfalls />}
      {tab === "items" && <Items />}
    </section>
  );
}

function useDepots(): Depot[] {
  const [depots, setDepots] = useState<Depot[]>([]);
  useEffect(() => {
    api<{ depots: Depot[] }>("/api/stock/depots")
      .then((r) => setDepots(r.depots))
      .catch(() => setDepots([]));
  }, []);
  return depots;
}

function Levels(): ReactNode {
  const depots = useDepots();
  const [depot, setDepot] = useState("");
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [threshold, setThreshold] = useState<{ item: Item | null; minimum: string }>({
    item: null,
    minimum: "",
  });
  const [notice, setNotice] = useState("");
  const live = useLive(
    useCallback(async () => {
      const [s, a] = await Promise.all([
        api<{ lots: Lot[] }>(`/api/stock/levels${depot ? `?depot=${depot}` : ""}`),
        api<Alerts>("/api/stock/alerts"),
      ]);
      return { lots: s.lots, alerts: a };
    }, [depot]),
  );
  const load = live.reload;
  const alerts = live.data?.alerts;
  const needle = filter.trim().toLowerCase();
  const lots = (live.data?.lots ?? []).filter((l) =>
    `${l.itemCode} ${l.labelFr} ${l.labelAr ?? ""} ${l.lotNumber}`.toLowerCase().includes(needle),
  );

  const setMin = async (): Promise<void> => {
    if (!threshold.item) return;
    setError(null);
    try {
      await api(`/api/stock/thresholds/${encodeURIComponent(threshold.item.code)}`, {
        method: "PUT",
        body: { minimum: Number(threshold.minimum) },
      });
      setNotice(
        t("stock.threshold.done", { item: threshold.item.code, minimum: threshold.minimum }),
      );
      setThreshold({ item: null, minimum: "" });
      await load();
    } catch (e) {
      setError(e);
    }
  };

  return (
    <div className="cols wide-first">
      <div className="card">
        <div className="fields">
          <label>
            {t("stock.depot")}
            <select
              value={depot}
              onChange={(e) => setDepot(e.target.value)}
              aria-label={t("stock.depot")}
            >
              <option value="">{t("stock.allDepots")}</option>
              {depots.map((d) => (
                <option key={d.code} value={d.code}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <div className="bottom">
            <SearchBox
              type="search"
              aria-label={t("stock.filter")}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
        </div>
        {!live.data && !live.error && <Skeleton rows={6} />}
        {live.data && lots.length === 0 && (
          <Empty icon="stock">
            {needle ? t("common.noMatch", { q: filter.trim() }) : t("stock.empty")}
          </Empty>
        )}
        {lots.length > 0 && (
          <ScrollTable>
            <table className="table stacked">
              <thead>
                <tr>
                  <th>{t("stock.item")}</th>
                  <th>{t("stock.lot")}</th>
                  <th>{t("stock.expires")}</th>
                  <th className="num">{t("stock.quantity")}</th>
                </tr>
              </thead>
              <tbody>
                {lots.map((l) => (
                  <tr key={`${l.lotId}-${l.depot}`} data-lot={l.lotNumber} data-depot={l.depot}>
                    <td>
                      <strong>{itemLabel(l)}</strong>
                      <br />
                      <span className="muted">{t(`stock.kind.${l.kind}`)}</span>
                    </td>
                    <td data-label={t("stock.lot")}>
                      <span className="code">{l.lotNumber}</span>{" "}
                      <span className="muted">({l.depot})</span>
                    </td>
                    <td data-label={t("stock.expires")}>
                      <span className="nowrap">{l.expiresOn}</span>{" "}
                      <span
                        className={
                          l.status === "ok"
                            ? "flag ok"
                            : l.status === "expiring"
                              ? "flag abnormal"
                              : "flag critical"
                        }
                      >
                        {t(`stock.expiry.${l.status}`)}
                      </span>
                    </td>
                    <td className="num" data-label={t("stock.quantity")}>
                      <strong>{l.quantity}</strong> {l.unit}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
        )}
      </div>
      <div className="stack">
        <div className="card">
          <h2>{t("stock.alerts")}</h2>
          <ErrorBox error={live.error} />
          <div className="alert-list" tabIndex={0} role="region" aria-label={t("stock.alerts")}>
            {alerts?.expiry
              .filter((e) => e.status === "expired")
              .map((e) => (
                <ExpiryLine key={`${e.lotId}-${e.depot}`} lot={e} />
              ))}
            {alerts?.belowThreshold.map((b) => (
              <p key={b.itemCode} className="warn" data-below={b.itemCode}>
                {t("stock.belowThreshold", {
                  item: itemLabel(b),
                  total: b.total,
                  minimum: b.minimum,
                })}
              </p>
            ))}
            {alerts?.expiry
              .filter((e) => e.status !== "expired")
              .map((e) => (
                <ExpiryLine key={`${e.lotId}-${e.depot}`} lot={e} />
              ))}
          </div>
          {alerts && alerts.belowThreshold.length === 0 && alerts.expiry.length === 0 && (
            <Empty>{t("stock.noAlerts")}</Empty>
          )}
        </div>
        <div className="card">
          <h2>{t("stock.threshold")}</h2>
          <Notice>{notice}</Notice>
          {threshold.item ? (
            <p>
              <strong className="code">{threshold.item.code}</strong>
            </p>
          ) : (
            <ItemPicker onPick={(item) => setThreshold({ ...threshold, item })} />
          )}
          <div className="inline">
            <input
              aria-label={t("stock.threshold")}
              placeholder={t("stock.quantity")}
              inputMode="numeric"
              value={threshold.minimum}
              onChange={(e) => setThreshold({ ...threshold, minimum: e.target.value })}
            />
            <Btn
              why={!threshold.item || !threshold.minimum.trim() ? t("why.fields") : null}
              onClick={() => void setMin()}
            >
              {t("stock.threshold.set")}
            </Btn>
          </div>
          <ErrorBox error={error} />
        </div>
      </div>
    </div>
  );
}

function ExpiryLine({ lot: e }: { lot: Alerts["expiry"][number] }): ReactNode {
  return (
    <p className={e.status === "expired" ? "warn critical-box" : "warn"}>
      <span>
        <strong>{e.itemCode}</strong> · {t("stock.lot")} {e.lotNumber} ·{" "}
        {t(`stock.expiry.${e.status}`)} ({e.expiresOn})
      </span>
    </p>
  );
}

function Receive(): ReactNode {
  const depots = useDepots();
  const [depot, setDepot] = useState("");
  const [item, setItem] = useState<Item | null>(null);
  const [lot, setLot] = useState("");
  const [expires, setExpires] = useState("");
  const [qty, setQty] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!depot && depots[0]) setDepot(depots[0].code);
  }, [depots, depot]);

  const submit = async (): Promise<void> => {
    if (!item) return;
    setError(null);
    setNotice("");
    try {
      await api("/api/stock/receipts", {
        method: "POST",
        body: {
          depot,
          lines: [
            {
              itemCode: item.code,
              lotNumber: lot.trim(),
              expiresOn: expires,
              quantity: Number(qty),
            },
          ],
        },
      });
      setNotice(t("stock.received", { item: item.code, lot: lot.trim() }));
      setItem(null);
      setLot("");
      setQty("");
    } catch (e) {
      setError(e);
    }
  };

  return (
    <div className="card form narrow-form">
      <Notice>{notice}</Notice>
      <label>
        {t("stock.depot")}
        <select
          aria-label={t("stock.depot")}
          value={depot}
          onChange={(e) => setDepot(e.target.value)}
        >
          {depots.map((d) => (
            <option key={d.code} value={d.code}>
              {d.name}
            </option>
          ))}
        </select>
      </label>
      {item ? (
        <p className="picked" data-picked={item.code}>
          <span className="grow">
            <strong className="code">{item.code}</strong> {itemLabel(item)}
          </span>
          <button
            className="icon-btn"
            aria-label={t("common.remove")}
            onClick={() => setItem(null)}
          >
            ×
          </button>
        </p>
      ) : (
        <ItemPicker onPick={setItem} />
      )}
      <label>
        {t("stock.lotNumber")}
        <input value={lot} onChange={(e) => setLot(e.target.value)} />
      </label>
      <label>
        {t("stock.expires")}
        <input type="date" value={expires} onChange={(e) => setExpires(e.target.value)} />
      </label>
      <label>
        {t("stock.quantity")}
        <input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} />
      </label>
      <ErrorBox error={error} />
      <Btn
        className="primary"
        why={!item || !lot.trim() || !expires || !qty.trim() ? t("why.fields") : null}
        onClick={() => void submit()}
      >
        {t("stock.receive")}
      </Btn>
    </div>
  );
}

function Transfer(): ReactNode {
  const depots = useDepots();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [lots, setLots] = useState<Lot[]>([]);
  const [lotId, setLotId] = useState("");
  const [qty, setQty] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!from && depots[0]) setFrom(depots[0].code);
    if (!to && depots[1]) setTo(depots[1].code);
  }, [depots, from, to]);
  const loadLots = useCallback(async () => {
    if (!from) return;
    try {
      const r = await api<{ lots: Lot[] }>(`/api/stock/levels?depot=${from}`);
      setLots(r.lots.filter((l) => l.status !== "expired"));
      setLotId("");
    } catch (e) {
      setError(e);
    }
  }, [from]);
  useEffect(() => {
    void loadLots();
  }, [loadLots]);

  const go = async (): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      const r = await api<{ number: string }>("/api/stock/transfers", {
        method: "POST",
        body: { from, to, lines: [{ lotId, quantity: Number(qty) }] },
      });
      setNotice(t("stock.transferred", { number: r.number }));
      setQty("");
      await loadLots();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="card form narrow-form">
      <Notice>{notice}</Notice>
      <label>
        {t("stock.transfer.from")}
        <select
          aria-label={t("stock.transfer.from")}
          value={from}
          onChange={(e) => setFrom(e.target.value)}
        >
          {depots.map((d) => (
            <option key={d.code} value={d.code}>
              {d.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t("stock.transfer.to")}
        <select
          aria-label={t("stock.transfer.to")}
          value={to}
          onChange={(e) => setTo(e.target.value)}
        >
          {depots.map((d) => (
            <option key={d.code} value={d.code}>
              {d.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t("stock.lot")}
        <select
          aria-label={t("stock.lot")}
          value={lotId}
          onChange={(e) => setLotId(e.target.value)}
        >
          <option value="">{t("stock.lot.choose")}</option>
          {lots.map((l) => (
            <option key={l.lotId} value={l.lotId}>
              {l.itemCode} · {l.lotNumber} · {l.quantity} {l.unit} · {l.expiresOn}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t("stock.quantity")}
        <input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} />
      </label>
      <ErrorBox error={error} />
      <Btn
        className="primary"
        why={!lotId || !qty.trim() || !from || !to ? t("why.fields") : null}
        onClick={() => void go()}
      >
        {t("stock.transfer.go")}
      </Btn>
    </div>
  );
}

function Recipes(): ReactNode {
  const [acts, setActs] = useState<Act[]>([]);
  const [act, setAct] = useState("");
  const [lines, setLines] = useState<RecipeLine[]>([]);
  const [responsible, setResponsible] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    api<Act[]>("/api/catalog/acts")
      .then((a) => {
        setActs(a);
        setAct((cur) => cur || a[0]?.code || "");
      })
      .catch(setError);
  }, []);
  useEffect(() => {
    if (!act) return;
    api<{ recipes: (RecipeLine & { responsible: string })[] }>(
      `/api/stock/recipes?act=${encodeURIComponent(act)}`,
    )
      .then((r) => {
        setLines(r.recipes);
        setResponsible(r.recipes[0]?.responsible ?? "");
      })
      .catch(setError);
  }, [act]);

  const save = async (): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      await api(`/api/stock/recipes/${encodeURIComponent(act)}`, {
        method: "PUT",
        body: {
          items: lines.map((l) => ({ itemCode: l.itemCode, quantity: l.quantity })),
          responsible: responsible.trim(),
          updatedOn: new Date().toISOString().slice(0, 10),
        },
      });
      setNotice(t("stock.recipes.saved", { act }));
    } catch (e) {
      setError(e);
    }
  };

  return (
    <div className="card form narrow-form">
      <p className="muted">{t("stock.recipes.hint")}</p>
      <Notice>{notice}</Notice>
      <label>
        {t("stock.recipes.act")}
        <select
          aria-label={t("stock.recipes.act")}
          value={act}
          onChange={(e) => setAct(e.target.value)}
        >
          {acts.map((a) => (
            <option key={a.code} value={a.code}>
              {a.code} · {label(a.labelFr, a.labelAr)}
            </option>
          ))}
        </select>
      </label>
      <ScrollTable>
        <table className="table" data-recipe={act}>
          <tbody>
            {lines.map((l, i) => (
              <tr key={l.itemCode} data-line={l.itemCode}>
                <td>
                  <span className="code">{l.itemCode}</span> {l.labelFr}
                </td>
                <td>
                  <input
                    aria-label={`${t("stock.quantity")} ${l.itemCode}`}
                    inputMode="numeric"
                    value={l.quantity}
                    onChange={(e) =>
                      setLines(
                        lines.map((x, j) =>
                          j === i ? { ...x, quantity: Number(e.target.value) || 0 } : x,
                        ),
                      )
                    }
                  />
                </td>
                <td>
                  <button
                    className="ghost"
                    aria-label={t("common.remove")}
                    onClick={() => setLines(lines.filter((_, j) => j !== i))}
                  >
                    ×
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollTable>
      <h2>{t("stock.recipes.add")}</h2>
      <ItemPicker
        onPick={(i) =>
          !lines.some((l) => l.itemCode === i.code) &&
          setLines([...lines, { itemCode: i.code, labelFr: i.labelFr, unit: i.unit, quantity: 1 }])
        }
      />
      <label>
        {t("stock.recipes.responsible")}
        <input value={responsible} onChange={(e) => setResponsible(e.target.value)} />
      </label>
      <ErrorBox error={error} />
      <Btn
        className="primary"
        why={
          !act || !responsible.trim() || lines.some((l) => l.quantity < 1) ? t("why.fields") : null
        }
        onClick={() => void save()}
      >
        {t("stock.recipes.save")}
      </Btn>
    </div>
  );
}

function Shortfalls(): ReactNode {
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const [error, setError] = useState<unknown>(null);
  const live = useLive(
    useCallback(
      async () => (await api<{ shortfalls: Shortfall[] }>("/api/stock/shortfalls")).shortfalls,
      [],
    ),
  );
  const list = live.data ?? [];
  const load = live.reload;
  const resolve = async (id: number): Promise<void> => {
    setError(null);
    try {
      await api(`/api/stock/shortfalls/${id}/resolve`, {
        method: "POST",
        body: { resolution: (reasons[id] ?? "").trim() },
      });
      await load();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="card">
      <p className="muted">{t("stock.shortfalls.hint")}</p>
      <ErrorBox error={error ?? live.error} />
      {!live.data && !live.error && <Skeleton />}
      {live.data?.length === 0 && <Empty>{t("stock.shortfalls.empty")}</Empty>}
      {list.map((s) => (
        <div key={s.id} className="warn" data-shortfall={s.itemCode}>
          <p className="item">
            <span className="grow">
              <strong>{s.labelFr}</strong> <span className="code">{s.itemCode}</span>
            </span>
            <span className="flag abnormal">
              {t("stock.shortfalls.missing", { missing: s.missing })}
            </span>
          </p>
          <p>
            {s.depot} · {s.actCode} {s.refId}
          </p>
          <div className="inline">
            <input
              aria-label={t("stock.shortfalls.resolution")}
              placeholder={t("stock.shortfalls.resolution")}
              value={reasons[s.id] ?? ""}
              onChange={(e) => setReasons({ ...reasons, [s.id]: e.target.value })}
            />
            <Btn
              why={(reasons[s.id] ?? "").trim().length < 5 ? t("why.reason", { n: 5 }) : null}
              onClick={() => void resolve(s.id)}
            >
              {t("stock.shortfalls.resolve")}
            </Btn>
          </div>
        </div>
      ))}
    </div>
  );
}

function Items(): ReactNode {
  const [csv, setCsv] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const live = useLive(
    useCallback(async () => (await api<{ items: Item[] }>("/api/stock/items")).items, []),
  );
  const load = live.reload;
  const run = async (): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      const r = await api<{ imported: number; rejected: unknown[] }>("/api/stock/items/import", {
        method: "POST",
        csv,
      });
      setNotice(t("stock.items.imported", { count: r.imported, rejected: r.rejected.length }));
      setCsv("");
      await load();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="cols">
      <div className="card form">
        <label>
          {t("stock.items.import")}
          <textarea
            rows={6}
            value={csv}
            onChange={(e) => setCsv(e.target.value)}
            placeholder="code,libelle_fr,libelle_ar,famille,unite,responsable,date_maj"
          />
        </label>
        <ErrorBox error={error} />
        <Notice>{notice}</Notice>
        <Btn className="primary" why={!csv.trim() ? t("why.csv") : null} onClick={() => void run()}>
          {t("stock.items.import.go")}
        </Btn>
      </div>
      <div className="card">
        <ErrorBox error={live.error} />
        {!live.data && !live.error && <Skeleton rows={6} />}
        <ScrollTable>
          <table className="table">
            <thead>
              <tr>
                <th>{t("cat.code")}</th>
                <th>{t("stock.item")}</th>
                <th>{t("stock.kind")}</th>
                <th>{t("stock.unit")}</th>
              </tr>
            </thead>
            <tbody>
              {live.data?.map((i) => (
                <tr key={i.code}>
                  <td>
                    <span className="code">{i.code}</span>
                  </td>
                  <td>
                    <strong>{itemLabel(i)}</strong>
                  </td>
                  <td>{t(`stock.kind.${i.kind}`)}</td>
                  <td>{i.unit}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      </div>
    </div>
  );
}
