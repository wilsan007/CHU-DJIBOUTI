import {
  createContext,
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { t } from "../i18n.ts";
import { Icon, type IconName } from "../icons.tsx";

/**
 * Espace de travail à fenêtres, repris de SchoolPro : chaque écran s'ouvre dans une fenêtre, le dock garde les fenêtres
 * ouvertes, et la disposition en montre une, deux ou quatre à la fois.
 */

/** Teinte d'un écran (cercle chromatique). Jamais rouge, ambre ou vert : ces couleurs sont celles des états médicaux. */
const HUES: Partial<Record<IconName, number>> = {
  reception: 198,
  cashier: 232,
  doctor: 210,
  lab: 258,
  pharmacy: 186,
  stock: 222,
  imaging: 243,
  hosp: 199,
  emergency: 318,
  appointments: 262,
  maternity: 292,
  child: 275,
  tickets: 243,
  material: 186,
  assets: 210,
  staff: 222,
  mySpace: 232,
  kitchen: 186,
  direction: 258,
  schedules: 210,
  catalog: 198,
  admin: 232,
  security: 262,
  audit: 243,
  blood: 285,
  downtime: 222,
};
export const tint = (id: IconName): CSSProperties => ({ "--h": HUES[id] ?? 198 }) as CSSProperties;

export const LAYOUTS = ["one", "columns", "rows", "four"] as const;
export type Layout = (typeof LAYOUTS)[number];
const SLOTS: Record<Layout, number> = { one: 1, columns: 2, rows: 2, four: 4 };

/** `open` : ordre d'ouverture (stable dans le dock) ; `recent` : la dernière utilisée d'abord. */
interface Windows {
  open: string[];
  recent: string[];
}
const read = (key: string): string | null => {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string): void => {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    // Sans stockage, l'espace de travail repart d'une seule fenêtre.
  }
};
const strings = (x: unknown): string[] =>
  Array.isArray(x) ? x.filter((v): v is string => typeof v === "string") : [];

function restore(): Windows {
  try {
    const saved = JSON.parse(read("windows") ?? "{}") as Partial<Windows>;
    const open = strings(saved.open);
    return { open, recent: strings(saved.recent).filter((id) => open.includes(id)) };
  } catch {
    return { open: [], recent: [] };
  }
}

/** Côte à côte seulement si chaque fenêtre garde une largeur de travail. */
const WIDE = "(min-width: 1100px) and (min-height: 600px)";
const useWide = (): boolean =>
  useSyncExternalStore(
    (cb) => {
      const query = window.matchMedia(WIDE);
      query.addEventListener("change", cb);
      return () => query.removeEventListener("change", cb);
    },
    () => window.matchMedia(WIDE).matches,
  );

/** Dossier choisi dans chaque fenêtre : en mémoire de l'onglet seulement (données de santé : jamais dans un stockage). */
const choices = new Map<string, unknown>();

/** Comme `useState`, mais une fenêtre qui revient à l'écran retrouve son dossier. La fermer l'oublie. */
export function useChoice<T>(screen: IconName): [T | null, (v: T | null) => void] {
  const [value, setValue] = useState<T | null>(
    () => (choices.get(screen) as T | undefined) ?? null,
  );
  const set = useCallback(
    (v: T | null) => {
      choices.set(screen, v);
      setValue(v);
    },
    [screen],
  );
  return [value, set];
}

/** Fenêtres de cette session de navigateur. Seuls les noms d'écran sont gardés : jamais un patient ni une saisie. */
export function useWindows(allowed: string[]): {
  open: string[];
  visible: string[];
  current: string | undefined;
  layout: Layout;
  wide: boolean;
  show: (id: string) => void;
  close: (id: string) => void;
  arrange: (layout: Layout) => void;
} {
  const [state, setState] = useState(restore);
  const [chosen, setChosen] = useState<Layout>(
    () => LAYOUTS.find((l) => l === read("layout")) ?? "one",
  );
  const wide = useWide();
  useEffect(() => {
    if (state.open.length > 0) write("windows", JSON.stringify(state));
  }, [state]);

  const kept = state.recent.filter((id) => allowed.includes(id));
  const recent = kept.length > 0 ? kept : allowed.slice(0, 1);
  const open = kept.length > 0 ? state.open.filter((id) => allowed.includes(id)) : recent;
  const layout = wide ? chosen : "one";
  const shown = recent.slice(0, SLOTS[layout]);
  return {
    open,
    // Rangées dans l'ordre d'ouverture : travailler dans une fenêtre ne la déplace pas.
    visible: open.filter((id) => shown.includes(id)),
    current: recent[0],
    layout,
    wide,
    show: (id) =>
      setState(({ open: was, recent: used }) => {
        // La première fenêtre, ouverte d'office, compte comme les autres.
        const base = was.length > 0 ? was : allowed.slice(0, 1);
        const order = used.length > 0 ? used : base;
        return {
          open: base.includes(id) ? base : [...base, id],
          recent: [id, ...order.filter((x) => x !== id)],
        };
      }),
    close: (id) => {
      choices.delete(id);
      setState((s) => ({
        open: s.open.filter((x) => x !== id),
        recent: s.recent.filter((x) => x !== id),
      }));
    },
    arrange: (next) => {
      setChosen(next);
      write("layout", next);
    },
  };
}

/** Barre de titre de la fenêtre : `PageHead` y pose le titre et les actions de l'écran. */
export const TitleBar = createContext<HTMLElement | null | undefined>(undefined);

export function WindowFrame({
  id,
  active,
  onFocus,
  onClose,
  children,
}: {
  id: IconName;
  active: boolean;
  onFocus: () => void;
  /** Absent : c'est la seule fenêtre. */
  onClose?: (() => void) | undefined;
  children: ReactNode;
}): ReactNode {
  const [bar, setBar] = useState<HTMLElement | null>(null);
  const name = t(`nav.${id}`);
  return (
    <div
      className={active ? "window tinted active" : "window tinted"}
      style={tint(id)}
      role="group"
      aria-label={name}
      data-window={id}
      onPointerDownCapture={active ? undefined : onFocus}
      onFocusCapture={active ? undefined : onFocus}
    >
      <div className="window-bar">
        <span className="tile-icon">
          <Icon name={id} size={20} />
        </span>
        <div className="window-title" data-title={name} ref={setBar} />
        {onClose && (
          <button
            className="icon-btn window-close"
            aria-label={t("window.close", { name })}
            title={t("window.close", { name })}
            onClick={onClose}
          >
            <Icon name="close" size={18} />
          </button>
        )}
      </div>
      <div className="window-body">
        <TitleBar value={bar}>{children}</TitleBar>
      </div>
    </div>
  );
}

/** Choix de la disposition : chaque bouton en est la miniature. */
export function LayoutSwitch({
  layout,
  onPick,
}: {
  layout: Layout;
  onPick: (layout: Layout) => void;
}): ReactNode {
  return (
    <div className="layouts" role="group" aria-label={t("window.layout")}>
      {LAYOUTS.map((l) => (
        <button
          key={l}
          className="icon-btn"
          aria-pressed={l === layout}
          aria-label={t(`window.layout.${l}`)}
          title={t(`window.layout.${l}`)}
          onClick={() => onPick(l)}
          data-layout={l}
        >
          <span className={`mini ${l}`} aria-hidden="true">
            {Array.from({ length: SLOTS[l] }, (_, i) => (
              <i key={i} />
            ))}
          </span>
        </button>
      ))}
    </div>
  );
}
