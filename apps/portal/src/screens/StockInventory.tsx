import { useCallback, useState, type ReactNode } from "react";
import { api, type Me } from "../api.ts";
import { showDate, showTime } from "../care.tsx";
import { itemLabel, t } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import { PrintDialog } from "../Print.tsx";
import {
  Btn,
  Callout,
  Empty,
  ErrorBox,
  Notice,
  ScrollTable,
  SearchBox,
  Skeleton,
  confirmAction,
  useDraft,
  useLive,
} from "../ui.tsx";
import { DepotSelect, LotSearch, useDepots, wholeNumber } from "./StockParts.tsx";

/** Inventaire en deux temps : compter sans voir la quantité attendue, puis regarder les écarts et corriger avec un motif. */

interface SheetLot {
  lotId: string;
  itemCode: string;
  labelFr: string;
  labelAr: string | null;
  unit: string;
  lotNumber: string;
  expiresOn: string;
  extra?: boolean;
}
interface Sheet {
  depot: string;
  depotName: string;
  mark: number;
  lots: SheetLot[];
}
interface Gap {
  lotId: string;
  itemCode: string;
  lotNumber: string;
  expected: number;
  counted: number;
  gap: number;
  moved: boolean;
}
interface Past {
  number: string;
  depotName: string;
  reason: string;
  counted: number;
  gaps: { itemCode: string; lotNumber: string; expected: number; counted: number; gap: number }[];
  by: string | null;
  at: string;
}
interface Counting {
  sheet: Sheet;
  counts: Record<string, string>;
  /** Repère du dernier recomptage, lot par lot ; `mark` : celui des derniers écarts affichés. */
  marks: Record<string, number>;
  mark: number;
}

const signed = (n: number): string => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0");

export function StockInventory({ me }: { me: Me }): ReactNode {
  // Un comptage dure longtemps : il survit à un changement d'écran.
  const [draft, setDraft] = useDraft<Counting>(`inventory.${me.id}`);
  const [notice, setNotice] = useState("");
  const history = useLive(
    useCallback(
      async () => (await api<{ inventories: Past[] }>("/api/stock/inventories")).inventories,
      [],
    ),
    60_000,
  );
  return (
    <div className="stack">
      <Notice>{notice}</Notice>
      {draft ? (
        <Count
          draft={draft}
          setDraft={setDraft}
          onDone={async (number) => {
            setDraft(null);
            setNotice(t("inv.done", { number }));
            await history.reload();
          }}
        />
      ) : (
        <Start
          onStart={(sheet) => {
            setNotice("");
            setDraft({ sheet, counts: {}, marks: {}, mark: sheet.mark });
          }}
        />
      )}
      {!draft && (
        <div className="card" data-inventories>
          <h2>{t("inv.history")}</h2>
          <ErrorBox error={history.error} />
          {!history.data && !history.error && <Skeleton rows={3} />}
          {history.data?.length === 0 && <Empty>{t("inv.historyNone")}</Empty>}
          {history.data?.map((h) => (
            <details key={h.number} data-inventory={h.number}>
              <summary>
                <span className="code">{h.number}</span> · {h.depotName} · {showTime(h.at)} ·{" "}
                {t("inv.historyGaps", { n: h.gaps.length, total: h.counted })}
              </summary>
              <p>
                {h.reason} <span className="muted">({h.by})</span>
              </p>
              <ul>
                {h.gaps.map((g) => (
                  <li key={`${g.itemCode}/${g.lotNumber}`}>
                    <span className="code">
                      {g.itemCode} · {g.lotNumber}
                    </span>{" "}
                    <bdi dir="ltr">
                      {g.expected} → {g.counted} ({signed(g.gap)})
                    </bdi>
                  </li>
                ))}
              </ul>
            </details>
          ))}
        </div>
      )}
    </div>
  );
}

