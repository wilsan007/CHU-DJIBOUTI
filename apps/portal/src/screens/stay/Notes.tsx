import { useCallback, useState, type ReactNode } from "react";
import { api, can } from "../../api.ts";
import { PaperMark, usePaperMarks } from "../../downtime.tsx";
import { localStamp, useRun } from "../../inpatient.tsx";
import { t } from "../../i18n.ts";
import { Btn, Empty, ErrorBox, Notice, useDraft, useLive } from "../../ui.tsx";

interface Note {
  id: string;
  roundId: string | null;
  text: string;
  observedAt: string;
  recordedBy: { name: string | null };
  correctionReason: string | null;
  superseded: boolean;
}
interface Draft {
  text: string;
  corrects: string | null;
  why: string;
}
const EMPTY: Draft = { text: "", corrects: null, why: "" };

/** Notes d'évolution du médecin. `roundId` : écrite pendant une tournée, elle marque le patient comme vu. */
export function Notes({
  stayId,
  open,
  roundId,
  onSaved,
}: {
  stayId: string;
  open: boolean;
  roundId?: string;
  onSaved?: () => Promise<void>;
}): ReactNode {
  const live = useLive(
    useCallback(
      async () => (await api<{ notes: Note[] }>(`/api/stays/${stayId}/progress-notes`)).notes,
      [stayId],
    ),
    15_000,
  );
  const [draft, setDraft] = useDraft<Draft>(`note:${stayId}`);
  const [saved, setSaved] = useState(0);
  const { error, notice, run } = useRun(async () => {
    await live.reload();
    await onSaved?.();
  });
  const marks = usePaperMarks(stayId);
  const d = draft ?? EMPTY;
  const save = (): Promise<boolean> =>
    run(async () => {
      await api(`/api/stays/${stayId}/progress-notes`, {
        method: "POST",
        body: {
          text: d.text.trim(),
          ...(roundId ? { roundId } : {}),
          ...(d.corrects ? { corrects: d.corrects, correctionReason: d.why.trim() } : {}),
        },
      });
      setDraft(null);
      setSaved(saved + 1);
      return t("stay.notes.saved");
    });
  return (
    <div className="stack" data-notes>
      {can("inpatient:prescribe") && open && (
        <div className="block form">
          <label>
            {d.corrects ? t("stay.notes.correcting") : t("stay.notes.new")}
            <textarea
              rows={4}
              value={d.text}
              data-note-text
              onChange={(e) =>
                setDraft(e.target.value || d.corrects ? { ...d, text: e.target.value } : null)
              }
            />
          </label>
          {d.corrects && (
            <label>
              {t("stay.correction.why")}
              <input value={d.why} onChange={(e) => setDraft({ ...d, why: e.target.value })} />
            </label>
          )}
          <ErrorBox error={error} />
          <Notice key={saved}>{notice}</Notice>
          <div className="actions">
            <Btn
              className="primary"
              data-save-note
              why={
                d.text.trim().length < 3
                  ? t("why.text", { n: 3 })
                  : d.corrects && d.why.trim().length < 3
                    ? t("why.reason", { n: 3 })
                    : null
              }
              onClick={() => void save()}
            >
              {t("stay.notes.sign")}
            </Btn>
            {d.corrects && (
              <button className="ghost" onClick={() => setDraft(null)}>
                {t("common.cancel")}
              </button>
            )}
          </div>
        </div>
      )}
      <ErrorBox error={live.error} />
      {live.data?.length === 0 && <Empty icon="doctor">{t("stay.notes.empty")}</Empty>}
      <ul className="plain">
        {live.data?.map((n) => (
          <li key={n.id} className="block" data-note={n.superseded ? "corrected" : "valid"}>
            <p className="row-top">
              <strong>{localStamp(n.observedAt)}</strong>
              <span className="muted">{n.recordedBy.name}</span>
            </p>
            <p dir="auto" className={n.superseded ? "struck prose" : "prose"}>
              {n.text}
            </p>
            {n.correctionReason && (
              <p className="muted">{t("stay.correction.shown", { reason: n.correctionReason })}</p>
            )}
            <div className="actions">
              {n.roundId && <span className="badge">{t("stay.notes.round")}</span>}
              <PaperMark mark={marks.get(n.id)} />
              {n.superseded && <span className="badge">{t("stay.correction.replaced")}</span>}
              {!n.superseded && open && can("inpatient:prescribe") && (
                <button
                  className="ghost"
                  onClick={() => setDraft({ text: n.text, corrects: n.id, why: "" })}
                >
                  {t("stay.correct")}
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
