import { useCallback, type ReactNode } from "react";
import { api } from "./api.ts";
import { showTime } from "./care.tsx";
import { t } from "./i18n.ts";
import { ErrorBox, Modal, Skeleton, fdj, useLiveFor } from "./ui.tsx";

interface Trace {
  order: { number: string; emergency: boolean; patient?: { name: string; identifier: string } };
  invoice: { number: string; status: string; patientAmount: number; receiptNumber: string | null };
  tickets: { id: string; code: string; departmentCode: string; status: string }[];
  steps: { at: string; step: string; actor: { id: string; name: string | null } }[];
}

/** Où en est une demande : payée ou non, envoyée aux services, faite. Aucun contenu médical n'est affiché à la caisse. */
export function OrderTrace({
  orderId,
  onClose,
}: {
  orderId: string;
  onClose: () => void;
}): ReactNode {
  const live = useLiveFor(
    useCallback(() => api<Trace>(`/api/service-orders/${orderId}/trace`), [orderId]),
    10_000,
  );
  const d = live.data;
  return (
    <Modal title={t("trace.title")} className="wide" onClose={onClose} data-trace>
      <ErrorBox error={live.error} />
      {!d && !live.error && <Skeleton rows={5} />}
      {d && (
        <>
          <p className="item">
            <span className="code">{d.order.number}</span>
            <strong className="grow">{d.order.patient?.name}</strong>
            {d.order.emergency && <span className="flag abnormal">{t("trace.emergency")}</span>}
          </p>
          {d.invoice && (
            <p>
              {t("cashier.invoice")} <span className="code">{d.invoice.number}</span> ·{" "}
              {t(`invoice.status.${d.invoice.status}`)} · {fdj(d.invoice.patientAmount)}
            </p>
          )}
          <h3>{t("trace.tickets")}</h3>
          {d.tickets.length === 0 && <p className="muted">{t("trace.noTicket")}</p>}
          <ul className="plain">
            {d.tickets.map((x) => (
              <li key={x.id} className="item">
                <span className="code">{x.code}</span>
                <span className="grow">{t(`trace.ticket.${x.status}`)}</span>
              </li>
            ))}
          </ul>
          <h3>{t("trace.steps")}</h3>
          <ol className="plain">
            {d.steps.map((s, i) => (
              <li key={i} className="item">
                <span className="muted nowrap">{showTime(s.at)}</span>
                <span className="grow">{t(`trace.step.${s.step}`)}</span>
                <span className="muted">
                  {s.actor.id.startsWith("system")
                    ? t("trace.system")
                    : (s.actor.name ?? s.actor.id)}
                </span>
              </li>
            ))}
          </ol>
        </>
      )}
      <div className="actions end">
        <button onClick={onClose} data-autofocus>
          {t("common.close")}
        </button>
      </div>
    </Modal>
  );
}
