import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { t } from "../i18n.ts";
import { Icon, type IconName } from "../icons.tsx";
import { Modal } from "../ui.tsx";

export interface Command {
  id: string;
  label: string;
  icon: IconName;
  group: "screens" | "actions";
  hint?: string;
  run: () => void;
}

export const isMac = /Mac|iP(hone|ad|od)/.test(navigator.platform);
export const MOD = isMac ? "⌘" : "Ctrl";
export const ALT = isMac ? "⌥" : "Alt";

/** Sans accents ni casse : « reception » trouve « Réception ». */
const fold = (s: string): string =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f\u064b-\u0652]/g, "")
    .toLowerCase();

/** Palette de commandes : écrans autorisés et actions du portail, entièrement au clavier. */
export function Palette({
  commands,
  onClose,
}: {
  commands: Command[];
  onClose: () => void;
}): ReactNode {
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const shown = useMemo(
    () => commands.filter((c) => fold(c.label).includes(fold(q.trim()))),
    [commands, q],
  );
  const active = Math.min(index, shown.length - 1);
  useEffect(() => {
    list.current?.querySelector("[aria-selected='true']")?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const run = (c: Command | undefined): void => {
    if (!c) return;
    onClose();
    c.run();
  };
  return (
    <Modal title={t("palette.title")} className="palette" onClose={onClose} data-palette>
      <div className="palette-input">
        <Icon name="search" />
        <input
          data-autofocus
          role="combobox"
          aria-expanded="true"
          aria-controls={`${id}l`}
          aria-activedescendant={shown[active] ? `${id}-${shown[active].id}` : undefined}
          aria-label={t("palette.search")}
          placeholder={t("palette.search")}
          autoComplete="off"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => {
            const n = shown.length;
            if (e.key === "ArrowDown") setIndex((active + 1) % Math.max(n, 1));
            else if (e.key === "ArrowUp") setIndex((active - 1 + n) % Math.max(n, 1));
            else if (e.key === "Enter") run(shown[active]);
            else return;
            e.preventDefault();
          }}
        />
        <kbd>{t("key.esc")}</kbd>
      </div>
      <div role="listbox" id={`${id}l`} aria-label={t("palette.title")} ref={list}>
        {shown.length === 0 && (
          <p
            className="muted palette-none"
            role="option"
            aria-selected="false"
            aria-disabled="true"
          >
            {t("palette.none")}
          </p>
        )}
        {(["screens", "actions"] as const).map((g) => {
          const items = shown.filter((c) => c.group === g);
          if (items.length === 0) return null;
          return (
            <div key={g} role="group" aria-label={t(`palette.${g}`)}>
              <div className="palette-group" aria-hidden="true">
                {t(`palette.${g}`)}
              </div>
              {items.map((c) => (
                <div
                  key={c.id}
                  id={`${id}-${c.id}`}
                  role="option"
                  aria-selected={shown[active] === c}
                  className="palette-item"
                  data-command={c.id}
                  onPointerMove={() => setIndex(shown.indexOf(c))}
                  onClick={() => run(c)}
                >
                  <Icon name={c.icon} />
                  <span>{c.label}</span>
                  {c.hint && <kbd>{c.hint}</kbd>}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

/** Aide des raccourcis clavier. */
export function Shortcuts({ onClose }: { onClose: () => void }): ReactNode {
  const rows: [string[], string][] = [
    [[MOD, "K"], t("keys.palette")],
    [[ALT, "1–9"], t("keys.screen")],
    [[MOD, "/"], t("keys.help")],
    [["Tab"], t("keys.tab")],
    [[t("key.esc")], t("keys.escape")],
    [["←", "→"], t("keys.chart")],
  ];
  return (
    <Modal title={t("keys.title")} className="shortcuts" onClose={onClose} data-shortcuts>
      <table className="table">
        <tbody>
          {rows.map(([keys, what]) => (
            <tr key={what}>
              <td>
                {keys.map((k) => (
                  <kbd key={k}>{k}</kbd>
                ))}
              </td>
              <td>{what}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted">{t("keys.scanner")}</p>
      <div className="actions end">
        <button className="primary" data-autofocus onClick={onClose}>
          {t("common.close")}
        </button>
      </div>
    </Modal>
  );
}
