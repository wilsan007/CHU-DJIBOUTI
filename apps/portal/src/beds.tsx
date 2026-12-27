import { useState, type ReactNode } from "react";
import { t } from "./i18n.ts";
import { Icon } from "./icons.tsx";

/**
 * Lits rangés par service, puis étage, puis chambre : on lit le nombre de lits occupés à chaque niveau, et on déplie
 * ce qu'on veut voir. Les nombres viennent des lits eux-mêmes, donc un total est toujours la somme de ce qu'il contient.
 */
export interface Place {
  ward: string;
  /** 0 = rez-de-chaussée, négatif = sous-sol ; nul = non précisé. */
  floor: number | null;
  room: string | null;
  total: number;
  occupied: number;
}

const byText = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true });
/** « Non précisé » toujours en dernier. */
const last = <T,>(a: T | null, b: T | null, compare: (a: T, b: T) => number): number =>
  a === null ? (b === null ? 0 : 1) : b === null ? -1 : compare(a, b);

const groups = <T, K>(rows: readonly T[], by: (row: T) => K): [K, T[]][] => {
  const found = new Map<K, T[]>();
  for (const r of rows) found.set(by(r), [...(found.get(by(r)) ?? []), r]);
  return [...found];
};
const count = (rows: readonly Place[]): { total: number; occupied: number } => ({
  total: rows.reduce((n, r) => n + r.total, 0),
  occupied: rows.reduce((n, r) => n + r.occupied, 0),
});

/** Étages proposés à la saisie, du troisième sous-sol au vingtième étage. */
export const FLOORS = Array.from({ length: 24 }, (_, i) => String(i - 3));
export const floorName = (floor: number | null): string =>
  floor === null
    ? t("beds.floor.none")
    : floor === 0
      ? t("beds.floor.ground")
      : floor < 0
        ? t("beds.floor.basement", { n: -floor })
        : t("beds.floor", { n: floor });
export const roomName = (room: string | null): string =>
  room === null ? t("beds.room.none") : t("beds.room", { room });
/** « Étage 2 · Chambre 204 · Lit 1 » : seulement ce qui est connu. */
export const placeName = (bed: {
  floor?: number | null;
  room?: string | null;
  label: string;
}): string =>
  [
    bed.floor === null || bed.floor === undefined ? null : floorName(bed.floor),
    bed.room ? roomName(bed.room) : null,
    bed.label,
  ]
    .filter(Boolean)
    .join(" · ");

/** Un carré par lit, plein = occupé ; au-delà d'une rangée lisible, une barre. Les chiffres sont écrits à côté. */
export function Units({ taken, total }: { taken: number; total: number }): ReactNode {
  if (total === 0) return null;
  if (total > 30)
    return (
      <span className="bed-bar" aria-hidden="true">
        <i style={{ inlineSize: `${Math.min(100, (taken / total) * 100)}%` }} />
      </span>
    );
  return (
    <span className="bed-units" aria-hidden="true">
      {Array.from({ length: Math.max(total, taken) }, (_, i) => (
        <i key={i} className={i < taken ? "taken" : undefined} />
      ))}
    </span>
  );
}

function Figures({ taken, total }: { taken: number; total: number }): ReactNode {
  const free = Math.max(0, total - taken);
  return (
    <span className="bed-figures">
      <span>
        <strong className="reading">
          <bdi dir="ltr">{`${taken} / ${total}`}</bdi>
        </strong>{" "}
        {t("beds.occupied")}
      </span>
      <span className="bed-free">{free === 0 ? t("beds.full") : t("beds.free", { n: free })}</span>
    </span>
  );
}

/** Une ligne qui s'ouvre et se ferme. Le contenu n'est écrit dans la page qu'une fois ouvert. */
export function Fold({
  id,
  name,
  taken,
  total,
  open,
  onToggle,
  level,
  figures,
  children,
}: {
  id: string;
  name: string;
  taken: number;
  total: number;
  open: boolean;
  onToggle: () => void;
  level: "ward" | "floor";
  /** Nombres à la place des lits occupés (biens et pannes d'un service). */
  figures?: ReactNode;
  children: ReactNode;
}): ReactNode {
  const Heading = level === "ward" ? "h3" : "h4";
  return (
    <div
      className={`fold ${level}`}
      data-fold={id}
      data-taken={taken}
      data-total={total}
      data-open={open}
    >
      <Heading>
        <button type="button" aria-expanded={open} onClick={onToggle}>
          <span className="fold-mark" aria-hidden="true" />
          <span className="fold-name">{name}</span>
          {figures ?? (
            <>
              {level === "ward" && <Units taken={taken} total={total} />}
              <Figures taken={taken} total={total} />
            </>
          )}
        </button>
      </Heading>
      {open && <div className="fold-body">{children}</div>}
    </div>
  );
}

