import {
  Component,
  useContext,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type InputHTMLAttributes,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { ApiError, getPending, noAnswer, subscribePending } from "./api.ts";
import { LIMITS, type Listed } from "./limits.ts";
import { t } from "./i18n.ts";
import { Icon, type IconName } from "./icons.tsx";
import { backoff, onReturn } from "./net.ts";
import { TitleBar } from "./shell/windows.tsx";

/* ------------------------------------------------------------------ messages */

/** Fait défiler jusqu'au message quand il apparaît (l'agent est peut-être en bas d'une longue page). */
function useRevealOnMount<T extends HTMLElement>(): RefObject<T | null> {
  const ref = useRef<T | null>(null);
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, []);
  return ref;
}

/** Erreur : reste affichée, près de l'action qui a échoué, jusqu'à ce que l'action réussisse. */
export function ErrorBox({ error }: { error: unknown }): ReactNode {
  if (!error) return null;
  const message = error instanceof ApiError ? error.message : t("error.generic");
  return <ErrorLine message={message} />;
}

export function ErrorLine({ message }: { message: string }): ReactNode {
  const ref = useRevealOnMount<HTMLParagraphElement>();
  return (
    <p ref={ref} role="alert" className="error">
      <Icon name="alert" />
      {message}
    </p>
  );
}

/** Zone des messages de réussite, hors du flux de la page (créée une fois). */
let toastRegion: HTMLElement | null = null;
function region(): HTMLElement {
  if (!toastRegion) {
    toastRegion = document.createElement("div");
    toastRegion.className = "toasts";
    document.body.append(toastRegion);
  }
  return toastRegion;
}

/**
 * Message de réussite. Par défaut un message flottant qui s'efface seul ; `keep` pour une information à recopier ou à
 * annoncer (numéro et montant de facture, écart de caisse…) : elle reste alors dans la page.
 */
export function Notice({
  children,
  keep,
  warn,
}: {
  children: ReactNode;
  keep?: boolean;
  /** Le système a répondu, mais ce n'est pas une réussite (ordonnance remplacée, code invalide). */
  warn?: boolean;
}): ReactNode {
  if (!children) return null;
  return keep || warn ? (
    <NoticeLine warn={warn}>{children}</NoticeLine>
  ) : (
    <Toast key={String(children)}>{children}</Toast>
  );
}

function NoticeLine({
  children,
  warn,
}: {
  children: ReactNode;
  warn?: boolean | undefined;
}): ReactNode {
  const ref = useRevealOnMount<HTMLParagraphElement>();
  return (
    <p ref={ref} role="status" className={warn ? "warn" : "notice"}>
      <Icon name={warn ? "alert" : "check"} />
      {children}
    </p>
  );
}

const TOAST_MS = 12_000;
function Toast({ children }: { children: ReactNode }): ReactNode {
  const [open, setOpen] = useState(true);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (held || !open) return;
    const timer = setTimeout(() => setOpen(false), TOAST_MS);
    return () => clearTimeout(timer);
  }, [held, open]);
  if (!open) return null;
  return createPortal(
    <div
      className="toast"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <p role="status">
        <Icon name="check" />
        {children}
      </p>
      <button className="icon-btn" aria-label={t("common.close")} onClick={() => setOpen(false)}>
        <Icon name="close" size={18} />
      </button>
    </div>,
    region(),
  );
}

/** Information ou mise en garde fixe (jamais un message de réussite). */
export function Callout({
  tone = "info",
  children,
}: {
  tone?: "info" | "warn";
  children: ReactNode;
}): ReactNode {
  return (
    <div className={`callout ${tone}`}>
      <Icon name={tone === "warn" ? "alert" : "info"} />
      <div>{children}</div>
    </div>
  );
}

/** Nombre saisi avec une virgule ou un point ; `NaN` si ce n'en est pas un. */
export const decimal = (s: string): number =>
  s.trim() === "" ? Number.NaN : Number(s.trim().replace(",", "."));

/** Montant négatif : isolé de gauche à droite (U+2066…U+2069), sinon le signe moins passe après le nombre en arabe. */
export const fdj = (n: number): string => {
  const text = `${n.toLocaleString("fr-FR")} FDJ`;
  return n < 0 ? `\u2066${text}\u2069` : text;
};

/* ------------------------------------------------------------------ confirmation */

interface Ask {
  message: string;
  yes: string;
  resolve: (ok: boolean) => void;
}
let asking: Ask | null = null;
const askListeners = new Set<() => void>();
const setAsking = (a: Ask | null): void => {
  asking = a;
  askListeners.forEach((l) => l());
};

