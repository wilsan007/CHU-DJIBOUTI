import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { api, ApiError, invalidFields } from "./api.ts";
import { t } from "./i18n.ts";
import { Btn, ErrorBox, Modal, Notice, ScrollTable, SearchBox, useDraft, Deceased } from "./ui.tsx";

/** Pièces communes aux dossiers de suivi (maternité, enfant, vaccination) : formulaire, tableau, annulation, courbe. */

export interface FieldSpec {
  key: string;
  type: "number" | "text" | "line" | "choice" | "bool" | "date" | "datetime" | "multi";
  /** Clé du texte affiché ; par défaut `care.<key>`. */
  label?: string;
  unit?: string;
  /** Valeur saisie × `scale` = valeur envoyée (kilogrammes saisis, grammes enregistrés). */
  scale?: number;
  options?: readonly string[];
  /** Préfixe des clés de texte des options ; par défaut `care.opt.` ; vide : l'option s'affiche telle quelle. */
  optionPrefix?: string;
  /** Nom d'une option qui vient du catalogue (service, article) et non des textes. */
  optionLabel?: (option: string) => string;
  /** Clé du texte affiché quand rien n'est choisi, si ce choix a un sens (« tous les services »). */
  emptyLabel?: string;
  /** Valeurs déjà connues, proposées pendant la frappe d'une ligne. */
  suggest?: readonly string[];
  required?: boolean;
}
export type Values = Record<string, unknown>;
export interface Person {
  id: string;
  identifier: string;
  name: string;
  birthDate: string | null;
  ageEstimated?: boolean;
  sex: string | null;
  deceasedAt?: string | null;
}
export interface CareRow {
  id: string;
  recordedByName: string | null;
  voidedAt?: string | null;
  voidReason?: string | null;
  [key: string]: unknown;
}

const DJIBOUTI = 3 * 3_600_000;
const local = (at: number): string => new Date(at + DJIBOUTI).toISOString();
/** Durée lisible d'un coup d'œil : « 45 min », puis « 2 h 05 ». */
export const duration = (minutes: number): string =>
  minutes < 60
    ? t("emer.minutes", { n: minutes })
    : t("emer.hours", { h: Math.floor(minutes / 60), m: String(minutes % 60).padStart(2, "0") });
export const todayLocal = (): string => local(Date.now()).slice(0, 10);
export const nowLocal = (): string => local(Date.now()).slice(0, 16);
export const showDate = (d: string | null | undefined): string =>
  d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : "—";
/** Naissance d'un patient. Âge déclaré : « ≈ 1986 », jamais le jour fictif qui sert aux calculs. */
export const showBirth = (p: {
  birthDate: string | null;
  ageEstimated?: boolean | undefined;
}): string =>
  p.ageEstimated && p.birthDate ? `≈ ${p.birthDate.slice(0, 4)}` : showDate(p.birthDate);
/** « 32 ans », ou « ≈ 40 ans » quand l'âge a seulement été déclaré. */
export const showAge = (
  p: { age: number | null; ageEstimated?: boolean | undefined } | null,
): string | null =>
  p === null || p.age === null
    ? null
    : `${p.ageEstimated ? "≈ " : ""}${t("patient.age", { n: p.age })}`;
export const showTime = (iso: string): string => {
  const at = local(Date.parse(iso));
  return `${showDate(at)} ${at.slice(11, 16)}`;
};
const number = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 3 });

export const fieldName = (f: FieldSpec): string =>
  `${t(f.label ?? `care.${f.key}`)}${f.unit ? ` (${f.unit})` : ""}`;
const optionName = (f: FieldSpec, o: string): string =>
  f.optionLabel
    ? f.optionLabel(o)
    : f.optionPrefix === ""
      ? o
      : t(`${f.optionPrefix ?? "care.opt."}${o}`);

/** Valeur enregistrée, en toutes lettres. */
export function showValue(f: FieldSpec, value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (f.type === "bool") return t(value ? "common.yes" : "common.no");
  if (f.type === "choice") return optionName(f, String(value));
  if (f.type === "multi") return (value as string[]).map((o) => optionName(f, o)).join(", ");
  if (f.type === "date") return showDate(String(value));
  if (f.type === "datetime") return showTime(String(value));
  if (f.type === "number") return number.format(Number(value) / (f.scale ?? 1));
  return String(value);
}

