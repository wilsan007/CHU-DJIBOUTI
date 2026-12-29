import { useCallback, useState, type ReactNode } from "react";
import { api, can } from "../../api.ts";
import { showDate } from "../../care.tsx";
import { itemName, ml, Passages, show, type Fluid, type Measure, type Sheet } from "../../icu.tsx";
import { DayPicker, localTime } from "../../inpatient.tsx";
import { t } from "../../i18n.ts";
import { Callout, ErrorBox, ScrollTable, Skeleton, Tabs, useLiveFor } from "../../ui.tsx";
import { IcuDevices } from "./IcuDevices.tsx";
import { CorrectLine, IcuEntry } from "./IcuEntry.tsx";
import { IcuGrid } from "./IcuGrid.tsx";
import { IcuHandover } from "./IcuHandover.tsx";

const VIEWS = ["sheet", "devices", "handover"] as const;

/**
 * Surveillance rapprochée sur 24 heures (P4-06). Les constantes viennent des soins infirmiers et les prises des traitements :
 * rien n'est noté deux fois. Tout l'écran se lit en un seul appel.
 */
export function Icu({
  stayId,
  open,
  me,
  onVitals,
}: {
  stayId: string;
  open: boolean;
  me: string;
  /** Ouvre les soins infirmiers, où se notent et se corrigent les constantes. */
  onVitals: () => void;
}): ReactNode {
  const [view, setView] = useState<(typeof VIEWS)[number]>("sheet");
  /** Nul : la journée en cours, même quand elle change pendant la garde. */
  const [date, setDate] = useState<string | null>(null);
  const live = useLiveFor(
    useCallback(
      () => api<Sheet>(`/api/stays/${stayId}/icu${date ? `?date=${date}` : ""}`),
      [stayId, date],
    ),
    15_000,
  );
  const sheet = live.data;
  return (
    <div className="stack" data-icu>
      {sheet && !sheet.settings.validated && (
        <div data-not-validated>
          <Callout tone="warn">{t("icu.notValidated")}</Callout>
        </div>
      )}
      <ErrorBox error={live.error} />
      {sheet && <Passages list={sheet.passages} />}
      <Tabs
        name={t("stay.tab.icu")}
        tabs={VIEWS}
        current={view}
        onPick={setView}
        label={(x) => t(`icu.view.${x}`)}
      />
      {view === "sheet" && sheet && (
        <DayPicker date={sheet.date} onChange={(d) => setDate(d === sheet.today ? null : d)} />
      )}
      {!sheet && !live.error && <Skeleton rows={8} />}
      {view === "sheet" && sheet && (
        <DaySheet
          key={sheet.date}
          stayId={stayId}
          sheet={sheet}
          act={open && can("clinical:write")}
          onVitals={onVitals}
          reload={live.reload}
        />
      )}
      {view === "devices" && sheet && (
        <IcuDevices stayId={stayId} sheet={sheet} open={open} reload={live.reload} />
      )}
      {view === "handover" && <IcuHandover stayId={stayId} open={open} me={me} />}
    </div>
  );
}