/**
 * Confirmation avant une action grave ou difficile à défaire. L'action ne se fait QUE si la promesse vaut `true` :
 * Échap, « Annuler », une boîte déjà ouverte ou l'absence de `ConfirmHost` valent un refus.
 */
export const confirmAction = (message: string, yes = t("common.confirm")): Promise<boolean> =>
  new Promise((resolve) => {
    if (asking || askListeners.size === 0) resolve(false);
    else setAsking({ message, yes, resolve });
  });

/** À poser une fois à la racine de l'application. */
export function ConfirmHost(): ReactNode {
  const ask = useSyncExternalStore(
    (cb) => {
      askListeners.add(cb);
      return () => askListeners.delete(cb);
    },
    () => asking,
  );
  if (!ask) return null;
  const answer = (ok: boolean): void => {
    setAsking(null);
    ask.resolve(ok);
  };
  return (
    <Modal
      role="alertdialog"
      className="confirm"
      title={t("confirm.title")}
      describe={ask.message}
      onClose={() => answer(false)}
      data-confirm
    >
      <div className="actions end">
        {/* « Annuler » reçoit le focus : la touche Entrée d'une douchette ne confirme jamais rien. */}
        <button autoFocus data-confirm-no onClick={() => answer(false)}>
          {t("common.cancel")}
        </button>
        <button className="primary danger" data-confirm-yes onClick={() => answer(true)}>
          {ask.yes}
        </button>
      </div>
    </Modal>
  );
}

/** Boîte modale native : le navigateur piège le focus, rend le fond inerte et redonne le focus à la fermeture. */
export function Modal({
  title,
  describe,
  onClose,
  className = "",
  role,
  children,
  ...rest
}: {
  title: string;
  describe?: string;
  /** Absent : la boîte ne se ferme pas par Échap. */
  onClose?: () => void;
  className?: string;
  role?: "alertdialog";
  children: ReactNode;
}): ReactNode {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    const before = document.activeElement;
    if (d && !d.open) d.showModal();
    d?.querySelector<HTMLElement>("[data-confirm-no], [data-autofocus]")?.focus();
    return () => {
      d?.close();
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);
  return createPortal(
    <dialog
      ref={ref}
      role={role}
      className={`modal ${className}`}
      aria-labelledby={id}
      aria-describedby={describe ? `${id}d` : undefined}
      onCancel={(e) => {
        // Boîte ouverte par-dessus celle-ci : React fait remonter son événement, qui ne nous concerne pas.
        if (e.target !== ref.current) return;
        e.preventDefault();
        onClose?.();
      }}
      onClose={(e) => {
        if (e.target !== ref.current) return;
        // Fermée par le navigateur (double Échap) : traitée comme un refus, ou rouverte si la boîte est obligatoire.
        if (!ref.current || ref.current.open) return;
        if (onClose) onClose();
        else ref.current.showModal();
      }}
      onClick={(e) => {
        if (e.target === ref.current && role !== "alertdialog") onClose?.();
      }}
      {...rest}
    >
      <div className="modal-body">
        <h2 id={id}>{title}</h2>
        {describe && <p id={`${id}d`}>{describe}</p>}
        {children}
      </div>
    </dialog>,
    document.body,
  );
}

/* ------------------------------------------------------------------ attente */

/** Fine barre en haut de l'écran pendant qu'une action ou un chargement dure (plus de 300 ms : pas de clignotement). */
export function ProgressBar(): ReactNode {
  const pending = useSyncExternalStore(subscribePending, getPending);
  const [shown, setShown] = useState(false);
  const busy = pending > 0;
  useEffect(() => {
    if (!busy) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(true), 300);
    return () => clearTimeout(timer);
  }, [busy]);
  return shown ? (
    <div className="progress" role="progressbar" aria-label={t("common.loading")} />
  ) : null;
}

/** Forme de ce qui arrive, pendant le premier chargement seulement. */
export function Skeleton({ rows = 4 }: { rows?: number }): ReactNode {
  return (
    <div className="skeleton" aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <span key={i} />
      ))}
    </div>
  );
}

/** État vide : dit ce qui va apparaître ici, et propose l'action utile s'il y en a une. */
export function Empty({
  icon = "check",
  children,
  action,
  big,
}: {
  icon?: IconName;
  children: ReactNode;
  action?: ReactNode;
  /** Panneau de détail en attente d'un choix : occupe la place et porte les courbes de niveau. */
  big?: boolean;
}): ReactNode {
  return (
    <div className={big ? "empty big" : "empty"}>
      <span className="empty-icon">
        <Icon name={icon} size={big ? 28 : 22} />
      </span>
      <p>{children}</p>
      {action}
    </div>
  );
}

