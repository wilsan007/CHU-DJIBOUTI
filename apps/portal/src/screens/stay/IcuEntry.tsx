import { useState, type ReactNode } from "react";
import { api, ApiError } from "../../api.ts";
import { showDate } from "../../care.tsx";
import {
  itemName,
  withUnit,
  type Fluid,
  type IcuItem,
  type Measure,
  type Section,
  type Sheet,
} from "../../icu.tsx";
import { addDays, instantAt, isTime, localDay, localTime, TimeInput } from "../../inpatient.tsx";
import { t } from "../../i18n.ts";
import { Btn, ErrorBox, Notice, useDraft } from "../../ui.tsx";

/** Heure écrite → instant dans la journée affichée. Avec un début à 7 h, « 02:00 » tombe le lendemain. */
export function instantIn(sheet: Sheet, time: string): string {
  const same = instantAt(sheet.date, time);
  return Date.parse(same) >= Date.parse(sheet.from)
    ? same
    : instantAt(addDays(sheet.date, 1), time);
}
const FUTURE = 5 * 60_000;
/** Pourquoi cette heure ne convient pas ; nul si elle convient. */
function whyTime(sheet: Sheet, time: string): string | null {
  if (!time) return sheet.date === sheet.today ? null : t("icu.why.pastDay");
  if (!isTime(time)) return t("stay.nursing.why.time");
  return Date.parse(instantIn(sheet, time)) > Date.now() + FUTURE ? t("icu.why.future") : null;
}
const isNumber = (s: string): boolean =>
  s.trim() !== "" && Number.isFinite(Number(s.replace(",", ".")));
const num = (s: string): number => Number(s.replace(",", "."));
const isVolume = (s: string): boolean =>
  isNumber(s) && Number.isInteger(num(s)) && num(s) >= 0 && num(s) <= 20_000;
/** Codes à confirmer, si l'API le demande. */
const oddCodes = (e: unknown): string[] | null =>
  e instanceof ApiError && e.code === "value_needs_confirmation"
    ? (e.details as { codes: string[] }).codes
    : null;

type What = "fluids" | "measures";
const PARTS: Record<What, readonly Section[]> = {
  fluids: ["fluid_in", "fluid_out"],
  measures: ["ventilation", "monitoring", "score"],
};
interface Draft {
  values: Record<string, string>;
  time: string;
}
const EMPTY: Draft = { values: {}, time: "" };

/** Noter une heure. Chaque enregistrement s'ajoute : deux agents à la même heure gardent chacun leurs valeurs. */
export function IcuEntry({
  stayId,
  sheet,
  onVitals,
  reload,
}: {
  stayId: string;
  sheet: Sheet;
  onVitals: () => void;
  reload: () => Promise<void>;
}): ReactNode {
  const [what, setWhat] = useState<What>("fluids");
  return (
    <div className="block form" data-icu-entry>
      <h3>{t("icu.entry")}</h3>
      <fieldset className="segmented">
        <legend className="visually-hidden">{t("icu.entry")}</legend>
        {(["fluids", "measures"] as const).map((k) => (
          <label key={k}>
            <input
              type="radio"
              name="icu-entry"
              value={k}
              checked={what === k}
              onChange={() => setWhat(k)}
            />
            {t(`icu.entry.${k}`)}
          </label>
        ))}
      </fieldset>
      <EntryForm key={what} what={what} stayId={stayId} sheet={sheet} reload={reload} />
      <p className="muted">
        {t("icu.entry.vitals")}{" "}
        <button type="button" className="ghost" data-go-vitals onClick={onVitals}>
          {t("icu.entry.goVitals")}
        </button>
      </p>
    </div>
  );
}

