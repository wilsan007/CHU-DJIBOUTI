import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  itemName,
  show,
  withUnit,
  type Fluid,
  type IcuItem,
  type Measure,
  type Sheet,
} from "../../icu.tsx";
import { localTime } from "../../inpatient.tsx";
import { t } from "../../i18n.ts";
import { ScrollTable } from "../../ui.tsx";

const HOUR = 3_600_000;
const VITALS = ["temperature", "pulse", "systolic", "diastolic", "spo2"] as const;
const MORE_VITALS = ["weight", "height"] as const;

interface Cell {
  text: string;
  /** Anciennes valeurs corrigées : barrées sous la valeur retenue. */
  old?: string[];
  /** Nombre de valeurs retenues dans cette heure : la case montre la dernière (ou la somme), le détail les montre toutes. */
  count?: number;
  unusual?: boolean;
  /** Lu à voix haute à la place d'un signe. */
  say?: string;
}
interface Row {
  key: string;
  name: string;
  cells: (Cell | undefined)[];
  total?: string;
  strong?: boolean;
}
interface Group {
  key: string;
  rows: Row[];
}

const hourOf = (sheet: Sheet, iso: string): number =>
  Math.floor((Date.parse(iso) - Date.parse(sheet.from)) / HOUR);

/** Range des valeurs dans leurs 24 cases ; `merge` dit quoi montrer quand une heure en a plusieurs. */
function place<T extends { superseded: boolean }>(
  sheet: Sheet,
  list: readonly T[],
  at: (x: T) => string,
  text: (x: T) => string | null,
  merge: (kept: T[]) => string,
  unusual: (x: T) => boolean = () => false,
): (Cell | undefined)[] {
  return Array.from({ length: 24 }, (_, h) => {
    const here = list.filter((x) => hourOf(sheet, at(x)) === h);
    const kept = here.filter((x) => !x.superseded && text(x) !== null);
    const old = here.flatMap((x) => (x.superseded ? (text(x) ?? []) : []));
    if (kept.length + old.length === 0) return undefined;
    return {
      text: kept.length > 0 ? merge(kept) : "",
      old,
      count: kept.length,
      unusual: kept.some(unusual),
    };
  });
}
const sum = (list: readonly Fluid[]): number => list.reduce((n, f) => n + (f.volumeMl ?? 0), 0);
const some = (cells: readonly unknown[]): boolean => cells.some((c) => c !== undefined);

function vitalRows(sheet: Sheet): Row[] {
  return [...VITALS, ...MORE_VITALS].flatMap((kind): Row[] => {
    const list = sheet.records
      .flatMap((r) =>
        r.vitals
          .filter((v) => v.kind === kind)
          .map((v) => ({ ...v, superseded: r.superseded, observedAt: r.observedAt })),
      )
      .sort((a, b) => a.observedAt.localeCompare(b.observedAt));
    const cells = place(
      sheet,
      list,
      (v) => v.observedAt,
      (v) => show(v.value),
      (kept) => show(kept.at(-1)?.value),
      (v) => v.unusual,
    );
    return some(cells) || (VITALS as readonly string[]).includes(kind)
      ? [{ key: kind, name: t(`icu.vital.${kind}`), cells }]
      : [];
  });
}

function measureRows(sheet: Sheet, items: readonly IcuItem[]): Row[] {
  return items.flatMap((i): Row[] => {
    const list = sheet.measures.filter((m) => m.code === i.code);
    const cells = place<Measure>(
      sheet,
      list,
      (m) => m.observedAt,
      (m) => (m.value === null ? null : show(m.value)),
      (kept) => show(kept.at(-1)?.value),
      (m) => m.unusual,
    );
    return some(cells) ? [{ key: i.code, name: withUnit(i), cells }] : [];
  });
}

function fluidRows(sheet: Sheet, direction: "in" | "out"): Row[] {
  const all = sheet.fluids.filter((f) => f.direction === direction);
  const total = (list: readonly Fluid[]): string => {
    const kept = list.filter((f) => !f.superseded && f.volumeMl !== null);
    return kept.length > 0 ? show(sum(kept)) : "—";
  };
  const row = (key: string, name: string, list: readonly Fluid[], strong = false): Row => ({
    key,
    name,
    strong,
    total: total(list),
    cells: place<Fluid>(
      sheet,
      strong ? list.filter((f) => !f.superseded) : list,
      (f) => f.observedAt,
      (f) => (f.volumeMl === null ? null : show(f.volumeMl)),
      (kept) => show(sum(kept)),
    ).map((c) => (c && strong ? { text: c.text } : c)),
  });
  const codes = sheet.items.filter((i) => all.some((f) => f.code === i.code));
  return [
    ...codes.map((i) =>
      row(
        i.code,
        itemName(sheet.items, i.code),
        all.filter((f) => f.code === i.code),
      ),
    ),
    ...(codes.length > 0
      ? [row(`total-${direction}`, t(`icu.total.${direction}`), all, true)]
      : []),
  ];
}