function DaySheet({
  stayId,
  sheet,
  act,
  onVitals,
  reload,
}: {
  stayId: string;
  sheet: Sheet;
  act: boolean;
  onVitals: () => void;
  reload: () => Promise<void>;
}): ReactNode {
  const [hour, setHour] = useState<number | null>(null);
  const day = sheet.balances[0];
  const running = sheet.date === sheet.today;
  return (
    <>
      <ul className="readouts" data-balance>
        {(["in", "out", "balance"] as const).map((k) => (
          <li key={k} data-readout={k}>
            <span>{t(`icu.readout.${k}`)}</span>
            <span className="reading">{ml(day?.[k] ?? null, k === "balance")}</span>
          </li>
        ))}
      </ul>
      <p className="muted">
        {t(running ? "icu.period.running" : "icu.period", {
          from: `${showDate(sheet.date)} ${localTime(sheet.from)}`,
        })}
      </p>
      <IcuGrid sheet={sheet} hour={hour} onHour={(h) => setHour(hour === h ? null : h)} />
      {hour !== null && (
        <HourDetail sheet={sheet} hour={hour} act={act} onVitals={onVitals} reload={reload} />
      )}
      {act && <IcuEntry stayId={stayId} sheet={sheet} onVitals={onVitals} reload={reload} />}
      <details data-balances>
        <summary>{t("icu.balances")}</summary>
        <ScrollTable name={t("icu.balances")}>
          <table className="table">
            <thead>
              <tr>
                <th>{t("plan.date")}</th>
                {(["in", "out", "balance"] as const).map((k) => (
                  <th key={k} className="num">
                    {t(`icu.readout.${k}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sheet.balances.map((b) => (
                <tr key={b.date} data-balance-day={b.date}>
                  <td>{showDate(b.date)}</td>
                  <td className="num">{ml(b.in)}</td>
                  <td className="num">{ml(b.out)}</td>
                  <td className="num">
                    <strong>{ml(b.balance, true)}</strong>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      </details>
    </>
  );
}

/** Tout ce qui a été noté dans l'heure, par qui, avec les anciennes valeurs barrées. */
function HourDetail({
  sheet,
  hour,
  act,
  onVitals,
  reload,
}: {
  sheet: Sheet;
  hour: number;
  act: boolean;
  onVitals: () => void;
  reload: () => Promise<void>;
}): ReactNode {
  const [fixing, setFixing] = useState<string | null>(null);
  const from = Date.parse(sheet.from) + hour * 3_600_000;
  const here = (iso: string): boolean => {
    const at = Date.parse(iso);
    return at >= from && at < from + 3_600_000;
  };
  const vitals = sheet.records.filter((r) => r.vitals.length > 0 && here(r.observedAt));
  const lines: (Fluid | Measure)[] = [...sheet.measures, ...sheet.fluids].filter((x) =>
    here(x.observedAt),
  );
  const value = (x: Fluid | Measure): string => {
    const v = "volumeMl" in x ? x.volumeMl : x.value;
    if (v === null) return t("icu.cancelled");
    const unit = "volumeMl" in x ? "ml" : x.unit;
    return typeof v === "number" ? `\u2066${show(v)}${unit ? ` ${unit}` : ""}\u2069` : v;
  };
  const by = (x: { recordedBy: { name: string | null }; correctionReason: string | null }) => (
    <small className="muted">
      {t("stay.by")} {x.recordedBy.name}
      {x.correctionReason && ` · ${t("stay.correction.shown", { reason: x.correctionReason })}`}
    </small>
  );
  return (
    <div className="block" data-hour-detail={hour}>
      <h3>
        {t("icu.detail", {
          from: localTime(new Date(from).toISOString()),
          to: localTime(new Date(from + 3_599_000).toISOString()),
        })}
      </h3>
      {vitals.length + lines.length === 0 && <p className="muted">{t("icu.detail.empty")}</p>}
      <ul className="plain">
        {vitals.map((r) => (
          <li key={r.id} className="item" data-icu-line={r.superseded ? "corrected" : "valid"}>
            <span className="grow">
              <span className={r.superseded ? "struck" : undefined}>
                <strong>{localTime(r.observedAt)}</strong>{" "}
                {r.vitals
                  .map((v) => `${t(`icu.vital.${v.kind}`)} \u2066${show(v.value)}\u2069`)
                  .join(" · ")}
              </span>
              <br />
              {by(r)}
            </span>
            {act && !r.superseded && (
              <button className="ghost" onClick={onVitals}>
                {t("icu.detail.vitals")}
              </button>
            )}
          </li>
        ))}
        {lines.map((x) => {
          const cancelled = ("volumeMl" in x ? x.volumeMl : x.value) === null;
          return (
            <li
              key={x.id}
              className="item"
              data-icu-line={x.superseded ? "corrected" : cancelled ? "cancelled" : "valid"}
              data-code={x.code}
            >
              <span className="grow">
                <span className={x.superseded ? "struck" : undefined}>
                  <strong>{localTime(x.observedAt)}</strong>{" "}
                  <bdi>{itemName(sheet.items, x.code)}</bdi> : <bdi>{value(x)}</bdi>
                </span>{" "}
                {"unusual" in x && x.unusual && (
                  <span className="flag abnormal">{t("consult.vital.unusual")}</span>
                )}
                <br />
                {by(x)}
              </span>
              {act && !x.superseded && !cancelled && fixing !== x.id && (
                <button className="ghost" data-correct-line onClick={() => setFixing(x.id)}>
                  {t("stay.correct")}
                </button>
              )}
              {fixing === x.id && !x.superseded && (
                <CorrectLine
                  line={x}
                  sheet={sheet}
                  onDone={reload}
                  onClose={() => setFixing(null)}
                />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