/* ------------------------------------------------------------------ mise en page */

/** Titre et actions d'un écran, posés dans la barre de titre de sa fenêtre (dans la page quand il n'y en a pas). */
export function PageHead({
  title,
  sub,
  children,
}: {
  title: string;
  sub?: ReactNode;
  children?: ReactNode;
}): ReactNode {
  const bar = useContext(TitleBar);
  if (bar === null) return null;
  const head = (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <p className="muted">{sub}</p>}
      </div>
      {children && <div className="page-tools">{children}</div>}
    </header>
  );
  return bar ? createPortal(head, bar) : head;
}

/**
 * Halo de sélection (`::before` de la barre) qui glisse jusqu'à l'élément `.active`, et garde celui-ci visible dans une barre
 * qui défile. Purement visuel : l'état est porté par `aria-current`.
 */
export function useGlider(bar: RefObject<HTMLElement | null>, ...when: unknown[]): void {
  useEffect(() => {
    const el = bar.current;
    const tab = el?.querySelector<HTMLElement>(".active");
    if (!el || !tab) return undefined;
    const place = (): void => {
      el.style.setProperty("--gx", `${tab.offsetLeft}px`);
      el.style.setProperty("--gy", `${tab.offsetTop}px`);
      el.style.setProperty("--gw", `${tab.offsetWidth}px`);
      el.style.setProperty("--gh", `${tab.offsetHeight}px`);
      const a = el.getBoundingClientRect();
      const b = tab.getBoundingClientRect();
      el.scrollBy({ left: b.left + b.width / 2 - (a.left + a.width / 2) });
    };
    place();
    // Première pose sans mouvement ; les suivantes glissent.
    const frame = requestAnimationFrame(() => (el.dataset.glide = "on"));
    // Rotation, texte agrandi ou autre langue : la barre ou ses éléments changent de taille.
    const watch = new ResizeObserver(place);
    watch.observe(el);
    for (const child of el.children) watch.observe(child);
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
    };
  }, when);
}

/** Onglets d'un écran. `count` : ce qui attend une action, visible sans ouvrir l'onglet. */
export function Tabs<T extends string>({
  name,
  tabs,
  current,
  onPick,
  label,
  all,
}: {
  name: string;
  /** Tous les onglets visibles, sur plusieurs lignes s'il le faut, plutôt qu'une barre qui défile. */
  all?: boolean;
  tabs: readonly T[];
  current: T;
  onPick: (tab: T) => void;
  label: (tab: T) => string;
}): ReactNode {
  const bar = useRef<HTMLElement>(null);
  useGlider(bar, current, tabs.length);
  return (
    <nav ref={bar} aria-label={name} className={`subtabs glide${all ? " all" : ""}`}>
      {tabs.map((x) => (
        <button
          key={x}
          className={current === x ? "tab active" : "tab"}
          aria-current={current === x ? "true" : undefined}
          onClick={() => onPick(x)}
          data-tab={x}
        >
          {label(x)}
        </button>
      ))}
    </nav>
  );
}

/**
 * Liste et détail côte à côte. Sur petit écran, un seul des deux à la fois : la liste, puis le dossier choisi (`picked`),
 * avec un retour visible. Rien n'est démonté : une saisie en cours survit à l'aller-retour.
 */
export function Split({
  picked,
  list,
  children,
}: {
  picked: string | null;
  list: ReactNode;
  children: ReactNode;
}): ReactNode {
  const root = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<"list" | "detail">("detail");
  const show = (next: "list" | "detail"): void => {
    setView(next);
    // Une seule des deux à la fois : la fenêtre est étroite (téléphone, ou fenêtres côte à côte).
    const back = root.current?.querySelector(".back-to-list, .open-detail");
    if (back && getComputedStyle(back).getPropertyValue("--single"))
      setTimeout(() => {
        root.current?.scrollIntoView({ block: "start" });
        root.current
          ?.querySelector<HTMLElement>(next === "list" ? ".open-detail" : ".back-to-list")
          ?.focus({ preventScroll: true });
      }, 0);
  };
  useEffect(() => {
    if (picked) show("detail");
  }, [picked]);
  return (
    <div className="split" ref={root} data-view={picked ? view : "both"}>
      <div className="pane list-pane">
        {picked && (
          <button className="open-detail" onClick={() => show("detail")}>
            {t("common.openDetail")}
            <Icon name="back" size={18} />
          </button>
        )}
        {list}
      </div>
      <div className="pane detail-pane">
        {picked && (
          <button className="ghost back-to-list" onClick={() => show("list")}>
            <Icon name="back" size={18} />
            {t("common.backToList")}
          </button>
        )}
        {children}
      </div>
    </div>
  );
}