/** Bilan depuis le début de la journée, heure après heure, jusqu'à l'heure en cours. */
function balanceRow(sheet: Sheet, now: number): Row[] {
  const kept = sheet.fluids.filter((f) => !f.superseded && f.volumeMl !== null);
  if (kept.length === 0) return [];
  const first = Math.min(...kept.map((f) => hourOf(sheet, f.observedAt)));
  const signed = (n: number): string =>
    `\u2066${n > 0 ? "+" : n < 0 ? "\u2212" : ""}${show(Math.abs(n))}\u2069`;
  const until = (h: number): number =>
    kept
      .filter((f) => hourOf(sheet, f.observedAt) <= h)
      .reduce((n, f) => n + (f.direction === "in" ? 1 : -1) * (f.volumeMl ?? 0), 0);
  return [
    {
      key: "balance",
      name: t("icu.total.running"),
      strong: true,
      total: signed(until(23)),
      cells: Array.from({ length: 24 }, (_, h) =>
        h < first || h > now ? undefined : { text: signed(until(h)) },
      ),
    },
  ];
}

/** Traitements prescrits : fait, pas fait, en retard, à venir. Ils se notent dans l'onglet « Traitements ». */
function treatmentRows(sheet: Sheet): Row[] {
  const rows = new Map<string, Row>();
  const add = (id: string, name: string, at: string, mark: string, state: string): void => {
    const row = rows.get(id) ?? {
      key: id,
      name,
      cells: Array<Cell | undefined>(24).fill(undefined),
    };
    const h = hourOf(sheet, at);
    const before = row.cells[h];
    row.cells[h] = {
      text: `${before?.text ?? ""}${mark}`,
      say: [before?.say, `${t(`icu.dose.${state}`)} ${localTime(at)}`].filter(Boolean).join(", "),
      unusual: Boolean(before?.unusual) || state === "late" || state === "notDone",
    };
    rows.set(id, row);
  };
  const now = Date.now();
  for (const d of sheet.treatments.doses) {
    const a = d.administration;
    const [mark, state] = a
      ? a.outcome === "given"
        ? ["✓", "given"]
        : ["✕", "notDone"]
      : Date.parse(d.scheduledFor) < now
        ? ["!", "late"]
        : ["○", "todo"];
    add(d.order.id, d.order.label, d.scheduledFor, mark as string, state as string);
  }
  for (const x of sheet.treatments.asNeeded)
    for (const a of x.administrations)
      add(
        x.order.id,
        x.order.label,
        a.givenAt,
        a.outcome === "given" ? "✓" : "✕",
        a.outcome === "given" ? "given" : "notDone",
      );
  return [...rows.values()];
}

/**
 * La journée d'un coup d'œil : 24 heures côte à côte si la place le permet, deux fois 12 heures sur une tablette, et sur un
 * téléphone un seul tableau qui défile et s'ouvre sur l'heure en cours.
 */