/** Lignes ouvertes, gardées tant que l'onglet du navigateur vit : on retrouve son service en revenant sur l'écran. */
const opened = new Map<string, ReadonlySet<string>>();

export function BedTree<P extends Place>({
  name,
  places,
  room,
  extra,
}: {
  /** Nom de l'écran : chacun garde ses lignes ouvertes. */
  name: string;
  places: readonly P[];
  /** Contenu d'une chambre (lits et patients) ; absent, la chambre ne montre que ses nombres. */
  room?: (rows: P[]) => ReactNode;
  /** Ligne placée en tête, comptée à part (box des urgences). */
  extra?: { id: string; name: string; taken: number; total: number; body: ReactNode };
}): ReactNode {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => opened.get(name) ?? new Set());
  const change = (next: ReadonlySet<string>): void => {
    opened.set(name, next);
    setOpen(next);
  };
  const toggle = (id: string): void => {
    const next = new Set(open);
    if (!next.delete(id)) next.add(id);
    change(next);
  };
  const wards = groups(places, (p) => p.ward).sort(([a], [b]) => byText(a, b));
  const ids = [...(extra ? [extra.id] : []), ...wards.map(([ward]) => ward)];
  const allOpen = ids.every((id) => open.has(id));
  const all = count(places);
  return (
    <div className="bed-tree" data-bed-tree={name}>
      <div className="bed-tree-tools">
        <p data-beds-total>
          {t("beds.total")} <Figures taken={all.occupied} total={all.total} />
        </p>
        <button
          type="button"
          className="ghost"
          data-unfold-all
          onClick={() => change(new Set(allOpen ? [] : ids))}
        >
          {t(allOpen ? "beds.foldAll" : "beds.unfoldAll")}
        </button>
      </div>
      {extra && (
        <Fold
          id={extra.id}
          name={extra.name}
          taken={extra.taken}
          total={extra.total}
          level="ward"
          open={open.has(extra.id)}
          onToggle={() => toggle(extra.id)}
        >
          {extra.body}
        </Fold>
      )}
      {wards.map(([ward, rows]) => {
        const n = count(rows);
        const floors = groups(rows, (p) => p.floor).sort(([a], [b]) => last(a, b, (x, y) => x - y));
        return (
          <Fold
            key={ward}
            id={ward}
            name={ward}
            taken={n.occupied}
            total={n.total}
            level="ward"
            open={open.has(ward)}
            onToggle={() => toggle(ward)}
          >
            {floors.map(([floor, onFloor]) => {
              const rooms = groups(onFloor, (p) => p.room).sort(([a], [b]) => last(a, b, byText));
              const id = `${ward}/${floor ?? "?"}`;
              // Un étage se déplie avec son service ; on le replie s'il gêne. La marque note donc un étage replié.
              const shut = `${id}/shut`;
              const f = count(onFloor);
              return (
                <Fold
                  key={id}
                  id={id}
                  name={floorName(floor)}
                  taken={f.occupied}
                  total={f.total}
                  level="floor"
                  open={!open.has(shut)}
                  onToggle={() => toggle(shut)}
                >
                  <ul className="rooms">
                    {rooms.map(([r, inRoom]) => {
                      const c = count(inRoom);
                      return (
                        <li key={r ?? "?"} className="room" data-room={r ?? ""}>
                          <h5>
                            <span>{roomName(r)}</span>
                            <bdi dir="ltr" className="reading">{`${c.occupied} / ${c.total}`}</bdi>
                          </h5>
                          {room ? room(inRoom) : <Units taken={c.occupied} total={c.total} />}
                        </li>
                      );
                    })}
                  </ul>
                </Fold>
              );
            })}
          </Fold>
        );
      })}
    </div>
  );
}

/** Un box ou un lit nommé, libre ou occupé : le mot et le motif le disent, pas seulement la couleur. */
export function Spot({
  name,
  taken,
  children,
}: {
  name: string;
  taken: boolean;
  children?: ReactNode;
}): ReactNode {
  return (
    <>
      <span className="spot-name">
        <Icon name="hosp" size={16} />
        {name}
      </span>
      {children ?? <span className="muted">{t(taken ? "beds.taken" : "hosp.free")}</span>}
    </>
  );
}
