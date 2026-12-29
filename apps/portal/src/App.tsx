import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { api, rememberMe, type Me, untilLoaded } from "./api.ts";
import { manager } from "./auth.ts";
import { setLang, t, useLang } from "./i18n.ts";
import { onOpenScreen } from "./nav.ts";
import { Icon, Mark, type IconName } from "./icons.tsx";
import { ALT, isMac, MOD, Palette, Shortcuts, type Command } from "./shell/Palette.tsx";
import { SessionDialog } from "./shell/SessionDialog.tsx";
import { NetBanner } from "./shell/NetBanner.tsx";
import { EnvBanner, LanguageButton, ThemeButton } from "./shell/parts.tsx";
import { LAYOUTS, LayoutSwitch, tint, useWindows, WindowFrame } from "./shell/windows.tsx";
import { setTheme, THEMES } from "./theme.ts";
import { ConfirmHost, ErrorBox, Guard, ProgressBar, Skeleton } from "./ui.tsx";

type ScreenView = ComponentType<{ me: Me }>;
interface Screen {
  id: IconName;
  permission: string;
  /** Chargé à la demande, puis préchargé en fond : une coupure de réseau ne bloque pas un écran déjà autorisé. */
  load: () => Promise<{ default: ScreenView }>;
  /** Masque l'écran pour certains profils (ex. le matériel utilisé n'est pas pour qui gère le stock). */
  visible?: (me: Me) => boolean;
}