/** Saisie → valeur envoyée. Un nombre illisible part tel quel : l'API désigne alors le champ à corriger. */
function toSend(f: FieldSpec, raw: unknown): unknown {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (f.type === "multi") return (raw as string[]).length > 0 ? raw : undefined;
  if (f.type === "bool") return raw === "true";
  if (f.type === "datetime") return `${String(raw)}:00+03:00`;
  if (f.type === "number") {
    const n = Number(String(raw).trim().replace(",", "."));
    return Number.isFinite(n) ? Math.round(n * (f.scale ?? 1) * 1000) / 1000 : String(raw);
  }
  return String(raw).trim() || undefined;
}
/** Valeur enregistrée → saisie, pour modifier une fiche. */
export const toInput = (f: FieldSpec, value: unknown): unknown =>
  value === null || value === undefined
    ? undefined
    : f.type === "number"
      ? String(Number(value) / (f.scale ?? 1)).replace(".", ",")
      : f.type === "bool"
        ? String(value)
        : value;
export const inputs = (fields: readonly FieldSpec[], row: Values): Values =>
  Object.fromEntries(fields.map((f) => [f.key, toInput(f, row[f.key])]));
export const sendValues = (fields: readonly FieldSpec[], values: Values): Values =>
  Object.fromEntries(
    fields.flatMap((f) => {
      const v = toSend(f, values[f.key]);
      return v === undefined ? [] : [[f.key, v]];
    }),
  );

export function Fields({
  fields,
  values,
  onChange,
  wrong = {},
  path = "",
}: {
  fields: readonly FieldSpec[];
  values: Values;
  onChange: (v: Values) => void;
  wrong?: Record<string, string>;
  /** Chemin de ces champs dans la demande envoyée (« newborns.0. »). */
  path?: string;
}): ReactNode {
  const set = (key: string, v: unknown): void => onChange({ ...values, [key]: v });
  const listId = useId();
  return (
    <div className="care-fields">
      {fields.map((f) => {
        const name = `${fieldName(f)}${f.required ? " *" : ""}`;
        const error = wrong[`${path}${f.key}`];
        const value = values[f.key];
        const common = {
          "data-field": f.key,
          "aria-invalid": error ? (true as const) : undefined,
        };
        if (f.type === "multi") {
          const picked = (value as string[] | undefined) ?? [];
          return (
            <fieldset key={f.key} className="multi wide">
              <legend>{name}</legend>
              <ul className="checks two">
                {f.options?.map((o) => (
                  <li key={o}>
                    <label>
                      <input
                        type="checkbox"
                        value={o}
                        checked={picked.includes(o)}
                        onChange={(e) =>
                          set(
                            f.key,
                            e.target.checked ? [...picked, o] : picked.filter((x) => x !== o),
                          )
                        }
                      />
                      {optionName(f, o)}
                    </label>
                  </li>
                ))}
              </ul>
              {error && <small className="field-error">{error}</small>}
            </fieldset>
          );
        }
        const text = String(value ?? "");
        return (
          <label key={f.key} className={f.type === "text" ? "wide" : undefined}>
            {name}
            {f.type === "choice" || f.type === "bool" ? (
              <select {...common} value={text} onChange={(e) => set(f.key, e.target.value)}>
                <option value="">{t(f.emptyLabel ?? "forms.unanswered")}</option>
                {(f.type === "bool" ? ["true", "false"] : (f.options ?? [])).map((o) => (
                  <option key={o} value={o}>
                    {f.type === "bool"
                      ? t(o === "true" ? "common.yes" : "common.no")
                      : optionName(f, o)}
                  </option>
                ))}
              </select>
            ) : f.type === "text" ? (
              <textarea
                {...common}
                rows={2}
                value={text}
                onChange={(e) => set(f.key, e.target.value)}
              />
            ) : (
              <input
                {...common}
                type={
                  f.type === "date" ? "date" : f.type === "datetime" ? "datetime-local" : "text"
                }
                inputMode={f.type === "number" ? "decimal" : undefined}
                list={f.suggest ? `${listId}-${f.key}` : undefined}
                value={text}
                onChange={(e) => set(f.key, e.target.value)}
              />
            )}
            {f.suggest && (
              <datalist id={`${listId}-${f.key}`}>
                {f.suggest.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            )}
            {error && <small className="field-error">{error}</small>}
          </label>
        );
      })}
    </div>
  );
}

/** Formulaire d'un relevé : la saisie survit à un changement d'écran, l'erreur s'affiche près du champ. */
export function RecordForm({
  draftKey,
  fields,
  initial,
  submit,
  onSubmit,
  always = false,
}: {
  draftKey: string;
  fields: readonly FieldSpec[];
  initial: () => Values;
  submit: string;
  /** Renvoie le message de réussite, ou null si la personne a renoncé (la saisie est alors gardée). */
  onSubmit: (values: Values) => Promise<string | null>;
  /** Les valeurs proposées suffisent (dose faite aujourd'hui) : pas besoin de changer un champ pour enregistrer. */
  always?: boolean;
}): ReactNode {
  const [draft, setDraft] = useDraft<Values>(draftKey);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  // Vidé après un enregistrement : le formulaire repart alors des valeurs relues, pas de celles d'avant.
  const first = useRef<Values | null>(null);
  const values = draft ?? (first.current ??= initial());
  const missing = fields.some((f) => f.required && toSend(f, values[f.key]) === undefined);
  const save = async (): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      const done = await onSubmit(sendValues(fields, values));
      if (done === null) return;
      setDraft(null);
      first.current = null;
      setNotice(done);
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="form" data-record-form={draftKey.split(":")[0]}>
      <Fields fields={fields} values={values} onChange={setDraft} wrong={invalidFields(error)} />
      <ErrorBox error={error} />
      <Notice>{notice}</Notice>
      <div className="actions">
        <Btn
          className="primary"
          why={
            missing ? t("why.fields") : draft === null && !always ? t("why.nothingChanged") : null
          }
          onClick={() => void save()}
        >
          {submit}
        </Btn>
      </div>
    </div>
  );
}

