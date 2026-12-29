import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { t, useLang } from "./i18n.ts";

export interface Point {
  /** Jour AAAA-MM-JJ, ou relevé AAAA-MM-JJTHH:MM (heure de Djibouti). */
  date: string;
  value: number | null;
}

const compact = new Intl.NumberFormat("fr-FR", { notation: "compact", maximumFractionDigits: 1 });
const hour = (d: string): string => (d.length > 10 ? ` ${d.slice(11, 16)}` : "");
const shortDay = (d: string): string => `${d.slice(8, 10)}/${d.slice(5, 7)}${hour(d)}`;
const longDay = (d: string, lang: string): string =>
  new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString(lang === "ar" ? "ar" : "fr-FR", {
    weekday: "short",
    day: "numeric",
    month: "long",
  }) + hour(d);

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
  measure,
}: {
  title: string;
  points: Point[];
  kind: "bar" | "line";
  format: (v: number) => string;
  /** Mesure sans zéro utile (température, pouls) : l'axe se cale sur les valeurs lues. */
  measure?: boolean;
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
  const min = measure && values.length > 0 ? Math.min(...values) : Math.min(0, ...values);
  const max = measure && values.length > 0 ? Math.max(min + 1, ...values) : Math.max(1, ...values);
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
  const floor = y(Math.max(lo, 0));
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
                  d={`M${x(run[0] ?? 0)} ${floor}L${run.map(at).join("L")}L${x(run.at(-1) ?? 0)} ${floor}z`}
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
              <text key={i} x={x(i)} y={H + 18} textAnchor="middle">
                {shortDay(p.date)}
              </text>
            ) : null,
          )}
        </svg>
      </div>
    </figure>
  );
}

export interface ControlPoint {
  id: number;
  /** Écart à la cible, en écarts types. */
  z: number;
  status: "ok" | "warning" | "reject";
  date: string;
  /** Lecture en toutes lettres : date, valeur, état. */
  text: string;
}

const CONTROL_H = 220;
/** Au-delà, le point est dessiné au bord : une valeur aberrante n'écrase pas toutes les autres. */
const LIMIT = 4.5;

/**
 * Carte de contrôle (Levey-Jennings) : la cible au centre, des lignes à 1, 2 et 3 écarts types. L'état se lit à la forme du
 * point autant qu'à sa couleur : rond conforme, losange en alerte, croix rejeté.
 */
export function ControlChart({
  title,
  points,
}: {
  title: string;
  points: ControlPoint[];
}): ReactNode {
  const rtl = useLang() === "ar";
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
  const band = (width - AXIS - END) / Math.max(n, 1);
  const x = (i: number): number => {
    const v = AXIS + band * (i + 0.5);
    return rtl ? width - v : v;
  };
  const y = (z: number): number =>
    TOP + ((LIMIT - Math.max(-LIMIT, Math.min(LIMIT, z))) / (2 * LIMIT)) * (CONTROL_H - TOP);
  const onKey = (e: KeyboardEvent): void => {
    const forward = rtl ? "ArrowLeft" : "ArrowRight";
    const back = rtl ? "ArrowRight" : "ArrowLeft";
    if (e.key === forward) setActive(Math.min(n - 1, shown + 1));
    else if (e.key === back) setActive(Math.max(0, shown - 1));
    else if (e.key === "Home") setActive(0);
    else if (e.key === "End") setActive(n - 1);
    else return;
    e.preventDefault();
  };
  const r = Math.max(3, Math.min(5, band / 3));
  const mark = (p: ControlPoint, i: number): ReactNode => {
    const [cx, cy] = [x(i), y(p.z)];
    if (p.status === "ok") return <circle className="dot" cx={cx} cy={cy} r={r} />;
    const d = r + 2;
    return p.status === "warning" ? (
      <path
        className="qc-warning"
        d={`M${cx} ${cy - d}L${cx + d} ${cy}L${cx} ${cy + d}L${cx - d} ${cy}z`}
      />
    ) : (
      <path
        className="qc-reject"
        d={`M${cx - d} ${cy - d}L${cx + d} ${cy + d}M${cx + d} ${cy - d}L${cx - d} ${cy + d}`}
      />
    );
  };
  return (
    <figure className="trend" data-control-chart>
      <figcaption>
        <h3>{title}</h3>
        <p className="trend-value" aria-live={active === null ? "off" : "polite"}>
          {points[shown]?.text}
        </p>
      </figcaption>
      <div
        ref={box}
        className="trend-plot"
        tabIndex={0}
        role="group"
        aria-label={t("chart.control", { title, value: points[shown]?.text ?? "" })}
        onKeyDown={onKey}
        onBlur={() => setActive(null)}
        onPointerMove={(e) => {
          const b = e.currentTarget.getBoundingClientRect();
          const px = rtl ? b.right - e.clientX : e.clientX - b.left;
          setActive(Math.max(0, Math.min(n - 1, Math.floor((px - AXIS) / band))));
        }}
        onPointerLeave={() => setActive(null)}
      >
        <svg width={width} height={CONTROL_H + BASE} aria-hidden="true" focusable="false">
          {active !== null && (
            <rect
              className="hover-band"
              x={x(shown) - band / 2}
              y={0}
              width={band}
              height={CONTROL_H}
            />
          )}
          {[-3, -2, -1, 0, 1, 2, 3].map((z) => (
            <g key={z}>
              <line
                className={z === 0 ? "axis" : `qc-line sd${Math.abs(z)}`}
                x1={rtl ? 0 : AXIS}
                x2={rtl ? width - AXIS : width}
                y1={y(z)}
                y2={y(z)}
              />
              <text
                x={rtl ? width - AXIS + 8 : AXIS - 8}
                y={y(z) + 4}
                textAnchor={rtl ? "start" : "end"}
              >
                {z === 0 ? "0" : `${z > 0 ? "+" : "−"}${Math.abs(z)}`}
              </text>
            </g>
          ))}
          {n > 1 && (
            <path
              className="stroke thin"
              d={`M${points.map((p, i) => `${x(i).toFixed(1)} ${y(p.z).toFixed(1)}`).join("L")}`}
            />
          )}
          {points.map((p, i) => (
            <g key={p.id}>{mark(p, i)}</g>
          ))}
          {points.map((p, i) =>
            (i === 0 && n > 1) || i === n - 1 ? (
              <text
                key={p.id}
                x={x(i)}
                y={CONTROL_H + 18}
                textAnchor={n === 1 ? "middle" : (i === 0) === !rtl ? "start" : "end"}
              >
                {p.date}
              </text>
            ) : null,
          )}
        </svg>
      </div>
    </figure>
  );
}
