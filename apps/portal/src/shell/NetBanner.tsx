import { useSyncExternalStore, type ReactNode } from "react";
import { t } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import { checkServer, getNet, subscribeNet } from "../net.ts";
import { Notice } from "../ui.tsx";

const TIME = new Intl.DateTimeFormat("fr-FR", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Africa/Djibouti",
});

/**
 * Poste coupé du réseau, ou serveur arrêté : le dire tout de suite évite de croire qu'une action est passée, et rappelle
 * de quand datent les informations affichées.
 */
export function NetBanner(): ReactNode {
  const { link, last, returns } = useSyncExternalStore(subscribeNet, getNet);
  if (link === "ok") return returns > 0 ? <Notice key={returns}>{t("net.back")}</Notice> : null;
  return (
    <div className="offline" role="alert" data-net={link}>
      <Icon name="offline" />
      <span>
        {t(link === "offline" ? "common.offline" : "net.unreachable")}{" "}
        {last !== null && t("net.last", { time: TIME.format(new Date(last)) })}
      </span>
      <button type="button" onClick={() => void checkServer()}>
        {t("net.retry")}
      </button>
    </div>
  );
}
