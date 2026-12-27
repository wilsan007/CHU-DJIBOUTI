import type { ReactNode } from "react";

/** Icônes au trait, dessinées pour le portail (grille 24, trait 1,75). Décoratives : le texte voisin porte le sens. */
const PATHS = {
  reception: "M9 4h6v3H9zM9 5.5H6V20h12V5.5h-3M12 10.5v6M9 13.5h6",
  cashier: "M3 7h18v10H3zM12 14.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4zM6 10v4M18 10v4",
  claims: "M6 3h9l4 4v14H6zM15 3v4h4M9 12h7M9 16h4",
  doctor:
    "M6 4H4.5v5a4.5 4.5 0 0 0 9 0V4H12M9 13.5V16a4.5 4.5 0 0 0 9 0v-2.5M18 13.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
  lab: "M9 3h6M10 3v6.5L4.8 18a2 2 0 0 0 1.7 3h11a2 2 0 0 0 1.7-3L14 9.5V3M7.5 15h9",
  pharmacy: "M10.3 20.3a4.7 4.7 0 0 1-6.6-6.6l10-10a4.7 4.7 0 0 1 6.6 6.6zM8.7 8.7l6.6 6.6",
  stock: "M12 3l8 4.2v9.6L12 21l-8-4.2V7.2zM4 7.2l8 4.3 8-4.3M12 11.5V21",
  biomedical:
    "M14.5 6a4.5 4.5 0 0 0-5.9 5.9L3.5 17a2.1 2.1 0 0 0 3 3l5.1-5.1A4.5 4.5 0 0 0 17.5 9l-2.8 2.8-2.5-.5-.5-2.5z",
  imaging:
    "M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M12 7v10M9 9.5h6M8.5 12.5h7M9.5 15.5h5",
  hosp: "M3 5v14M3 15h18v4M21 15v-2.5a3 3 0 0 0-3-3h-7V15M7 12.5a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6z",
  maternity: "M12 3a3 3 0 1 0 0 6a3 3 0 0 0 0-6M9 21v-5c-2-1-2-6 3-6c6 0 6 7 2 8v3M12 14h.01",
  emergency: "M12 3l9.5 16.5h-19zM12 9.5v5M9.5 12h5",
  quality: "M12 3l7 3v5.5c0 4.4-3 8-7 9.5-4-1.5-7-5.1-7-9.5V6zM8.8 12l2.3 2.3 4.2-4.4",
  ambulance:
    "M2 16V7h11v9M13 10h4l4 3.5V16h-2M2 16h2M8 16h7M6 18a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 18a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM7.5 8.5v4M5.5 10.5h4",
  appointments: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M12 12.5v3l2 1.2",
  schedules: "M4 5h16v15H4zM4 9.5h16M9.3 9.5V20M14.6 9.5V20M4 14.7h16",
  child:
    "M12 4a5 5 0 1 0 0 10a5 5 0 0 0 0-10M10 9h.01M14 9h.01M10.5 11.5c1 .7 2 .7 3 0M7 21c0-3 2-5 5-5s5 2 5 5M12 4c0-1 1-2 2-1",
  material: "M18 3l3 3M19.5 4.5L16 8M13 5l6 6M14.5 6.5l-8 8V18h3.5l8-8M6.5 18L3 21M11 10l1.5 1.5",
  tickets: "M4 7h16v3a2 2 0 0 0 0 4v3H4v-3a2 2 0 0 0 0-4zM14 7v10M7.5 10.5h3M7.5 13.5h3",
  staff:
    "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.4a3.5 3.5 0 0 1 0 6.2M18 14.2a6.5 6.5 0 0 1 3.5 5.8",
  mySpace: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M9.5 15l2 2 3.5-3.5",
  direction: "M4 20V10M10 20V4M16 20v-7M21 20H3M20 8l-3-3",
  catalog: "M5 4h12a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2zM5 18a2 2 0 0 1 2-2h12M9 8h6",
  admin: "M8.5 15.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM12.5 11H21v3.5M17 11v3",
  search: "M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5L20 20",
  logout: "M10 4H5v16h5M14 8l4 4-4 4M18 12H9",
  sun: "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4",
  moon: "M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z",
  system: "M3 5h18v11H3zM9 20h6M12 16v4",
  patients:
    "M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2.5 19a5.5 5.5 0 0 1 11 0M16.5 11a3 3 0 1 0 0-6M16 14a5.5 5.5 0 0 1 5.5 5",
  help: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9.5a2.5 2.5 0 1 1 3.7 2.2c-.8.5-1.2 1-1.2 1.8M12 16.7v.1",
  language: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18",
  panel: "M4 5h16v14H4zM9.5 5v14",
  close: "M6 6l12 12M18 6L6 18",
  check: "M5 12.5l4.5 4.5L19 7.5",
  alert: "M12 4L2.5 20h19zM12 10v4.5M12 17.2v.1",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5.5M12 7.7v.1",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3.5 2",
  plus: "M12 5v14M5 12h14",
  back: "M15 5l-7 7 7 7",
  forward: "M9 5l7 7-7 7",
  print: "M7 8V3h10v5M7 17H4V8h16v9h-3M7 14h10v7H7z",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 21a7.5 7.5 0 0 1 15 0",
  offline:
    "M3 3l18 18M8.5 15.5a5 5 0 0 1 5.5-1M5 12a10 10 0 0 1 4-2.4M13 9a10 10 0 0 1 6 3M2.5 8.5A15 15 0 0 1 6 6.3M10 5a15 15 0 0 1 11.5 3.5M12 19v.1",
  table: "M4 5h16v14H4zM4 10h16M4 14.5h16M10 10v9",
  chart: "M4 20h16M7 16v-4M12 16V7M17 16v-6",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }): ReactNode {
  return (
    <svg
      className={`icon icon-${name}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

/** Une courbe de niveau fermée et irrégulière, calculée une fois : les rives successives du lac Assal. */
function contour(cx: number, cy: number, r: number, k: number): string {
  const pts: [number, number][] = [];
  for (let i = 0; i < 28; i += 1) {
    const a = (i / 28) * Math.PI * 2;
    const w =
      1 +
      0.16 * Math.sin(2 * a + 0.6 + k * 0.05) +
      0.08 * Math.sin(3 * a + 1.9 - k * 0.09) +
      0.035 * Math.sin(5 * a + k * 0.4);
    pts.push([cx + r * w * 1.25 * Math.cos(a), cy + r * w * Math.sin(a)]);
  }
  const mid = (p: [number, number], q: [number, number]): string =>
    `${((p[0] + q[0]) / 2).toFixed(1)} ${((p[1] + q[1]) / 2).toFixed(1)}`;
  const at = (i: number): [number, number] => pts[i % 28] as [number, number];
  let d = `M${mid(at(27), at(0))}`;
  for (let i = 0; i < 28; i += 1)
    d += `Q${at(i)[0].toFixed(1)} ${at(i)[1].toFixed(1)} ${mid(at(i), at(i + 1))}`;
  return `${d}Z`;
}
const CONTOURS = Array.from({ length: 11 }, (_, k) =>
  contour(200, 200, 12 + k * 15 + k * k * 0.5, k),
);

/** Élément signature : les isobathes du lac Assal. Fond discret de la navigation, de la connexion et des chiffres clés. */
export function Isobaths({ className = "" }: { className?: string }): ReactNode {
  return (
    <svg
      className={`isobaths ${className}`}
      viewBox="-60 0 520 400"
      aria-hidden="true"
      focusable="false"
    >
      {CONTOURS.map((d, i) => (
        <path
          key={i}
          d={d}
          fill="none"
          stroke="currentColor"
          strokeWidth={i % 4 === 0 ? 1.6 : 0.8}
        />
      ))}
    </svg>
  );
}

/** Marque : une croix de soins au centre des courbes de niveau. */
export function Mark({ size = 34 }: { size?: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" focusable="false">
      <path
        d="M20 2.5c9.5 0 17.5 6.5 17.5 16.5S30 37 19.5 37.5 2.5 30.5 2.5 20 10.5 2.5 20 2.5z"
        fill="none"
        stroke="var(--abyss-accent)"
        strokeWidth="1.5"
        opacity="0.55"
      />
      <path
        d="M20.3 7.5c6.7 0 12 4.7 12 11.7s-5.3 13-12.6 13.3S7.5 27 7.5 20 13.6 7.5 20.3 7.5z"
        fill="none"
        stroke="var(--abyss-accent)"
        strokeWidth="1.8"
      />
      <path d="M17.7 13h4.6v4.7H27v4.6h-4.7V27h-4.6v-4.7H13v-4.6h4.7z" fill="#fff" />
    </svg>
  );
}
