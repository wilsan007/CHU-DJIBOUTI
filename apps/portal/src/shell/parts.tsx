import { useSyncExternalStore, type ReactNode } from "react";
import { setLang, t, useLang } from "../i18n.ts";
import { Icon, Isobaths, Mark } from "../icons.tsx";
import { setTheme, THEMES, useTheme, type Theme } from "../theme.ts";

/** Bandeau d'environnement (ex. « FORMATION : données fictives ») : défini à la construction par VITE_ENV_BANNER ; absent en production. */
export function EnvBanner(): ReactNode {
  const text = import.meta.env.VITE_ENV_BANNER as string | undefined;
  return text ? (
    <div className="env-banner" role="note" data-env-banner>
      {text}
    </div>
  ) : null;
}

/** Poste coupé du réseau : le dire tout de suite évite de croire qu'une action est passée. */
export function OfflineBanner(): ReactNode {
  const online = useSyncExternalStore(
    (cb) => {
      window.addEventListener("online", cb);
      window.addEventListener("offline", cb);
      return () => {
        window.removeEventListener("online", cb);
        window.removeEventListener("offline", cb);
      };
    },
    () => navigator.onLine,
  );
  return online ? null : (
    <div className="offline" role="alert">
      <Icon name="offline" />
      {t("common.offline")}
    </div>
  );
}

export function LanguageButton(): ReactNode {
  const lang = useLang();
  const other = lang === "fr" ? "ar" : "fr";
  return (
    <button className="ghost lang-btn" lang={other} onClick={() => setLang(other)}>
      {t("nav.language")}
    </button>
  );
}

const THEME_ICON = { system: "system", light: "sun", dark: "moon" } as const;

/** Système → clair → sombre. Le nom du bouton dit le thème actif ; la palette propose les trois directement. */
export function ThemeButton(): ReactNode {
  const theme = useTheme();
  const next = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length] as Theme;
  const name = `${t("theme.label")} : ${t(`theme.${theme}`)}`;
  return (
    <button
      className="icon-btn"
      data-theme-button={theme}
      aria-label={name}
      title={name}
      onClick={() => setTheme(next)}
    >
      <Icon name={THEME_ICON[theme]} />
    </button>
  );
}

/** Écran d'attente ou d'échec de connexion, avant que l'application ne démarre. */
export function Boot({ failed }: { failed?: boolean }): ReactNode {
  useLang();
  return (
    <main className="boot abyss">
      <Isobaths />
      <Mark size={72} />
      <h1>{t("app.name")}</h1>
      {failed ? (
        <>
          <p role="alert">{t("boot.failed")}</p>
          <button className="primary" onClick={() => window.location.assign("/")}>
            {t("common.retry")}
          </button>
        </>
      ) : (
        <p className="boot-wait">{t("boot.wait")}</p>
      )}
    </main>
  );
}
