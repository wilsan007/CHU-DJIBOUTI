import { Fragment, useCallback, useRef, useState, type ReactNode } from "react";
import { api, ApiError, can } from "../../api.ts";
import {
  instantAt,
  isTime,
  localDay,
  localTime,
  showDay,
  TimeInput,
  today,
  useRun,
} from "../../inpatient.tsx";
import { PaperMark, usePaperMarks } from "../../downtime.tsx";
import { Trend } from "../../charts.tsx";
import { t } from "../../i18n.ts";
import { Btn, Empty, ErrorBox, Notice, ScrollTable, useDraft, useLive } from "../../ui.tsx";

const KINDS = [
  "temperature",
  "pulse",
  "systolic",
  "diastolic",
  "spo2",
  "weight",
  "height",
] as const;

/** Colonnes de la feuille : la tension se lit d'un bloc, « 120/80 ». */
const COLUMNS = ["temperature", "pulse", "pressure", "spo2", "weight", "height"] as const;
const PARTS: Record<(typeof COLUMNS)[number], readonly (typeof KINDS)[number][]> = {
  temperature: ["temperature"],
  pulse: ["pulse"],
  pressure: ["systolic", "diastolic"],
  spo2: ["spo2"],
  weight: ["weight"],
  height: ["height"],
};

/** Derniers relevés tracés : au-delà, les courbes ne se lisent plus sur un téléphone. */
const CHART_POINTS = 24;

interface NursingRecord {
  id: string;
  note: string | null;
  vitals: { kind: string; value: number; unit: string; unusual: boolean }[];
  observedAt: string;
  recordedBy: { name: string | null };
  corrects: string | null;
  correctionReason: string | null;
  superseded: boolean;
}
interface Draft {
  values: Partial<Record<string, string>>;
  note: string;
  time: string;
  /** Relevé corrigé, avec son heure exacte et le motif. */
  corrects: string | null;
  observedAt: string | null;
  why: string;
}
const EMPTY: Draft = { values: {}, note: "", time: "", corrects: null, observedAt: null, why: "" };
/** Heure du relevé. Corriger sans toucher à l'heure garde l'instant d'origine, à la seconde près. */
function observed(d: Draft): { observedAt?: string } {
  if (!d.time) return {};
  if (d.observedAt && localTime(d.observedAt) === d.time) return { observedAt: d.observedAt };
  return { observedAt: instantAt(d.observedAt ? localDay(d.observedAt) : today(), d.time) };
}
/** Virgule ou point : les deux s'écrivent au clavier du service. */
const num = (s: string): number => Number(s.replace(",", "."));