export function IcuGrid({
  sheet,
  hour,
  onHour,
}: {
  sheet: Sheet;
  hour: number | null;
  onHour: (h: number) => void;
}): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const watch = new ResizeObserver(() => setWidth(el.clientWidth));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const size = width >= 480 && width < 1040 ? 12 : 24;
  const now = Math.floor((Date.now() - Date.parse(sheet.from)) / HOUR);
  const current = now >= 0 && now < 24;
  // Téléphone : l'heure en cours est à l'écran dès l'ouverture, sans toucher au défilement ensuite.
  useEffect(() => {
    const scroll = box.current?.querySelector(".scroll");
    const head = box.current?.querySelector("th.now");
    if (!scroll || !head || width === 0 || scroll.scrollWidth <= scroll.clientWidth) return;
    const a = scroll.getBoundingClientRect();
    const b = head.getBoundingClientRect();
    // Aux deux tiers dans le sens de lecture : la colonne des intitulés, fixe, ne la cache pas.
    const share = getComputedStyle(scroll).direction === "rtl" ? 1 / 3 : 2 / 3;
    scroll.scrollBy({ left: b.left + b.width / 2 - (a.left + a.width * share) });
  }, [size, width, sheet.date]);

  const of = (section: string): IcuItem[] => sheet.items.filter((i) => i.section === section);
  const groups: Group[] = [
    { key: "vitals", rows: vitalRows(sheet) },
    { key: "ventilation", rows: measureRows(sheet, of("ventilation")) },
    { key: "monitoring", rows: measureRows(sheet, of("monitoring")) },
    { key: "score", rows: measureRows(sheet, of("score")) },
    { key: "fluid_in", rows: fluidRows(sheet, "in") },
    { key: "fluid_out", rows: fluidRows(sheet, "out") },
    { key: "balance", rows: balanceRow(sheet, now) },
    { key: "treatments", rows: treatmentRows(sheet) },
  ].filter((g) => g.rows.length > 0);
  const blocks = Array.from({ length: 24 / size }, (_, b) =>
    Array.from({ length: size }, (_, i) => b * size + i),
  );
  const name = (h: number): string =>
    localTime(new Date(Date.parse(sheet.from) + h * HOUR).toISOString());
  return (
    <div className="icu-sheet stack" ref={box} data-icu-grid={size}>
      {width > 0 &&
        blocks.map((hours, b) => {
          const last = b === blocks.length - 1;
          return (
            <ScrollTable
              key={b}
              name={t("icu.block", {
                from: name(hours[0] as number),
                to: `${name(hours.at(-1) as number).slice(0, 2)}:59`,
              })}
            >
              <table className="table icu-grid">
                <thead>
                  <tr>
                    <th scope="col">{t("common.localTime")}</th>
                    {hours.map((h) => (
                      <th key={h} scope="col" className={current && h === now ? "now" : undefined}>
                        <button
                          type="button"
                          aria-pressed={hour === h}
                          aria-label={t("icu.hour", { at: name(h) })}
                          data-hour={h}
                          onClick={() => onHour(h)}
                        >
                          <bdi dir="ltr">{name(h).slice(0, 2)}</bdi>
                        </button>
                      </th>
                    ))}
                    {last && <th scope="col">{t("icu.total24")}</th>}
                  </tr>
                </thead>
                {groups.map((g) => (
                  <tbody key={g.key} data-group={g.key}>
                    <tr className="group">
                      <th scope="rowgroup" colSpan={hours.length + (last ? 2 : 1)}>
                        <span>{t(`icu.group.${g.key}`)}</span>
                      </th>
                    </tr>
                    {g.rows.map((r) => (
                      <tr key={r.key} className={r.strong ? "sum" : undefined} data-line={r.key}>
                        <th scope="row">
                          <bdi>{r.name}</bdi>
                        </th>
                        {hours.map((h) => {
                          const c = r.cells[h];
                          return (
                            <td
                              key={h}
                              data-at={h}
                              className={
                                [c?.unusual && "unusual", hour === h && "picked-hour"]
                                  .filter(Boolean)
                                  .join(" ") || undefined
                              }
                              onClick={() => onHour(h)}
                            >
                              {c && (
                                <>
                                  {c.say ? (
                                    <>
                                      <span aria-hidden="true">{c.text}</span>
                                      <span className="visually-hidden">{c.say}</span>
                                    </>
                                  ) : (
                                    <bdi className="cell-value" title={c.text}>
                                      {c.text}
                                    </bdi>
                                  )}
                                  {!c.say && c.unusual && (
                                    <span className="visually-hidden">
                                      {t("consult.vital.unusual")}
                                    </span>
                                  )}
                                  {(c.count ?? 0) > 1 && (
                                    <small
                                      className="cell-more"
                                      title={t("icu.several", { n: c.count ?? 0 })}
                                    >
                                      <bdi dir="ltr">×{c.count}</bdi>
                                    </small>
                                  )}
                                  {c.old?.map((o, i) => (
                                    <s key={i} className="cell-old">
                                      <bdi>{o}</bdi>
                                    </s>
                                  ))}
                                </>
                              )}
                            </td>
                          );
                        })}
                        {last && <td className="day-total">{r.total}</td>}
                      </tr>
                    ))}
                  </tbody>
                ))}
              </table>
            </ScrollTable>
          );
        })}
      <p className="muted">{t("icu.legend")}</p>
    </div>
  );
}
