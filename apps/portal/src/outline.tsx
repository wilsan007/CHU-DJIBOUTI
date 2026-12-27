import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "./i18n.ts";
import { useGlider } from "./ui.tsx";

/** Titres d'un dossier : sections directes, volets repliés, et parties de la consultation en cours. */
const HEADINGS = [
  ":scope > .block > h3",
  ":scope > .card > h3",
  ":scope > details.card > summary",
  ":scope > [data-consultation] h4",
].join(", ");

interface Entry {
  label: string;
  heading: HTMLElement;
}

/** « Demander des prestations (payées à la caisse…) » : la parenthèse reste dans le titre de la section. */
const short = (el: HTMLElement): string => (el.textContent ?? "").split("(")[0]?.trim() ?? "";

/**
 * Sommaire d'un long dossier, posé dans la bande du patient : il suit la lecture et amène à chaque partie en un geste. Il lit
 * les titres présents à l'écran, donc une partie qui arrive (résultat validé, consultation commencée) y entre toute seule.
 */
export function Outline(): ReactNode {
  const bar = useRef<HTMLElement>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [active, setActive] = useState(0);
  useGlider(bar, active, entries);

  useEffect(() => {
    const band = bar.current?.closest<HTMLElement>(".patient-band");
    const scope = band?.parentElement;
    if (!band || !scope) return undefined;
    const read = (): void => {
      const next = [...scope.querySelectorAll<HTMLElement>(HEADINGS)]
        .filter((h) => !band.contains(h))
        .map((heading) => ({ heading, label: short(heading) }))
        .filter((e) => e.label !== "");
      setEntries((old) =>
        old.length === next.length &&
        old.every((e, i) => e.heading === next[i]?.heading && e.label === next[i]?.label)
          ? old
          : next,
      );
    };
    read();
    const changes = new MutationObserver(read);
    changes.observe(scope, { childList: true, subtree: true });
    // Une section amenée à l'écran s'arrête sous la bande, dont la hauteur dépend des allergies.
    const size = new ResizeObserver(() =>
      scope.style.setProperty("--band", `${band.offsetHeight}px`),
    );
    size.observe(band);
    return () => {
      changes.disconnect();
      size.disconnect();
    };
  }, []);

  useEffect(() => {
    const band = bar.current?.closest<HTMLElement>(".patient-band");
    if (!band) return undefined;
    let frame = 0;
    const follow = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const line = band.getBoundingClientRect().bottom + 40;
        const passed = entries.filter((e) => e.heading.getBoundingClientRect().top <= line).length;
        // La fenêtre défile dans son cadre ; sur téléphone, c'est la page.
        const body = band.closest<HTMLElement>(".window-body");
        const page =
          body && body.scrollHeight > body.clientHeight ? body : document.documentElement;
        // En bas de page, la dernière partie n'atteint pas toujours la bande.
        const end =
          page.scrollTop > 0 && page.clientHeight + page.scrollTop >= page.scrollHeight - 2;
        setActive(end ? entries.length - 1 : Math.max(0, passed - 1));
      });
    };
    follow();
    window.addEventListener("scroll", follow, { passive: true, capture: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", follow, { capture: true });
    };
  }, [entries]);

  const go = ({ heading }: Entry): void => {
    const details = heading.closest("details");
    if (details) details.open = true;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (heading.tagName !== "SUMMARY") heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
  };

  // Toujours rendu : la bande sert de repère, même avant l'arrivée des sections.
  return (
    <nav
      ref={bar}
      className="outline glide"
      aria-label={t("common.outline")}
      hidden={entries.length < 2}
    >
      {entries.map((e, i) => (
        <button
          key={`${i}-${e.label}`}
          className={i === active ? "active" : undefined}
          aria-current={i === active ? "location" : undefined}
          onClick={() => go(e)}
        >
          {e.label}
        </button>
      ))}
    </nav>
  );
}
