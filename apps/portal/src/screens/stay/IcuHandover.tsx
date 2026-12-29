import { useCallback, useState, type ReactNode } from "react";
import { api, can } from "../../api.ts";
import { inputs, RecordForm, showTime, type FieldSpec, type Values } from "../../care.tsx";
import { useRun } from "../../inpatient.tsx";
import { t } from "../../i18n.ts";
import { Btn, Empty, ErrorBox, Notice, Skeleton, useLive } from "../../ui.tsx";

interface Handover {
  id: string;
  situation: string;
  watch: string | null;
  todo: string | null;
  givenAt: string;
  givenBy: { id: string; name: string | null };
  corrects: string | null;
  correctionReason: string | null;
  superseded: boolean;
  received: { at: string; by: { name: string | null } } | null;
}
const PARTS = ["situation", "watch", "todo"] as const;
const FIELDS: FieldSpec[] = PARTS.map((key) => ({
  key,
  label: `icu.handover.${key}`,
  type: "text",
  required: key === "situation",
}));

/** Relève : l'équipe qui part écrit, une autre personne reçoit. Une relève corrigée est à recevoir de nouveau. */
export function IcuHandover({
  stayId,
  open,
  me,
}: {
  stayId: string;
  open: boolean;
  me: string;
}): ReactNode {
  const live = useLive(
    useCallback(
      async () =>
        (await api<{ handovers: Handover[] }>(`/api/stays/${stayId}/handovers`)).handovers,
      [stayId],
    ),
    15_000,
  );
  const [fixing, setFixing] = useState<string | null>(null);
  const { error, notice, run } = useRun(live.reload);
  const act = open && can("clinical:write");
  const give = async (body: Values): Promise<void> => {
    await api(`/api/stays/${stayId}/handovers`, { method: "POST", body });
    await live.reload();
  };
  return (
    <div className="stack" data-icu-handover>
      {act && (
        <details className="setting" data-new-handover>
          <summary>{t("icu.handover.new")}</summary>
          <p className="muted">{t("icu.handover.help")}</p>
          <RecordForm
            draftKey={`handover:${stayId}`}
            fields={FIELDS}
            initial={() => ({})}
            submit={t("icu.handover.save")}
            onSubmit={async (body) => {
              await give(body);
              return t("icu.handover.saved");
            }}
          />
        </details>
      )}
      <ErrorBox error={error ?? live.error} />
      <Notice>{notice}</Notice>
      {!live.data && !live.error && <Skeleton rows={3} />}
      {live.data?.length === 0 && <Empty icon="clock">{t("icu.handover.none")}</Empty>}
      <ul className="plain">
        {live.data?.map((h) => (
          <li
            key={h.id}
            className="block"
            data-handover={h.superseded ? "corrected" : h.received ? "received" : "waiting"}
          >
            <p className="row-top">
              <strong>
                {showTime(h.givenAt)} · {h.givenBy.name}
              </strong>
              {h.superseded ? (
                <span className="badge">{t("stay.correction.replaced")}</span>
              ) : h.received ? (
                <span className="flag ok">
                  {t("icu.handover.received", {
                    by: h.received.by.name ?? "—",
                    at: showTime(h.received.at),
                  })}
                </span>
              ) : (
                <span className="flag abnormal">{t("icu.handover.waiting")}</span>
              )}
            </p>
            {PARTS.map(
              (k) =>
                h[k] && (
                  <div key={k}>
                    <small className="muted">{t(`icu.handover.${k}`)}</small>
                    <p dir="auto" className={h.superseded ? "prose struck" : "prose"}>
                      {h[k]}
                    </p>
                  </div>
                ),
            )}
            {h.correctionReason && (
              <small className="muted">
                {t("stay.correction.shown", { reason: h.correctionReason })}
              </small>
            )}
            {act && !h.superseded && fixing !== h.id && (
              <div className="actions">
                {!h.received && (
                  <Btn
                    className="primary"
                    data-receive
                    why={h.givenBy.id === me ? t("icu.handover.why.same") : null}
                    onClick={() =>
                      void run(async () => {
                        await api(`/api/handovers/${h.id}/receive`, { method: "POST", body: {} });
                        return t("icu.handover.receivedNow");
                      })
                    }
                  >
                    {t("icu.handover.receive")}
                  </Btn>
                )}
                <button className="ghost" data-correct-handover onClick={() => setFixing(h.id)}>
                  {t("stay.correct")}
                </button>
              </div>
            )}
            {fixing === h.id && (
              <>
                <RecordForm
                  draftKey={`handover-correct:${h.id}`}
                  fields={[
                    ...FIELDS,
                    {
                      key: "correctionReason",
                      label: "stay.correction.why",
                      type: "line",
                      required: true,
                    },
                  ]}
                  initial={() => inputs(FIELDS, h as unknown as Values)}
                  submit={t("icu.fix.save")}
                  onSubmit={async (v) => {
                    await give({ ...v, corrects: h.id });
                    setFixing(null);
                    return t("icu.fixed");
                  }}
                />
                <button className="ghost" onClick={() => setFixing(null)}>
                  {t("common.close")}
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
