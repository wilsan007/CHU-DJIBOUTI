import { useRef, type ReactNode } from "react";
import { t } from "./i18n.ts";
import { Icon } from "./icons.tsx";
import { Btn, ErrorBox, Modal, Skeleton } from "./ui.tsx";

/** Page préparée par le serveur, affichée dans une boîte puis imprimée telle quelle. `html` vide : encore en chargement. */
export function PrintDialog({
  title,
  html,
  error,
  onClose,
}: {
  title: string;
  html: string | null;
  error?: unknown;
  onClose: () => void;
}): ReactNode {
  const frame = useRef<HTMLIFrameElement>(null);
  return (
    <Modal title={title} className="wide" onClose={onClose}>
      <ErrorBox error={error} />
      {html === null && !error && <Skeleton rows={6} />}
      {html !== null && (
        // Aucun script ne s'exécute dans la page imprimée.
        <iframe
          ref={frame}
          className="report-frame"
          title={title}
          sandbox="allow-same-origin allow-modals"
          srcDoc={html}
        />
      )}
      <div className="actions end">
        <button onClick={onClose} data-autofocus>
          {t("common.close")}
        </button>
        <Btn
          className="primary"
          why={html === null ? t("common.loading") : null}
          onClick={() => frame.current?.contentWindow?.print()}
          data-print-report
        >
          <Icon name="print" size={18} />
          {t("doc.print")}
        </Btn>
      </div>
    </Modal>
  );
}
