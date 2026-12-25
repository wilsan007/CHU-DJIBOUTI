import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { t, useLang } from "./i18n.ts";

export interface Point {
  /** AAAA-MM-JJ */
  date: string;
  value: number | null;
}

const compact = new Intl.NumberFormat("fr-FR", { notation: "compact", maximumFractionDigits: 1 });
const shortDay = (d: string): string => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const longDay = (d: string, lang: string): string =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString(lang === "ar" ? "ar" : "fr-FR", {
    weekday: "short",
    day: "numeric",
    month: "long",
  });

/** Pas « rond » (1, 2, 2,5, 5 × 10ⁿ) pour deux à quatre graduations lisibles. */
function step(span: number): number {
  const raw = span / 3;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const nice = [1, 2, 2.5, 5, 10].find((n) => n * pow >= raw) ?? 10;
  return Math.max(1, nice * pow);
}

const H = 150;
const TOP = 10;
const BASE = 24;
const AXIS = 46;
/** Place pour la dernière date. */
const END = 14;

/**
 * Une série sur quelques jours : barres (quantités par jour) ou ligne (mesure continue, les jours sans donnée restent un
 * trou). La valeur du jour survolé ou choisi au clavier (← →) se lit en toutes lettres au-dessus du tracé ; en arabe le
 * temps s'écoule de droite à gauche.
 */
export function Trend({
  title,
  points,
  kind,
  format,
}: {
  title: string;
  points: Point[];
  kind: "bar" | "line";
  format: (v: number) => string;
}): ReactNode {
  const lang = useLang();
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(360);
  const [active, setActive] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setWidth(Math.max(220, el.clientWidth)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const n = points.length;
  const shown = Math.min(active ?? n - 1, n - 1);
  const values = points.flatMap((p) => (p.value === null ? [] : [p.value]));
  const min = Math.min(0, ...values);
  const max = Math.max(1, ...values);
  const s = step(max - min);
  const lo = Math.floor(min / s) * s;
  const hi = Math.ceil(max / s) * s;
  const ticks = Array.from({ length: Math.round((hi - lo) / s) + 1 }, (_, i) => lo + i * s);
  const rtl = lang === "ar";
  const plot = width - AXIS - END;
  const band = plot / Math.max(n, 1);
  const x = (i: number): number => {
    const v = AXIS + band * (i + 0.5);
    return rtl ? width - v : v;
  };
  const y = (v: number): number => TOP + (1 - (v - lo) / (hi - lo)) * (H - TOP);
  const bar = Math.min(24, band - 2);
  const text = (i: number): string => {
    const p = points[i];
    if (!p) return "";
    return `${longDay(p.date, lang)} : ${p.value === null ? t("chart.noData") : format(p.value)}`;
  };

  const onKey = (e: KeyboardEvent): void => {
    const next = rtl ? "ArrowLeft" : "ArrowRight";
    const prev = rtl ? "ArrowRight" : "ArrowLeft";
    if (e.key === next) setActive(Math.min(n - 1, shown + 1));
    else if (e.key === prev) setActive(Math.max(0, shown - 1));
    else if (e.key === "Home") setActive(0);
    else if (e.key === "End") setActive(n - 1);
    else return;
    e.preventDefault();
  };

  // Segments continus de la ligne : un jour sans donnée l'interrompt.
  const runs: number[][] = [];
  points.forEach((p, i) => {
    if (p.value === null) return;
    const last = runs.at(-1);
    if (last && last.at(-1) === i - 1) last.push(i);
    else runs.push([i]);
  });
  const at = (i: number): string => `${x(i).toFixed(1)} ${y(points[i]?.value ?? 0).toFixed(1)}`;

  return (
    <figure className="trend">
      <figcaption>
        <h3>{title}</h3>
        <p className="trend-value" aria-live={active === null ? "off" : "polite"}>
          {text(shown)}
        </p>
      </figcaption>
      <div
        ref={box}
        className="trend-plot"
        tabIndex={0}
        role="group"
        aria-label={t("chart.label", { title, value: text(shown) })}
        onKeyDown={onKey}
        onBlur={() => setActive(null)}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const px = rtl ? r.right - e.clientX : e.clientX - r.left;
          setActive(Math.max(0, Math.min(n - 1, Math.floor((px - AXIS) / band))));
        }}
        onPointerLeave={() => setActive(null)}
      >
        <svg width={width} height={H + BASE} aria-hidden="true" focusable="false">
          {ticks.map((v) => (
            <g key={v}>
              <line
                className={v === 0 ? "axis" : "grid-line"}
                x1={rtl ? 0 : AXIS}
                x2={rtl ? width - AXIS : width}
                y1={y(v)}
                y2={y(v)}
              />
              <text
                x={rtl ? width - AXIS + 8 : AXIS - 8}
                y={y(v) + 4}
                textAnchor={rtl ? "start" : "end"}
              >
                {compact.format(v)}
              </text>
            </g>
          ))}
          {active !== null && (
            <rect className="hover-band" x={x(shown) - band / 2} y={0} width={band} height={H} />
          )}
          {kind === "bar" &&
            points.map((p, i) => {
              const v = p.value ?? 0;
              if (v === 0) return null;
              const h = Math.max(2, Math.abs(y(v) - y(0)));
              const r = Math.min(4, h, bar / 2);
              const dir = v > 0 ? -1 : 1;
              const l = x(i) - bar / 2;
              return (
                <path
                  key={p.date}
                  className={i === shown ? "mark" : "mark past"}
                  d={`M${l} ${y(0)}v${dir * (h - r)}q0 ${dir * r} ${r} ${dir * r}h${bar - 2 * r}q${r} 0 ${r} ${-dir * r}v${-dir * (h - r)}z`}
                />
              );
            })}
          {kind === "line" &&
            runs.map((run) => (
              <g key={run[0]}>
                <path
                  className="area"
                  d={`M${x(run[0] ?? 0)} ${y(0)}L${run.map(at).join("L")}L${x(run.at(-1) ?? 0)} ${y(0)}z`}
                />
                <path className="stroke" d={`M${run.map(at).join("L")}`} />
                {run.length === 1 && (
                  <circle
                    className="dot"
                    cx={x(run[0] ?? 0)}
                    cy={y(points[run[0] ?? 0]?.value ?? 0)}
                    r="3"
                  />
                )}
              </g>
            ))}
          {kind === "line" && points[shown]?.value != null && (
            <circle className="dot" cx={x(shown)} cy={y(points[shown].value)} r="5" />
          )}
          {points.map((p, i) =>
            i === 0 || i === n - 1 || i === Math.floor((n - 1) / 2) ? (
              <text key={p.date} x={x(i)} y={H + 18} textAnchor="middle">
                {shortDay(p.date)}
              </text>
            ) : null,
          )}
        </svg>
      </div>
    </figure>
  );
}
