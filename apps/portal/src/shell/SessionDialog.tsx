import { useState, useSyncExternalStore, type ReactNode } from "react";
import { isSessionLost, manager, signInAgain, subscribeSession } from "../auth.ts";
import { t } from "../i18n.ts";
import { ErrorLine, Modal } from "../ui.tsx";

/** Session terminée : la page reste telle quelle derrière la boîte, rien de ce qui est saisi n'est perdu. */
export function SessionDialog(): ReactNode {
  const lost = useSyncExternalStore(subscribeSession, isSessionLost);
  const [failed, setFailed] = useState(false);
  if (!lost) return null;
  return (
    <Modal title={t("session.title")} describe={t("session.body")} role="alertdialog" data-session>
      {failed && <ErrorLine message={t("session.failed")} />}
      <div className="actions end">
        {failed && (
          <button onClick={() => void manager.signinRedirect()}>{t("session.here")}</button>
        )}
        <button
          className="primary"
          data-autofocus
          onClick={() => {
            setFailed(false);
            signInAgain().catch(() => setFailed(true));
          }}
        >
          {t("session.again")}
        </button>
      </div>
    </Modal>
  );
}