function EntryForm({
  what,
  stayId,
  sheet,
  reload,
}: {
  what: What;
  stayId: string;
  sheet: Sheet;
  reload: () => Promise<void>;
}): ReactNode {
  // La saisie appartient à une journée : changer de jour ne la déplace pas en silence.
  const [draft, setDraft] = useDraft<Draft>(`rea:${what}:${stayId}:${sheet.date}`);
  const [odd, setOdd] = useState<string[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const d = draft ?? EMPTY;
  const set = (patch: Partial<Draft>): void => {
    setOdd([]);
    setDraft({ ...d, ...patch });
  };
  const items = sheet.items.filter((i) => i.active && PARTS[what].includes(i.section));
  const filled = items.filter((i) => (d.values[i.code] ?? "").trim() !== "");
  const text = (i: IcuItem): string => d.values[i.code] ?? "";
  const bad = filled.some((i) =>
    what === "fluids" ? !isVolume(text(i)) : i.valueType === "number" && !isNumber(text(i)),
  );
  const why =
    filled.length === 0
      ? t("icu.why.empty")
      : bad
        ? t(what === "fluids" ? "icu.why.volume" : "why.number")
        : whyTime(sheet, d.time);
  const save = async (confirm: boolean): Promise<void> => {
    setError(null);
    setNotice("");
    const observedAt = d.time ? { observedAt: instantIn(sheet, d.time) } : {};
    try {
      if (what === "fluids")
        await api(`/api/stays/${stayId}/fluids`, {
          method: "POST",
          body: {
            entries: filled.map((i) => ({ code: i.code, volumeMl: num(text(i)) })),
            ...observedAt,
          },
        });
      else
        await api(`/api/stays/${stayId}/device-settings`, {
          method: "POST",
          body: {
            values: filled.map((i) => ({
              code: i.code,
              value: i.valueType === "number" ? num(text(i)) : text(i).trim(),
            })),
            ...observedAt,
            confirm,
          },
        });
      setOdd([]);
      setDraft(null);
      await reload();
      setNotice(t("stay.nursing.saved"));
    } catch (e) {
      setOdd(oddCodes(e) ?? []);
      setError(e);
    }
  };
  const at = d.time && isTime(d.time) ? instantIn(sheet, d.time) : null;
  return (
    <>
      {PARTS[what].map((section) => {
        const list = items.filter((i) => i.section === section);
        if (list.length === 0)
          return section === "score" ? (
            <p key={section} className="muted" data-no-score>
              {t("icu.noScore")}
            </p>
          ) : null;
        return (
          <fieldset key={section} className="icu-fields">
            <legend>{t(`icu.group.${section}`)}</legend>
            <div className="care-grid vitals">
              {list.map((i) => (
                <label key={i.code}>
                  {what === "fluids" ? `${withUnit(i)} (ml)` : withUnit(i)}
                  <input
                    inputMode={i.valueType === "number" ? "decimal" : undefined}
                    maxLength={100}
                    data-icu-value={i.code}
                    value={text(i)}
                    onChange={(e) => set({ values: { ...d.values, [i.code]: e.target.value } })}
                  />
                </label>
              ))}
            </div>
          </fieldset>
        );
      })}
      <label className="narrow-field">
        {t("stay.nursing.time")}
        <TimeInput
          value={d.time}
          placeholder={sheet.date === sheet.today ? t("stay.nursing.now") : "--:--"}
          onChange={(time) => set({ time })}
        />
        {at && (
          <small className="muted">
            {t("icu.notedAt", { day: showDate(localDay(at)), time: d.time })}
          </small>
        )}
      </label>
      <ErrorBox error={error} />
      <Notice>{notice}</Notice>
      <div className="actions">
        {odd.length > 0 && !why ? (
          <button className="primary" data-confirm-icu onClick={() => void save(true)}>
            {t("stay.nursing.confirm", {
              list: odd.map((c) => itemName(sheet.items, c)).join(", "),
            })}
          </button>
        ) : (
          <Btn className="primary" data-save-icu why={why} onClick={() => void save(false)}>
            {t("common.save")}
          </Btn>
        )}
        {draft && (
          <button
            className="ghost"
            onClick={() => {
              setOdd([]);
              setError(null);
              setDraft(null);
            }}
          >
            {t("common.cancel")}
          </button>
        )}
      </div>
    </>
  );
}

interface Fix {
  value: string;
  time: string;
  code: string;
  reason: string;
}
/** Correction d'une ligne : nouvelle valeur ou nouvelle heure, ou annulation. L'ancienne reste affichée, barrée. */
export function CorrectLine({
  line,
  sheet,
  onDone,
  onClose,
}: {
  line: Fluid | Measure;
  sheet: Sheet;
  onDone: () => Promise<void>;
  onClose: () => void;
}): ReactNode {
  const fluid = "volumeMl" in line;
  const before = String(fluid ? (line.volumeMl ?? "") : (line.value ?? "")).replace(".", ",");
  const textual = !fluid && typeof line.value === "string";
  const raw = !fluid && typeof line.value === "string" ? line.value : before;
  const start: Fix = { value: raw, time: localTime(line.observedAt), code: line.code, reason: "" };
  const [draft, setDraft] = useDraft<Fix>(`rea:correction:${line.id}`);
  const [odd, setOdd] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const d = draft ?? start;
  const set = (patch: Partial<Fix>): void => {
    setOdd(false);
    setDraft({ ...d, ...patch });
  };
  const changed = {
    value: d.value.trim() !== start.value,
    time: d.time !== start.time,
    code: d.code !== start.code,
  };
  const noReason = d.reason.trim().length < 3 ? t("why.reason", { n: 3 }) : null;
  const wrong = textual
    ? d.value.trim()
      ? null
      : t("why.fields")
    : fluid
      ? isVolume(d.value)
        ? null
        : t("icu.why.volume")
      : isNumber(d.value)
        ? null
        : t("why.number");
  const why =
    wrong ??
    (changed.time ? (d.time ? whyTime(sheet, d.time) : t("stay.nursing.why.time")) : null) ??
    (changed.value || changed.time || changed.code ? null : t("why.nothingChanged")) ??
    noReason;
  const close = (): void => {
    setDraft(null);
    onClose();
  };
  const send = async (body: Record<string, unknown>): Promise<void> => {
    setError(null);
    try {
      await api(`/api/${fluid ? "fluids" : "device-settings"}/${line.id}/correct`, {
        method: "POST",
        body: { reason: d.reason.trim(), ...body },
      });
      close();
      await onDone();
    } catch (e) {
      setOdd(oddCodes(e) !== null);
      setError(e);
    }
  };
  const fix = (confirm: boolean): Promise<void> => {
    const value = textual ? d.value.trim() : num(d.value);
    return send({
      ...(changed.value ? (fluid ? { volumeMl: value } : { value }) : {}),
      ...(changed.time ? { observedAt: instantIn(sheet, d.time) } : {}),
      ...(changed.code ? { code: d.code } : {}),
      ...(fluid ? {} : { confirm }),
    });
  };
  return (
    <div className="form icu-fix" data-icu-fix>
      <div className="care-grid vitals">
        {fluid && (
          <label>
            {t("icu.fix.code")}
            <select value={d.code} onChange={(e) => set({ code: e.target.value })}>
              {sheet.items
                .filter(
                  (i) => PARTS.fluids.includes(i.section) && (i.active || i.code === start.code),
                )
                .map((i) => (
                  <option key={i.code} value={i.code}>
                    {itemName(sheet.items, i.code)}
                  </option>
                ))}
            </select>
          </label>
        )}
        <label>
          {t("icu.fix.value")}
          <input
            autoFocus
            inputMode={textual ? undefined : "decimal"}
            data-fix-value
            maxLength={100}
            value={d.value}
            onChange={(e) => set({ value: e.target.value })}
          />
        </label>
        <label>
          {t("stay.nursing.time")}
          <TimeInput value={d.time} onChange={(time) => set({ time })} />
        </label>
      </div>
      <label>
        {t("stay.correction.why")}
        <input
          data-fix-reason
          maxLength={300}
          value={d.reason}
          onChange={(e) => set({ reason: e.target.value })}
        />
      </label>
      <ErrorBox error={error} />
      <div className="actions">
        <Btn className="primary" data-save-fix why={why} onClick={() => void fix(odd)}>
          {odd
            ? t("stay.nursing.confirm", { list: itemName(sheet.items, line.code) })
            : t("icu.fix.save")}
        </Btn>
        <Btn
          className="ghost quiet-danger"
          data-cancel-line
          why={noReason}
          onClick={() => void send({ cancel: true })}
        >
          {t("icu.fix.cancel")}
        </Btn>
        <button className="ghost" onClick={close}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}