/** Colonne d'un parcours de travail (à faire, en cours…) avec le nombre de dossiers en attente. */
export function Lane({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}): ReactNode {
  return (
    <div className="lane">
      <h2>
        {title} <span className={count > 0 ? "badge go" : "badge"}>{count}</span>
      </h2>
      {children}
    </div>
  );
}

/** Patient déclaré décédé : dit partout où son nom est montré ou choisi. Rien si le patient est vivant. */
export function Deceased({ at }: { at: string | null | undefined }): ReactNode {
  if (!at) return null;
  const day = new Date(Date.parse(at) + 3 * 3_600_000).toISOString().slice(0, 10);
  return (
    <span className="flag critical" data-deceased>
      {t("patient.deceased", { date: day.split("-").reverse().join("/") })}
    </span>
  );
}

/** Bande du patient en cours : reste visible pendant qu'on agit, avec ses allergies. */
export function PatientBand({
  name,
  id,
  meta,
  deceasedAt,
  children,
}: {
  name: ReactNode;
  id?: ReactNode;
  meta?: ReactNode;
  deceasedAt?: string | null | undefined;
  children?: ReactNode;
}): ReactNode {
  return (
    <div className="patient-band">
      <h2>
        {name} {id && <span className="code">{id}</span>}
      </h2>
      <Deceased at={deceasedAt} />
      {meta && <div className="band-meta">{meta}</div>}
      {children}
    </div>
  );
}

/**
 * Allergies du patient en cours. Trois cas toujours distincts : des allergies (corail, avec le mot), aucune enregistrée,
 * ou liste pas encore lue (jamais présentée comme « aucune »).
 */
export function Allergies({
  list,
  title = t("doctor.allergies"),
}: {
  list: { label: string }[] | null | undefined;
  title?: string;
}): ReactNode {
  if (!list)
    return (
      <p className="allergies none" data-unread>
        {t("allergies.unread")}
      </p>
    );
  if (list.length === 0) return <p className="allergies none">{t("allergies.none")}</p>;
  return (
    <p className="allergies" data-allergies>
      <Icon name="alert" />
      <span>
        {title} : {list.map((a) => a.label).join(", ")}
      </span>
    </p>
  );
}

/** Champ de recherche : la loupe est décorative, le nom vient de `aria-label`. */
export function SearchBox(props: InputHTMLAttributes<HTMLInputElement>): ReactNode {
  return (
    <span className="search">
      <Icon name="search" size={18} />
      <input placeholder={props["aria-label"]} autoComplete="off" {...props} />
    </span>
  );
}

/** Champ de formulaire avec son erreur juste dessous (reliée au champ pour les lecteurs d'écran). */
export function TextField({
  label,
  error,
  onValue,
  ...input
}: {
  label: string;
  error?: string | undefined;
  onValue: (v: string) => void;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "onChange">): ReactNode {
  const id = useId();
  return (
    <div className="field">
      <label>
        {label}
        <input
          {...input}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? id : undefined}
          onChange={(e) => onValue(e.target.value)}
        />
      </label>
      {error && (
        <small id={id} className="field-error">
          {error}
        </small>
      )}
    </div>
  );
}

/** Tableau qui défile horizontalement sur petit écran : la zone reçoit le focus clavier et porte un nom (lecteurs d'écran). */
export function ScrollTable({
  children,
  name,
}: {
  children: ReactNode;
  /** Titre du tableau, quand l'écran en montre plusieurs. */
  name?: string;
}): ReactNode {
  return (
    <div
      className="scroll"
      tabIndex={0}
      role="region"
      aria-label={name ? `${name} · ${t("common.table")}` : t("common.table")}
    >
      {children}
    </div>
  );
}

/**
 * Bouton qui dit POURQUOI il est inactif : tant que `why` est renseigné, le bouton est désactivé et la raison s'affiche juste
 * dessous (et dans l'info-bulle), reliée au bouton pour les lecteurs d'écran. Plus de bouton grisé et muet.
 */
export function Btn({
  why,
  children,
  ...rest
}: { why?: string | null } & Omit<
  React.ButtonHTMLAttributes<HTMLButtonElement>,
  "disabled"
>): ReactNode {
  const id = useId();
  return (
    <>
      <button
        {...rest}
        disabled={Boolean(why)}
        title={why ?? rest.title}
        aria-describedby={why ? id : undefined}
      >
        {children}
      </button>
      {why ? (
        <small id={id} className="why">
          {why}
        </small>
      ) : null}
    </>
  );
}

