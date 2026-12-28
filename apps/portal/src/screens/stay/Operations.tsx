import { useCallback, type ReactNode } from "react";
import { api } from "../../api.ts";
import { localStamp } from "../../inpatient.tsx";
import { t } from "../../i18n.ts";
import { Empty, ErrorBox, Skeleton, useLive } from "../../ui.tsx";
import { operationTitle, type Operation } from "../Theatre.tsx";

/** Interventions du patient : elles se programment et se suivent dans l'écran du bloc. */
export function Operations({ patientId }: { patientId: string }): ReactNode {
  const live = useLive(
    useCallback(
      async () =>
        (await api<{ operations: Operation[] }>(`/api/theatre/operations?patientId=${patientId}`))
          .operations,
      [patientId],
    ),
    15_000,
  );
  return (
    <div className="stack" data-stay-operations>
      <p className="muted">{t("stay.operations.hint")}</p>
      <ErrorBox error={live.error} />
      {!live.data && !live.error && <Skeleton rows={2} />}
      {live.data?.length === 0 && <Empty icon="theatre">{t("stay.operations.empty")}</Empty>}
      <ul className="plain">
        {live.data?.map((o) => (
          <li key={o.id} className="block">
            <p className="row-top">
              <strong>{operationTitle(o)}</strong>
              <span className="code">{o.number}</span>
            </p>
            <p className="row-flags">
              <span className="badge">{t(`theatre.status.${o.status}`)}</span>
              {o.startsAt && (
                <span className="muted">
                  {localStamp(o.startsAt)} · {o.roomCode}
                </span>
              )}
              <span className="muted">{o.team.map((m) => m.name).join(", ")}</span>
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}