/** Feuille de soins : constantes et transmissions, heure par heure. Rien ne s'efface, une erreur se corrige. */
export function Nursing({ stayId, open }: { stayId: string; open: boolean }): ReactNode {
  const live = useLive(
    useCallback(
      async () =>
        (await api<{ records: NursingRecord[] }>(`/api/stays/${stayId}/nursing-records`)).records,
      [stayId],
    ),
    15_000,
  );
  const [draft, setDraft] = useDraft<Draft>(`soins:${stayId}`);
  const form = useRef<HTMLDivElement>(null);
  const [unusual, setUnusual] = useState<string[]>([]);
  const { error, notice, run } = useRun(live.reload);
  const marks = usePaperMarks(stayId);
  const d = draft ?? EMPTY;
  const set = (patch: Partial<Draft>): void => {
    setUnusual([]);
    setDraft({ ...d, ...patch });
  };
  const filled = KINDS.filter((k) => (d.values[k] ?? "").trim() !== "");
  const bad = filled.some((k) => !Number.isFinite(num(d.values[k] ?? "")));

  const save = (confirm: boolean): Promise<boolean> =>
    run(async () => {
      try {
        await api(`/api/stays/${stayId}/nursing-records`, {
          method: "POST",
          body: {
            vitals: filled.map((kind) => ({ kind, value: num(d.values[kind] ?? "") })),
            ...(d.note.trim() ? { note: d.note.trim() } : {}),
            ...observed(d),
            ...(d.corrects ? { corrects: d.corrects, correctionReason: d.why.trim() } : {}),
            confirm,
          },
        });
      } catch (e) {
        if (e instanceof ApiError && e.code === "value_needs_confirmation")
          setUnusual((e.details as { kinds: string[] }).kinds);
        throw e;
      }
      setUnusual([]);
      setDraft(null);
      return t("stay.nursing.saved");
    });

  const records = live.data ?? [];
  // Une mesure jamais prise pendant ce séjour n'a pas de colonne : la feuille tient dans la page.
  const columns = COLUMNS.filter((c) =>
    records.some((r) => r.vitals.some((v) => PARTS[c].some((k) => k === v.kind))),
  );
  return (
    <div className="stack" data-nursing>
      <ErrorBox error={live.error} />
      {can("clinical:write") && open && (
        <div className="block form" ref={form}>
          <h3>{d.corrects ? t("stay.nursing.correcting") : t("stay.nursing.new")}</h3>
          <div className="care-grid vitals">
            {COLUMNS.map((c) => (
              <div key={c} className="field" role="group" aria-label={t(`stay.vital.${c}`)}>
                <span className="field-name" aria-hidden="true">
                  {t(`stay.vital.${c}`)}
                </span>
                <span className="pair" dir="ltr">
                  {PARTS[c].map((k, i) => (
                    <Fragment key={k}>
                      {i > 0 && <span aria-hidden="true">/</span>}
                      <input
                        inputMode="decimal"
                        aria-label={t(`consult.vital.${k}`)}
                        value={d.values[k] ?? ""}
                        data-vital={k}
                        onChange={(e) => set({ values: { ...d.values, [k]: e.target.value } })}
                      />
                    </Fragment>
                  ))}
                </span>
              </div>
            ))}
            <label>
              {t("stay.nursing.time")}
              <TimeInput
                value={d.time}
                placeholder={t("stay.nursing.now")}
                onChange={(time) => set({ time })}
              />
            </label>
          </div>
          <label>
            {t("stay.nursing.note")}
            <textarea
              rows={2}
              value={d.note}
              data-nursing-note
              onChange={(e) => set({ note: e.target.value })}
            />
          </label>
          {d.corrects && (
            <label>
              {t("stay.correction.why")}
              <input value={d.why} onChange={(e) => set({ why: e.target.value })} />
            </label>
          )}
          <ErrorBox error={error} />
          <Notice>{notice}</Notice>
          <div className="actions">
            {unusual.length > 0 ? (
              <button className="primary" onClick={() => void save(true)}>
                {t("stay.nursing.confirm", {
                  list: unusual.map((k) => t(`consult.vital.${k}`)).join(", "),
                })}
              </button>
            ) : (
              <Btn
                className="primary"
                data-save-nursing
                why={
                  filled.length === 0 && !d.note.trim()
                    ? t("stay.nursing.why")
                    : bad
                      ? t("why.number")
                      : d.time && !isTime(d.time)
                        ? t("stay.nursing.why.time")
                        : d.corrects && d.why.trim().length < 5
                          ? t("why.reason", { n: 5 })
                          : null
                }
                onClick={() => void save(false)}
              >
                {t("common.save")}
              </Btn>
            )}
            {draft && (
              <button
                className="ghost"
                onClick={() => {
                  setUnusual([]);
                  setDraft(null);
                }}
              >
                {t("common.cancel")}
              </button>
            )}
          </div>
        </div>
      )}
      <div className="charts">
        {(["temperature", "pulse"] as const).map((kind) => {
          // Du plus ancien au plus récent, sans les relevés corrigés.
          const points = records
            .filter((r) => !r.superseded)
            .sort((a, b) => a.observedAt.localeCompare(b.observedAt))
            .flatMap((r) => {
              const v = r.vitals.find((x) => x.kind === kind);
              return v
                ? [{ date: `${localDay(r.observedAt)}T${localTime(r.observedAt)}`, value: v.value }]
                : [];
            })
            .slice(-CHART_POINTS);
          return (
            points.length > 1 && (
              <Trend
                key={kind}
                measure
                kind="line"
                title={t(`consult.vital.${kind}`)}
                points={points}
                format={String}
              />
            )
          );
        })}
      </div>
      <h3>{t("stay.nursing.sheet")}</h3>
      {live.data && records.length === 0 && <Empty>{t("stay.nursing.empty")}</Empty>}
      {records.length > 0 && (
        <ScrollTable>
          <table className="table care-sheet">
            <thead>
              <tr>
                <th>{t("common.localTime")}</th>
                {columns.map((c) => (
                  <th key={c}>{t(`stay.vital.${c}`)}</th>
                ))}
              </tr>
            </thead>
            {records.map((r) => {
              const find = (k: string) => r.vitals.find((x) => x.kind === k);
              const odd = r.vitals.filter((v) => v.unusual);
              return (
                <tbody
                  key={r.id}
                  className={r.superseded ? "struck" : undefined}
                  data-record={r.superseded ? "corrected" : "valid"}
                >
                  <tr>
                    <td>
                      <strong>{localTime(r.observedAt)}</strong>{" "}
                      <small className="muted">{showDay(localDay(r.observedAt))}</small>
                    </td>
                    {columns.map((c) => {
                      const parts = PARTS[c].map(find);
                      return (
                        <td
                          key={c}
                          className={parts.some((v) => v?.unusual) ? "nowrap unusual" : "nowrap"}
                        >
                          {parts.some(Boolean) ? (
                            <bdi dir="ltr">{parts.map((v) => v?.value ?? "—").join("/")}</bdi>
                          ) : (
                            "—"
                          )}
                        </td>
                      );
                    })}
                  </tr>
                  <tr className="sub">
                    <td colSpan={columns.length + 1}>
                      <div className="item">
                        <div className="grow">
                          {odd.length > 0 && (
                            <p>
                              {odd.map((v) => (
                                <span key={v.kind} className="flag abnormal">
                                  {t(`consult.vital.${v.kind}`)} : {t("consult.vital.unusual")}
                                </span>
                              ))}
                            </p>
                          )}
                          {r.note && (
                            <p dir="auto" className="prose">
                              {r.note}
                            </p>
                          )}
                          <small className="muted">
                            {t("stay.by")} {r.recordedBy.name}
                            {r.correctionReason &&
                              ` · ${t("stay.correction.shown", { reason: r.correctionReason })}`}
                          </small>{" "}
                          <PaperMark mark={marks.get(r.id)} />
                        </div>
                        {r.superseded ? (
                          <span className="badge">{t("stay.correction.replaced")}</span>
                        ) : (
                          open &&
                          can("clinical:write") && (
                            <button
                              className="ghost"
                              onClick={() => {
                                setUnusual([]);
                                setDraft({
                                  values: Object.fromEntries(
                                    r.vitals.map((v) => [v.kind, String(v.value)]),
                                  ),
                                  note: r.note ?? "",
                                  observedAt: r.observedAt,
                                  time: localTime(r.observedAt),
                                  corrects: r.id,
                                  why: "",
                                });
                                form.current?.scrollIntoView({ block: "center" });
                              }}
                            >
                              {t("stay.correct")}
                            </button>
                          )
                        )}
                      </div>
                    </td>
                  </tr>
                </tbody>
              );
            })}
          </table>
        </ScrollTable>
      )}
    </div>
  );
}