/* ------------------------------------------------------------------ données */

/**
 * Données tenues à jour toutes les `every` ms. Un seul appel à la fois (réseau lent : pas d'empilement) ; après un échec,
 * les essais s'espacent (5, 10, 20, puis 30 s) et reprennent dès que le serveur répond ; une réponse devenue inutile (filtre changé) est ignorée.
 * Onglet caché : la relecture attend, et repart dès que la page est de nouveau visible.
 */
export function useLive<T>(
  load: () => Promise<T>,
  every = 0,
): { data: T | null; error: unknown; reload: () => Promise<void>; at: Date | null } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [at, setAt] = useState<Date | null>(null);
  const turn = useRef(0);
  /** Dernier essai : `null` s'il a réussi, sinon l'erreur. */
  const failed = useRef<unknown>(null);
  const reload = useCallback(async () => {
    const mine = (turn.current += 1);
    try {
      const v = await load();
      if (mine !== turn.current) return;
      failed.current = null;
      setData(v);
      setError(null);
      setAt(new Date());
    } catch (e) {
      if (mine !== turn.current) return;
      failed.current = e;
      setError(e);
    }
  }, [load]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let round = 0;
    let failures = 0;
    let paused = false;
    const run = async (): Promise<void> => {
      clearTimeout(timer);
      paused = false;
      const mine = (round += 1);
      await reload();
      if (mine !== round) return;
      failures = failed.current === null ? 0 : failures + 1;
      if (every)
        timer = setTimeout(
          () => {
            if (document.hidden) paused = true;
            else void run();
          },
          failures ? Math.max(every, backoff(failures)) : every,
        );
    };
    const shown = (): void => {
      if (paused && !document.hidden) void run();
    };
    document.addEventListener("visibilitychange", shown);
    void run();
    // Le serveur répond de nouveau : pas besoin d'attendre le prochain essai.
    const forget = onReturn((wasDown) => {
      if (failed.current !== null && (wasDown || noAnswer(failed.current))) void run();
    });
    return () => {
      round = -1;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", shown);
      forget();
    };
  }, [reload, every]);
  return { data, error, reload, at };
}

/**
 * Comme `useLive`, mais `data` redevient vide dès que la question change : les créneaux d'un autre jour ou la file d'un
 * autre service ne restent jamais affichés sous le nouveau titre, même sur un réseau lent.
 */
export function useLiveFor<T>(
  load: () => Promise<T>,
  every = 0,
): { data: T | null; error: unknown; reload: () => Promise<void> } {
  const live = useLive(
    useCallback(async () => ({ load, value: await load() }), [load]),
    every,
  );
  return {
    data: live.data?.load === load ? live.data.value : null,
    error: live.error,
    reload: live.reload,
  };
}

/** Prévient quand une liste a atteint sa longueur maximale : la suite existe peut-être. */
export function Capped({ list, count }: { list: Listed; count: number | undefined }): ReactNode {
  const max = LIMITS[list];
  if ((count ?? 0) < max) return null;
  return <Callout tone="warn">{t("common.capped", { n: max })}</Callout>;
}

/** Saisies non enregistrées, gardées en mémoire de l'onglet seulement (données de santé : jamais dans un stockage). */
const drafts = new Map<string, unknown>();
window.addEventListener("beforeunload", (e) => {
  if (drafts.size > 0) e.preventDefault();
});

/**
 * Comme `useState`, mais la saisie survit à un changement d'écran ou de patient. `null` = rien à garder. Tant qu'un
 * brouillon existe, le navigateur demande confirmation avant de fermer ou recharger la page.
 */
export function useDraft<T>(key: string): [T | null, (v: T | null) => void] {
  const [value, setValue] = useState<T | null>(() => (drafts.get(key) as T | undefined) ?? null);
  const set = useCallback(
    (v: T | null) => {
      if (v === null) drafts.delete(key);
      else drafts.set(key, v);
      setValue(v);
    },
    [key],
  );
  return [value, set];
}

/* ------------------------------------------------------------------ garde-fou */

/** Un écran qui n'a pas pu se charger (réseau, nouvelle version) n'emporte pas la navigation avec lui. */
export class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override componentDidCatch(error: unknown): void {
    console.error(error);
  }
  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="card" role="alert">
        <p>{t("error.screen")}</p>
        <button className="primary" onClick={() => window.location.reload()}>
          {t("common.reload")}
        </button>
      </div>
    );
  }
}