function Start({ onStart }: { onStart: (s: Sheet) => void }): ReactNode {
  const [error, setError] = useState<unknown>(null);
  const depots = useDepots(setError);
  const [depot, setDepot] = useState("");
  const [html, setHtml] = useState<string | null>(null);
  const url = `/api/stock/inventory/sheet`;
  const run = async (what: () => Promise<void>): Promise<void> => {
    setError(null);
    try {
      await what();
    } catch (e) {
      setError(e);
    }
  };
  const query = `?depot=${encodeURIComponent(depot)}`;
  return (
    <div className="card form narrow-form" data-inventory-start>
      <DepotSelect depots={depots} value={depot} onChange={setDepot} />
      <Callout>{t("inv.startHelp")}</Callout>
      <ErrorBox error={error} />
      <div className="actions">
        <Btn
          className="primary"
          why={depot ? null : t("why.depotFirst")}
          onClick={() => void run(async () => onStart(await api<Sheet>(url + query)))}
          data-count-start
        >
          {t("inv.start")}
        </Btn>
        {depot && (
          <button
            onClick={() =>
              void run(async () =>
                setHtml((await api<{ html: string }>(`${url}/print${query}`)).html),
              )
            }
            data-count-print
          >
            <Icon name="print" size={18} />
            {t("inv.print")}
          </button>
        )}
      </div>
      {html !== null && (
        <PrintDialog title={t("inv.print")} html={html} onClose={() => setHtml(null)} />
      )}
    </div>
  );
}

