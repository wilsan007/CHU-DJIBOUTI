import { useEffect, useState, type ReactNode } from "react";
import { api, type Me, untilLoaded } from "../api.ts";
import { itemLabel, t } from "../i18n.ts";
import { ErrorBox, SearchBox } from "../ui.tsx";

/** Pièces communes aux onglets du stock. */

export interface Item {
  code: string;
  labelFr: string;
  labelAr: string | null;
  kind: string;
  unit: string;
}
export interface Depot {
  code: string;
  name: string;
  kind: string;
  active: boolean;
  servesDepartment: string | null;
}

const DRUGS = ["drug"];
const SUPPLIES = ["consumable", "reagent", "supply"];
const BOTH = [...DRUGS, ...SUPPLIES];
/** Même partage que l'API : la pharmacie gère les médicaments, le magasin tout le reste. */
export const managedKinds = (me: Me): string[] =>
  me.roles.includes("pharmacy") ? (me.roles.includes("storekeeper") ? BOTH : DRUGS) : SUPPLIES;

export const wholeNumber = (s: string): number =>
  /^\d{1,7}$/.test(s.trim()) ? Number(s.trim()) : Number.NaN;

/** Dépôts ouverts. `onError` : pour un écran qui ne charge rien d'autre, et resterait vide sans dire pourquoi. */
export function useDepots(onError?: (e: unknown) => void): Depot[] {
  const [depots, setDepots] = useState<Depot[]>([]);
  useEffect(() => {
    return untilLoaded(
      () =>
        api<{ depots: Depot[] }>("/api/stock/depots").then((r) =>
          setDepots(r.depots.filter((d) => d.active)),
        ),
      onError,
    );
  }, [onError]);
  return depots;
}

export function DepotSelect({
  depots,
  value,
  onChange,
  text = t("stock.depot"),
}: {
  depots: Depot[];
  value: string;
  onChange: (code: string) => void;
  text?: string;
}): ReactNode {
  return (
    <label>
      {text}
      <select aria-label={text} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t("stock.depot.choose")}</option>
        {depots.map((d) => (
          <option key={d.code} value={d.code}>
            {d.name}
          </option>
        ))}
      </select>
    </label>
  );
}

export interface FoundLot {
  lotId: string;
  itemCode: string;
  labelFr: string;
  labelAr: string | null;
  unit: string;
  lotNumber: string;
  expiresOn: string;
  status: "expired" | "expiring" | "ok";
  manageable: boolean;
}

/** Recherche d'un lot, même épuisé. */
export function LotSearch({
  text,
  keep = () => true,
  onPick,
}: {
  text: string;
  keep?: (l: FoundLot) => boolean;
  onPick: (l: FoundLot) => void;
}): ReactNode {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<FoundLot[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    setHits(null);
    setError(null);
    if (q.trim().length < 2) return undefined;
    let current = true;
    const timer = setTimeout(() => {
      api<{ lots: FoundLot[] }>(`/api/stock/lots?q=${encodeURIComponent(q.trim())}`)
        .then((r) => current && setHits(r.lots))
        .catch((e: unknown) => current && setError(e));
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [q]);
  const shown = hits?.filter(keep);
  return (
    <div className="picker">
      <SearchBox aria-label={text} value={q} onChange={(e) => setQ(e.target.value)} />
      <ErrorBox error={error} />
      {shown?.length === 0 && <p className="muted">{t("common.noMatch", { q: q.trim() })}</p>}
      <ul className="list">
        {shown?.map((l) => (
          <li key={l.lotId}>
            <button
              className="row"
              data-found-lot={l.lotNumber}
              onClick={() => {
                onPick(l);
                setQ("");
              }}
            >
              <span className="row-top">
                <strong>{itemLabel(l)}</strong>
                <span className="code">{l.lotNumber}</span>
              </span>
              <span className="muted">
                {t(`stock.expiry.${l.status}`)} · {l.expiresOn}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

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
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (q.trim().length < 2) {
      setHits([]);
      return;
    }
    const timer = setTimeout(() => {
      api<{ items: Item[] }>(`/api/stock/items?q=${encodeURIComponent(q.trim())}`)
        .then((r) => {
          setHits(kinds ? r.items.filter((i) => kinds.includes(i.kind)) : r.items);
          setError(null);
        })
        .catch((e: unknown) => {
          setHits([]);
          setError(e);
        });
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
      <ErrorBox error={error} />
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