const SCREENS: Screen[] = [
  {
    id: "reception",
    permission: "billing:admit",
    load: () => import("./screens/Reception.tsx").then((m) => ({ default: m.Reception })),
  },
  {
    id: "cashier",
    permission: "billing:pay",
    load: () => import("./screens/Cashier.tsx").then((m) => ({ default: m.Cashier })),
  },
  {
    id: "doctor",
    permission: "clinical:write",
    load: () => import("./screens/Doctor.tsx").then((m) => ({ default: m.Doctor })),
  },
  {
    id: "record",
    permission: "clinical:read",
    load: () => import("./screens/Record.tsx").then((m) => ({ default: m.Record })),
  },
  {
    id: "lab",
    permission: "lab:write",
    load: () => import("./screens/Lab.tsx").then((m) => ({ default: m.Lab })),
  },
  {
    id: "pharmacy",
    permission: "pharmacy:dispense",
    load: () => import("./screens/Pharmacy.tsx").then((m) => ({ default: m.Pharmacy })),
  },
  {
    id: "stock",
    permission: "stock:manage",
    load: () => import("./screens/Stock.tsx").then((m) => ({ default: m.Stock })),
  },
  {
    id: "imaging",
    permission: "imaging:write",
    load: () => import("./screens/Imaging.tsx").then((m) => ({ default: m.Imaging })),
  },
  {
    id: "hosp",
    permission: "stay:read",
    load: () =>
      import("./screens/Hospitalization.tsx").then((m) => ({ default: m.Hospitalization })),
  },
  {
    id: "emergency",
    permission: "emergency:read",
    load: () => import("./screens/Emergency.tsx").then((m) => ({ default: m.Emergency })),
  },
  {
    id: "ambulance",
    permission: "ambulance:manage",
    load: () => import("./screens/Ambulance.tsx").then((m) => ({ default: m.Ambulance })),
  },
  {
    id: "sessions",
    permission: "session:read",
    load: () => import("./screens/Sessions.tsx").then((m) => ({ default: m.Sessions })),
  },
  {
    id: "appointments",
    permission: "appointment:book",
    load: () => import("./screens/Appointments.tsx").then((m) => ({ default: m.Appointments })),
  },
  {
    id: "maternity",
    permission: "maternity:read",
    load: () => import("./screens/Maternity.tsx").then((m) => ({ default: m.Maternity })),
  },
  {
    id: "child",
    permission: "clinical:write",
    load: () => import("./screens/Child.tsx").then((m) => ({ default: m.Child })),
  },
  {
    id: "theatre",
    permission: "theatre:read",
    load: () => import("./screens/Theatre.tsx").then((m) => ({ default: m.Theatre })),
  },
  {
    id: "sterilization",
    permission: "sterilization:manage",
    load: () => import("./screens/Sterilization.tsx").then((m) => ({ default: m.Sterilization })),
  },
  {
    id: "blood",
    permission: "blood:read",
    load: () => import("./screens/Blood.tsx").then((m) => ({ default: m.Blood })),
  },
  {
    id: "tickets",
    permission: "ticket:work",
    load: () => import("./screens/Tickets.tsx").then((m) => ({ default: m.Tickets })),
    // Laboratoire et imagerie traitent leurs tickets dans leur propre écran.
    visible: (me) => me.roles.some((r) => r === "nurse" || r === "pharmacy"),
  },
  {
    id: "material",
    permission: "stock:consume",
    load: () => import("./screens/Material.tsx").then((m) => ({ default: m.Material })),
    visible: (me) => !me.permissions.includes("stock:manage"),
  },
  {
    id: "staff",
    permission: "staff:manage",
    load: () => import("./screens/Staff.tsx").then((m) => ({ default: m.Staff })),
  },
  {
    id: "biomedical",
    permission: "biomedical:manage",
    load: () => import("./screens/Biomedical.tsx").then((m) => ({ default: m.Biomedical })),
  },
  {
    id: "quality",
    permission: "quality:manage",
    load: () => import("./screens/Quality.tsx").then((m) => ({ default: m.Quality })),
  },
  {
    id: "deaths",
    permission: "mortuary:manage",
    load: () => import("./screens/Deaths.tsx").then((m) => ({ default: m.Deaths })),
  },
  {
    id: "kitchen",
    permission: "meals:manage",
    load: () => import("./screens/Kitchen.tsx").then((m) => ({ default: m.Kitchen })),
  },
  {
    id: "mySpace",
    permission: "staff:directory",
    load: () => import("./screens/MySpace.tsx").then((m) => ({ default: m.MySpace })),
  },
  {
    // Après « Mon espace » : tout agent l'a, il ne doit devenir la page d'accueil de personne.
    id: "assets",
    permission: "asset:read",
    load: () => import("./screens/Assets.tsx").then((m) => ({ default: m.Assets })),
  },
  {
    // Après « Mon espace » pour les médecins et l'administration : ce n'est pas leur page d'accueil.
    id: "deaths",
    permission: "death:read",
    load: () => import("./screens/Deaths.tsx").then((m) => ({ default: m.Deaths })),
    visible: (me) => !me.permissions.includes("mortuary:manage"),
  },
  {
    id: "direction",
    permission: "dashboard:read",
    load: () => import("./screens/Direction.tsx").then((m) => ({ default: m.Direction })),
  },
  {
    // Après « Direction » : le premier écran permis est celui de l'ouverture de session.
    id: "claims",
    permission: "billing:claims",
    load: () => import("./screens/Claims.tsx").then((m) => ({ default: m.Claims })),
  },
  {
    id: "patients",
    permission: "patient:merge",
    load: () => import("./screens/Patients.tsx").then((m) => ({ default: m.Patients })),
  },
  {
    id: "schedules",
    permission: "schedule:manage",
    load: () => import("./screens/Schedules.tsx").then((m) => ({ default: m.Schedules })),
  },
  {
    id: "catalog",
    permission: "catalog:manage",
    load: () => import("./screens/Catalog.tsx").then((m) => ({ default: m.Catalog })),
  },
  {
    id: "admin",
    permission: "admin:manage",
    load: () => import("./screens/Admin.tsx").then((m) => ({ default: m.Admin })),
  },
  {
    id: "security",
    permission: "security:alerts",
    load: () => import("./screens/Security.tsx").then((m) => ({ default: m.Security })),
  },
  {
    id: "audit",
    permission: "audit:read",
    load: () => import("./screens/Audit.tsx").then((m) => ({ default: m.Audit })),
  },
  {
    // En dernier : cet écran ne devient la page d'accueil de personne.
    id: "downtime",
    permission: "downtime:use",
    load: () => import("./screens/Downtime.tsx").then((m) => ({ default: m.Downtime })),
  },
];
/** Écran d'appel de la salle d'attente, ouvert dans sa propre fenêtre : `/?affichage=URG`. */
const QueueDisplay = lazy(() =>
  import("./screens/QueueDisplay.tsx").then((m) => ({ default: m.QueueDisplay })),
);
const VIEWS = new Map(SCREENS.map((s) => [s.id, lazy(s.load)]));

export function App(): ReactNode {
  const department = new URLSearchParams(window.location.search).get("affichage");
  if (!department) return <Portal />;
  return (
    <Guard>
      <Suspense fallback={<Skeleton rows={6} />}>
        <QueueDisplay department={department} />
      </Suspense>
      <SessionDialog />
    </Guard>
  );
}