function Count({
  draft,
  setDraft,
  onDone,
}: {
  draft: Counting;
  setDraft: (d: Counting | null) => void;
  onDone: (number: string) => Promise<void>;
}): ReactNode {
  const { sheet, counts, marks } = draft;
  const [filter, setFilter] = useState("");
  const [gaps, setGaps] = useState<Gap[] | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<unknown>(null);
  const filled = sheet.lots.filter((l) => (counts[l.lotId] ?? "").trim() !== "");
  const wrong = filled.some((l) => Number.isNaN(wholeNumber(counts[l.lotId] ?? "")));
  const needle = filter.trim().toLowerCase();
  const shown = sheet.lots.filter((l) =>
    `${l.itemCode} ${l.labelFr} ${l.labelAr ?? ""} ${l.lotNumber}`.toLowerCase().includes(needle),
  );
  const send = (apply: boolean) =>
    api<{ number: string | null; mark?: number; gaps: Gap[] }>("/api/stock/inventory", {
      method: "POST",
      body: {
        depot: sheet.depot,
        mark: sheet.mark,
        apply,
        ...(apply ? { reason: reason.trim() } : {}),
        counts: filled.map((l) => {
          const seen = apply ? gaps?.find((g) => g.lotId === l.lotId) : undefined;
          return {
            lotId: l.lotId,
            counted: wholeNumber(counts[l.lotId] ?? ""),
            mark: marks[l.lotId] ?? sheet.mark,
            ...(seen ? { expected: seen.expected } : {}),
          };
        }),
      },
    });
  const preview = async (): Promise<void> => {
    setError(null);
    try {
      const r = await send(false);
      setGaps(r.gaps);
      setDraft({ ...draft, mark: r.mark ?? draft.mark });
    } catch (e) {
      setError(e);
    }
  };
  const apply = async (): Promise<void> => {
    if (!gaps) return;
    const n = gaps.filter((g) => g.gap !== 0).length;
    if (n > 0 && !(await confirmAction(t("inv.applyAsk", { n, depot: sheet.depotName })))) return;
    setError(null);
    try {
      await onDone((await send(true)).number ?? "");
    } catch (e) {
      // Le stock a bougé entre-temps : on montre les écarts à jour, avec le message.
      await preview();
      setError(e);
    }
  };

  if (gaps) {
    const changed = gaps.filter((g) => g.gap !== 0).length;
    const name = (g: Gap): string => {
      const l = sheet.lots.find((x) => x.lotId === g.lotId);
      return l ? itemLabel(l) : g.itemCode;
    };
    // Les écarts d'abord : c'est eux qu'il faut vérifier.
    const rows = [...gaps].sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap));
    return (
      <div className="card form" data-gaps>
        <h2>{t("inv.gaps", { depot: sheet.depotName })}</h2>
        <p>
          {changed === 0 ? t("inv.noGap") : t("inv.gapCount", { n: changed, total: gaps.length })}
        </p>
        <ScrollTable name={t("inv.gaps", { depot: sheet.depotName })}>
          <table className="table stacked">
            <thead>
              <tr>
                <th>{t("stock.item")}</th>
                <th>{t("stock.lot")}</th>
                <th className="num">{t("inv.expected")}</th>
                <th className="num">{t("inv.counted")}</th>
                <th className="num">{t("inv.gap")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((g) => (
                <tr key={g.lotId} data-gap={g.lotNumber}>
                  <td>
                    <strong>{name(g)}</strong>
                    {g.moved && (
                      <>
                        <br />
                        <span className="flag abnormal">{t("inv.moved")}</span>
                      </>
                    )}
                  </td>
                  <td data-label={t("stock.lot")}>
                    <span className="code">{g.lotNumber}</span>
                  </td>
                  <td className="num" data-label={t("inv.expected")}>
                    {g.expected}
                  </td>
                  <td className="num" data-label={t("inv.counted")}>
                    {g.counted}
                  </td>
                  <td className="num" data-label={t("inv.gap")}>
                    <span className={g.gap === 0 ? undefined : "flag abnormal"}>
                      <bdi dir="ltr">{signed(g.gap)}</bdi>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
        <label>
          {t("inv.reason")}
          <input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        </label>
        <ErrorBox error={error} />
        <div className="actions">
          <button
            onClick={() => {
              setError(null);
              setGaps(null);
            }}
          >
            {t("inv.back")}
          </button>
          <Btn
            className="primary"
            why={reason.trim().length < 5 ? t("why.reason", { n: 5 }) : null}
            onClick={() => void apply()}
            data-count-apply
          >
            {changed === 0 ? t("common.save") : t("inv.apply")}
          </Btn>
        </div>
      </div>
    );
  }
  return (
    <div className="card form" data-counting>
      <h2>{t("inv.count", { depot: sheet.depotName })}</h2>
      <p className="muted">{t("inv.progress", { n: filled.length, total: sheet.lots.length })}</p>
      {sheet.lots.length === 0 && <Empty icon="stock">{t("inv.empty")}</Empty>}
      {sheet.lots.length > 8 && (
        <SearchBox
          aria-label={t("stock.filter")}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      )}
      {shown.length > 0 && (
        <ScrollTable name={t("inv.count", { depot: sheet.depotName })}>
          <table className="table stacked">
            <thead>
              <tr>
                <th>{t("stock.item")}</th>
                <th>{t("stock.lot")}</th>
                <th>{t("stock.expires")}</th>
                <th>{t("inv.counted")}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((l) => (
                <tr key={l.lotId} data-count={l.lotNumber}>
                  <td>
                    <strong>{itemLabel(l)}</strong>{" "}
                    {l.extra && <span className="flag">{t("inv.lotExtra")}</span>}
                  </td>
                  <td data-label={t("stock.lot")}>
                    <span className="code">{l.lotNumber}</span>
                  </td>
                  <td data-label={t("stock.expires")}>
                    <span className="nowrap">{showDate(l.expiresOn)}</span>
                  </td>
                  <td data-label={`${t("inv.counted")} (${l.unit})`}>
                    <input
                      className="short"
                      aria-label={`${t("inv.counted")} · ${l.itemCode} · ${l.lotNumber}`}
                      inputMode="numeric"
                      value={counts[l.lotId] ?? ""}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          counts: { ...counts, [l.lotId]: e.target.value },
                          marks: { ...marks, [l.lotId]: draft.mark },
                        })
                      }
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      )}
      <h3>{t("inv.found")}</h3>
      <p className="muted">{t("inv.foundHelp")}</p>
      <LotSearch
        text={t("trace.search")}
        keep={(l) => l.manageable && !sheet.lots.some((x) => x.lotId === l.lotId)}
        onPick={(l) =>
          setDraft({ ...draft, sheet: { ...sheet, lots: [{ ...l, extra: true }, ...sheet.lots] } })
        }
      />
      <ErrorBox error={error} />
      <div className="actions">
        <button
          onClick={() =>
            void (async () => {
              if (filled.length === 0 || (await confirmAction(t("inv.abandonAsk")))) setDraft(null);
            })()
          }
        >
          {t("inv.abandon")}
        </button>
        <Btn
          className="primary"
          why={filled.length === 0 ? t("why.countOne") : wrong ? t("why.countWhole") : null}
          onClick={() => void preview()}
          data-count-preview
        >
          {t("inv.preview")}
        </Btn>
      </div>
    </div>
  );
}