/** Relevés déjà enregistrés. Un relevé annulé reste affiché, barré, avec son motif. */
export function RecordTable({
  rows,
  fields,
  onVoid,
  extra,
}: {
  rows: readonly CareRow[];
  fields: readonly FieldSpec[];
  onVoid?: (id: string) => void;
  extra?: { head: string; cell: (row: CareRow) => ReactNode };
}): ReactNode {
  // Une colonne toujours vide n'apprend rien et élargit le tableau.
  const shown = fields.filter((f) =>
    rows.some((r) => r[f.key] !== null && r[f.key] !== undefined && r[f.key] !== ""),
  );
  if (rows.length === 0) return <p className="muted">{t("care.empty")}</p>;
  return (
    <ScrollTable>
      <table className="table">
        <thead>
          <tr>
            {shown.map((f) => (
              <th key={f.key}>{fieldName(f)}</th>
            ))}
            {extra && <th>{extra.head}</th>}
            <th>{t("care.by")}</th>
            {onVoid && <th>{t("care.action")}</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className={r.voidedAt ? "voided" : undefined} data-row={r.id}>
              {shown.map((f) => (
                <td key={f.key}>{showValue(f, r[f.key])}</td>
              ))}
              {extra && <td>{extra.cell(r)}</td>}
              <td>
                {r.recordedByName ?? "—"}
                {r.voidedAt && (
                  <span className="void-reason">
                    {t("care.voided", { why: r.voidReason ?? "" })}
                  </span>
                )}
              </td>
              {onVoid && (
                <td>
                  {!r.voidedAt && (
                    <button className="ghost" onClick={() => onVoid(r.id)}>
                      {t("care.void")}
                    </button>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollTable>
  );
}

/** Annulation d'une ligne fausse : le motif est obligatoire et reste visible. */
export function VoidDialog({
  path,
  title = t("care.void.title"),
  help = t("care.void.help"),
  action = t("care.void"),
  onClose,
  onDone,
}: {
  /** Adresse d'annulation ; null : boîte fermée. */
  path: string | null;
  title?: string;
  help?: string;
  action?: string;
  onClose: () => void;
  onDone: () => Promise<void>;
}): ReactNode {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    setReason("");
    setError(null);
  }, [path]);
  if (!path) return null;
  const go = async (): Promise<void> => {
    setError(null);
    try {
      await api(path, { method: "POST", body: { reason: reason.trim() } });
      onClose();
      await onDone();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <Modal title={title} describe={help} onClose={onClose}>
      <div className="form">
        <label>
          {t("common.reason")}
          <input data-autofocus value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        <ErrorBox error={error} />
        <div className="actions end">
          <button onClick={onClose}>{t("common.cancel")}</button>
          <Btn
            className="primary danger"
            why={reason.trim().length < 5 ? t("why.reason", { n: 5 }) : null}
            onClick={() => void go()}
          >
            {action}
          </Btn>
        </div>
      </div>
    </Modal>
  );
}

interface Hit {
  id: string;
  identifier: string;
  givenName: string | null;
  familyName: string | null;
  birthDate: string | null;
  ageEstimated?: boolean;
  deceasedAt?: string | null;
}
export function PatientSearch({
  label,
  living = false,
  onPick,
}: {
  label: string;
  /** Pour un nouvel acte : un patient décédé est montré mais ne se choisit pas, et le bouton dit pourquoi. */
  living?: boolean;
  onPick: (id: string, name: string) => void;
}): ReactNode {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    setHits(null);
    if (q.trim().length < 2) return undefined;
    let stale = false;
    const timer = setTimeout(() => {
      api<{ results: Hit[] }>(`/api/patients?q=${encodeURIComponent(q.trim())}`)
        .then((r) => {
          if (stale) return;
          setError(null);
          setHits(r.results);
        })
        .catch((e: unknown) => !stale && setError(e));
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [q]);
  return (
    <div data-patient-search>
      <SearchBox aria-label={label} value={q} onChange={(e) => setQ(e.target.value)} />
      <ErrorBox error={error} />
      {hits?.length === 0 && <p className="muted">{t("common.noMatch", { q: q.trim() })}</p>}
      <ul className="list">
        {hits?.map((p) => (
          <li key={p.id}>
            <Btn
              className="row"
              why={living && p.deceasedAt ? t("why.deceased") : null}
              onClick={() => {
                setQ("");
                onPick(p.id, [p.givenName, p.familyName].filter(Boolean).join(" ") || p.identifier);
              }}
            >
              <strong>
                {[p.givenName, p.familyName].filter(Boolean).join(" ") || p.identifier}
              </strong>{" "}
              <span className="muted">
                {p.identifier} · {showBirth(p)}
              </span>{" "}
              <Deceased at={p.deceasedAt} />
            </Btn>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Refus « à confirmer » (409) : codes des avertissements à montrer ; null pour toute autre erreur. */
export const warningsOf = (e: unknown, code: string, key: string): string[] | null =>
  e instanceof ApiError && e.code === code
    ? (((e.details as Record<string, unknown> | undefined)?.[key] as string[] | undefined) ?? [])
    : null;

export interface CurvePoint {
  x: number;
  low: number;
  median: number;
  high: number;
}
const round = (v: number): string => number.format(Math.round(v * 10) / 10);
const niceStep = (span: number): number => {
  const raw = span / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  return ([1, 2, 5, 10].find((n) => n * pow >= raw) ?? 10) * pow;
};

/**
 * Mesures dans le temps (croissance, travail). Les valeurs exactes sont aussi dans le tableau sous la courbe. Les courbes
 * de référence ne s'affichent que si le CHU les a importées : le logiciel n'en contient aucune.
 */
export function MeasureChart({
  title,
  points,
  curve = [],
  xLabel,
  format,
}: {
  title: string;
  points: { x: number; y: number }[];
  curve?: CurvePoint[];
  xLabel: string;
  format: (v: number) => string;
}): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(340);
  useEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const watch = new ResizeObserver(() => setWidth(Math.max(220, el.clientWidth)));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const last = points.at(-1);
  if (!last) return null;
  const H = 180;
  const left = 40;
  const right = 14;
  const x1 = Math.max(1, ...points.map((p) => p.x)) * 1.05;
  const near = curve.filter((c) => c.x <= x1);
  const ys = [...points.map((p) => p.y), ...near.flatMap((c) => [c.low, c.high])];
  const step = niceStep(Math.max(1, Math.max(...ys) - Math.min(...ys)));
  const lo = Math.max(0, Math.floor(Math.min(...ys) / step - 0.2) * step);
  const hi = Math.ceil(Math.max(...ys) / step + 0.2) * step;
  const px = (v: number): number => left + (v / x1) * (width - left - right);
  const py = (v: number): number => 8 + (1 - (v - lo) / (hi - lo)) * (H - 16);
  const line = (list: { x: number; y: number }[]): string =>
    list.map((p, i) => `${i ? "L" : "M"}${px(p.x).toFixed(1)} ${py(p.y).toFixed(1)}`).join("");
  const xStep = niceStep(x1);
  return (
    <figure className="trend measure" data-chart>
      <figcaption>
        <h3>{title}</h3>
        <p className="trend-value">{format(last.y)}</p>
      </figcaption>
      <div ref={box} className="trend-plot">
        <svg
          width={width}
          height={H + 34}
          role="img"
          aria-label={t("chart.label", { title, value: format(last.y) })}
        >
          {Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, i) => lo + i * step).map(
            (v) => (
              <g key={v}>
                <line className="grid-line" x1={left} x2={width - right} y1={py(v)} y2={py(v)} />
                <text x={left - 6} y={py(v) + 4} textAnchor="end">
                  {round(v)}
                </text>
              </g>
            ),
          )}
          {Array.from({ length: Math.floor(x1 / xStep) + 1 }, (_, i) => i * xStep).map((v) => (
            <text key={v} x={px(v)} y={H + 10} textAnchor="middle">
              {round(v)}
            </text>
          ))}
          <text x={width - right} y={H + 28} textAnchor="end">
            {xLabel}
          </text>
          {(["low", "median", "high"] as const).map((k) => (
            <path
              key={k}
              className={`reference ${k}`}
              d={line(near.map((c) => ({ x: c.x, y: c[k] })))}
            />
          ))}
          <path className="stroke" d={line(points)} />
          {points.map((p, i) => (
            <circle key={i} className="dot" cx={px(p.x)} cy={py(p.y)} r="4" />
          ))}
        </svg>
      </div>
    </figure>
  );
}