function Portal(): ReactNode {
  const lang = useLang();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [panel, setPanel] = useState<"palette" | "shortcuts" | null>(null);

  useEffect(
    () =>
      untilLoaded(
        () =>
          api<Me>("/api/me").then((m) => {
            rememberMe(m);
            setError(null);
            setMe(m);
          }),
        setError,
      ),
    [attempt],
  );

  const allowed = useMemo(
    () =>
      me
        ? SCREENS.filter((s) => me.permissions.includes(s.permission) && (s.visible?.(me) ?? true))
        : [],
    [me],
  );
  const windows = useWindows(allowed.map((s) => s.id));
  const screen = allowed.find((s) => s.id === windows.current);
  useEffect(() => {
    document.title = screen ? `${t(`nav.${screen.id}`)} · ${t("app.name")}` : t("app.name");
  }, [screen, lang]);
  useEffect(() => {
    if (allowed.length === 0) return;
    const timer = setTimeout(() => {
      for (const s of allowed) s.load().catch(() => {});
    }, 1500);
    return () => clearTimeout(timer);
  }, [allowed]);

  const go = (id: string): void => {
    windows.show(id);
    // Le clavier et les lecteurs d'écran reprennent au début du nouvel écran.
    setTimeout(() => {
      window.scrollTo(0, 0);
      document.getElementById("contenu")?.focus();
    }, 0);
  };
  const goTo = useRef(go);
  useEffect(() => {
    goTo.current = go;
  });
  useEffect(() => onOpenScreen((id) => goTo.current(id)), []);

  const commands: Command[] = [
    ...allowed.map((s, i): Command => ({
      id: s.id,
      label: t(`nav.${s.id}`),
      icon: s.id,
      group: "screens",
      ...(i < 9 ? { hint: `${ALT} ${i + 1}` } : {}),
      run: () => go(s.id),
    })),
    ...THEMES.map((x): Command => ({
      id: `theme-${x}`,
      label: `${t("theme.label")} : ${t(`theme.${x}`)}`,
      icon: x === "system" ? "system" : x === "light" ? "sun" : "moon",
      group: "actions",
      run: () => setTheme(x),
    })),
    {
      id: "language",
      label: t("nav.language"),
      icon: "language",
      group: "actions",
      run: () => setLang(lang === "fr" ? "ar" : "fr"),
    },
    ...(windows.wide
      ? LAYOUTS.map((l): Command => ({
          id: `layout-${l}`,
          label: `${t("window.layout")} : ${t(`window.layout.${l}`)}`,
          icon: "panel",
          group: "actions",
          run: () => windows.arrange(l),
        }))
      : []),
    {
      id: "shortcuts",
      label: t("keys.title"),
      icon: "help",
      group: "actions",
      hint: `${MOD} /`,
      run: () => setPanel("shortcuts"),
    },
    {
      id: "logout",
      label: t("nav.logout"),
      icon: "logout",
      group: "actions",
      run: () => void manager.signoutRedirect(),
    },
  ];

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    keys.current = (e) => {
      // Une boîte est ouverte : elle seule reçoit le clavier.
      if (document.querySelector("dialog[open]")) return;
      const key = e.key.toLowerCase();
      const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (mod && !e.altKey && (key === "k" || key === "/")) {
        e.preventDefault();
        setPanel(key === "k" ? "palette" : "shortcuts");
        return;
      }
      const typing =
        e.target instanceof HTMLElement && e.target.closest("input, select, textarea") !== null;
      const digit = /^Digit([1-9])$/.exec(e.code)?.[1];
      if (digit && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !typing) {
        const s = allowed[Number(digit) - 1];
        if (!s) return;
        e.preventDefault();
        go(s.id);
      }
    };
  });
  useEffect(() => {
    // Une douchette frappe des dizaines de touches par seconde : un raccourci collé à une autre frappe est ignoré.
    let last = 0;
    const onKey = (e: KeyboardEvent): void => {
      if (["Control", "Meta", "Alt", "Shift"].includes(e.key)) return;
      const burst = e.timeStamp - last < 40;
      last = e.timeStamp;
      if (!burst && !e.repeat) keys.current(e);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const role = me?.roles.map((r) => [r, t(`role.${r}`)]).find(([r, l]) => l !== `role.${r}`)?.[1];
  const menu = useRef<HTMLElement>(null);
  const place = screen ? allowed.indexOf(screen) : -1;
  useEffect(() => {
    // Le dock défile quand il est plein : l'écran en cours y reste visible.
    menu.current
      ?.querySelector("[aria-current]")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [place]);

  return (
    <div className="shell" data-lang={lang}>
      <a className="skip" href="#contenu">
        {t("common.skip")}
      </a>
      <EnvBanner />
      <NetBanner />
      <header className="bar">
        <span className="brand">
          <Mark />
          <strong>{t("app.name")}</strong>
        </span>
        <span className="spacer" />
        <button
          className="palette-open"
          aria-label={t("palette.title")}
          aria-keyshortcuts={isMac ? "Meta+K" : "Control+K"}
          onClick={() => setPanel("palette")}
        >
          <Icon name="search" size={18} />
          <span className="palette-open-text">{t("palette.open")}</span>
          <kbd>{MOD} K</kbd>
        </button>
        {windows.wide && allowed.length > 1 && (
          <LayoutSwitch layout={windows.layout} onPick={windows.arrange} />
        )}
        <span className="spacer" />
        <Clock />
        <LanguageButton />
        <ThemeButton />
        {me && (
          <span className="who">
            <span className="avatar" aria-hidden="true">
              {initials(me.name)}
            </span>
            <span className="who-name">
              <span className="visually-hidden">{t("common.signedInAs", { name: "" })}</span>
              <strong>{me.name}</strong>
              {role && <small>{role}</small>}
            </span>
          </span>
        )}
        <button
          className="icon-btn"
          aria-label={t("nav.logout")}
          title={t("nav.logout")}
          onClick={() => void manager.signoutRedirect()}
        >
          <Icon name="logout" />
        </button>
        <ProgressBar />
      </header>
      <aside className="dock" aria-label={t("nav.label")}>
        <nav aria-label="principal" ref={menu}>
          {allowed.map((s, i) => {
            const open = windows.open.includes(s.id);
            const name = i < 9 ? `${t(`nav.${s.id}`)} (${ALT} ${i + 1})` : t(`nav.${s.id}`);
            return (
              <button
                key={s.id}
                className={s.id === screen?.id ? "tab tinted active" : "tab tinted"}
                style={tint(s.id)}
                aria-current={s.id === screen?.id ? "page" : undefined}
                data-open={open ? (windows.visible.includes(s.id) ? "shown" : "kept") : undefined}
                title={open ? `${name} · ${t("window.open")}` : name}
                onClick={() => go(s.id)}
              >
                <span className="tile-icon">
                  <Icon name={s.id} />
                </span>
                <span className="dock-label">{t(`nav.${s.id}`)}</span>
              </button>
            );
          })}
          {!me && !error && <Skeleton rows={1} />}
        </nav>
      </aside>
      <main
        id="contenu"
        tabIndex={-1}
        className={windows.visible.length > 1 ? `desk ${windows.layout}` : "desk"}
        data-windows={windows.visible.length}
      >
        {(!screen || (error !== null && !me)) && (
          <div className="desk-note">
            <ErrorBox error={error} />
            {error !== null && !me && (
              <button className="primary" onClick={() => setAttempt(attempt + 1)}>
                {t("common.retry")}
              </button>
            )}
            {!me && !error && <Skeleton rows={6} />}
            {me && !screen && <p>{t("common.noAccess")}</p>}
          </div>
        )}
        {me &&
          windows.visible.map((id) => {
            const View = VIEWS.get(id as IconName);
            return (
              View && (
                <WindowFrame
                  key={id}
                  id={id as IconName}
                  active={id === screen?.id}
                  onFocus={() => windows.show(id)}
                  onClose={windows.open.length > 1 ? () => windows.close(id) : undefined}
                >
                  <Guard>
                    <Suspense fallback={<Skeleton rows={6} />}>
                      <View me={me} />
                    </Suspense>
                  </Guard>
                </WindowFrame>
              )
            );
          })}
      </main>
      {panel === "palette" && <Palette commands={commands} onClose={() => setPanel(null)} />}
      {panel === "shortcuts" && <Shortcuts onClose={() => setPanel(null)} />}
      <ConfirmHost />
      <SessionDialog />
    </div>
  );
}

/** « Amina Exemple » → « AE ». */
const initials = (name: string): string =>
  name
    .split(/[\s-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0]?.toLocaleUpperCase("fr") ?? "")
    .join("");

const TIME = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Africa/Djibouti",
  hour: "2-digit",
  minute: "2-digit",
});

/** Heure de l'hôpital (Djibouti, quel que soit le réglage du poste). */
function Clock(): ReactNode {
  const [now, setNow] = useState(() => TIME.format(new Date()));
  useEffect(() => {
    const timer = setInterval(() => setNow(TIME.format(new Date())), 5000);
    return () => clearInterval(timer);
  }, []);
  return (
    <time className="clock" title={t("common.localTime")}>
      {now}
    </time>
  );
}
