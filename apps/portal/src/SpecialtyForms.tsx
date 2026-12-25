import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, can, invalidFields } from "./api.ts";
import { label, t } from "./i18n.ts";
import { Btn, Callout, ErrorBox, Notice, useDraft, useLive } from "./ui.tsx";

interface Option {
  code: string;
  fr: string;
  ar: string;
}
interface Field {
  code: string;
  type: "number" | "text" | "choice" | "multi" | "bool" | "date" | "teeth";
  fr: string;
  ar: string;
  unit?: string;
  min?: number;
  max?: number;
  options?: Option[];
  sides?: boolean;
  required?: boolean;
}
interface Form {
  version: number;
  validated: boolean;
  definition: {
    code: string;
    fr: string;
    ar: string;
    sections: { fr: string; ar: string; fields: Field[] }[];
  };
  record: {
    id: string;
    revision: number;
    answers: Record<string, unknown>;
    recordedBy: { name: string | null };
    recordedAt: string;
  } | null;
}
type Values = Record<string, unknown>;

const SIDES = ["right", "left"] as const;
const QUADRANTS = [
  [1, 2],
  [4, 3],
  [5, 6],
  [8, 7],
] as const;
/** Dents d'une demi-mâchoire, dans l'ordre où le praticien les voit (droite du patient à gauche de l'écran). */
const half = (quadrant: number): string[] => {
  const n = quadrant <= 4 ? 8 : 5;
  const teeth = Array.from({ length: n }, (_, i) => `${quadrant}${i + 1}`);
  return [1, 4, 5, 8].includes(quadrant) ? teeth.reverse() : teeth;
};

const isMap = (v: unknown): v is Values => typeof v === "object" && v !== null && !Array.isArray(v);

/** Un nombre est tapé comme du texte (virgule admise) ; il ne devient un nombre qu'à l'envoi. */
const toSend = (field: Field, value: unknown): unknown => {
  if (field.sides && isMap(value))
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, toSend({ ...field, sides: false }, v)]),
    );
  if (field.type !== "number" || typeof value !== "string") return value;
  const typed = value.trim().replace(",", ".");
  if (typed === "") return null;
  return Number.isFinite(Number(typed)) ? Number(typed) : typed;
};

const when = (iso: string): string =>
  new Date(iso).toLocaleString("fr-FR", { timeZone: "Africa/Djibouti" });

/**
 * Examens spécialisés d'une consultation ou d'un acte technique. Les champs viennent du catalogue des formulaires : ce
 * composant ne connaît aucune spécialité.
 */
export function SpecialtyForms({
  path,
  onUnsaved,
}: {
  /** `/api/consultations/<id>` ou `/api/department-tickets/<id>` */
  path: string;
  onUnsaved?: (unsaved: boolean) => void;
}): ReactNode {
  const live = useLive(
    useCallback(() => api<{ open: boolean; forms: Form[] }>(`${path}/forms`), [path]),
  );
  const [unsaved, setUnsaved] = useState<ReadonlySet<string>>(new Set());
  const mark = useCallback((code: string, dirty: boolean) => {
    setUnsaved((old) => {
      if (old.has(code) === dirty) return old;
      const next = new Set(old);
      if (dirty) next.add(code);
      else next.delete(code);
      return next;
    });
  }, []);
  const any = unsaved.size > 0;
  useEffect(() => onUnsaved?.(any), [any, onUnsaved]);

  if (!live.data) return <ErrorBox error={live.error} />;
  return (
    <>
      <ErrorBox error={live.error} />
      {live.data.forms.map((f) => (
        <OneForm
          key={f.definition.code}
          form={f}
          path={path}
          disabled={!live.data?.open || !can("clinical:write")}
          onDirty={mark}
          onSaved={live.reload}
        />
      ))}
    </>
  );
}

function OneForm({
  form,
  path,
  disabled,
  onDirty,
  onSaved,
}: {
  form: Form;
  path: string;
  disabled: boolean;
  onDirty: (code: string, dirty: boolean) => void;
  onSaved: () => Promise<void>;
}): ReactNode {
  const { definition, record } = form;
  const [draft, setDraft] = useDraft<{ base: number; values: Values }>(
    `form:${path}:${definition.code}`,
  );
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const values = draft?.values ?? record?.answers ?? {};
  const dirty = draft !== null && !disabled;
  useEffect(() => {
    onDirty(definition.code, dirty);
    return () => onDirty(definition.code, false);
  }, [definition.code, dirty, onDirty]);
  const wrong = invalidFields(error);

  const set = (code: string, value: unknown): void =>
    setDraft({
      base: draft?.base ?? record?.revision ?? 0,
      values: { ...values, [code]: value },
    });
  const save = async (): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      const fields = definition.sections.flatMap((s) => s.fields);
      await api(`${path}/forms/${definition.code}`, {
        method: "POST",
        body: {
          expectedRevision: draft?.base ?? record?.revision ?? 0,
          answers: Object.fromEntries(
            fields
              .filter((f) => values[f.code] !== undefined)
              .map((f) => [f.code, toSend(f, values[f.code])]),
          ),
        },
      });
      setDraft(null);
      setNotice(t("forms.saved"));
      await onSaved();
    } catch (e) {
      setError(e);
    }
  };

  return (
    <section className="specialty" data-form={definition.code}>
      <h4>{label(definition.fr, definition.ar)}</h4>
      {!form.validated && !disabled && <Callout tone="warn">{t("forms.notValidated")}</Callout>}
      {definition.sections.map((s) => (
        <fieldset key={s.fr} disabled={disabled}>
          <legend>{label(s.fr, s.ar)}</legend>
          <div className="specialty-fields">
            {s.fields.map((f) => (
              <FieldInput
                key={f.code}
                field={f}
                value={values[f.code]}
                wrong={wrong}
                onChange={(v) => set(f.code, v)}
              />
            ))}
          </div>
        </fieldset>
      ))}
      <ErrorBox error={error} />
      <Notice>{notice}</Notice>
      {record && (
        <p className="muted">
          {t("forms.recorded", {
            name: record.recordedBy.name ?? "—",
            at: when(record.recordedAt),
            n: record.revision,
          })}
        </p>
      )}
      {!disabled && (
        <div className="actions">
          <Btn
            className={draft ? "primary" : ""}
            why={draft ? null : t("why.nothingChanged")}
            onClick={() => void save()}
          >
            {t("forms.save")}
          </Btn>
          {draft && <span className="unsaved">{t("consult.unsaved")}</span>}
        </div>
      )}
    </section>
  );
}

function FieldInput({
  field,
  value,
  wrong,
  onChange,
}: {
  field: Field;
  value: unknown;
  wrong: Record<string, string>;
  onChange: (v: unknown) => void;
}): ReactNode {
  const name = `${label(field.fr, field.ar)}${field.unit ? ` (${field.unit})` : ""}${field.required ? " *" : ""}`;
  if (field.type === "teeth")
    return <Teeth field={field} name={name} value={value} onChange={onChange} />;
  if (!field.sides)
    return (
      <Single
        field={field}
        name={name}
        value={value}
        error={wrong[field.code]}
        onChange={onChange}
      />
    );
  const sides = isMap(value) ? value : {};
  return (
    <div className="sides" role="group" aria-label={name}>
      <span className="sides-name">{name}</span>
      {SIDES.map((side) => (
        <Single
          key={side}
          field={field}
          name={t(`forms.${side}`)}
          value={sides[side]}
          error={wrong[`${field.code}.${side}`]}
          onChange={(v) => onChange({ ...sides, [side]: v })}
        />
      ))}
    </div>
  );
}

function Single({
  field,
  name,
  value,
  error,
  onChange,
}: {
  field: Field;
  name: string;
  value: unknown;
  error: string | undefined;
  onChange: (v: unknown) => void;
}): ReactNode {
  const invalid = { "aria-invalid": error ? true : undefined };
  const options = field.options ?? [];
  let input: ReactNode;
  switch (field.type) {
    case "text":
      input = (
        <textarea
          rows={2}
          value={String(value ?? "")}
          onChange={(e) => onChange(e.target.value)}
          {...invalid}
        />
      );
      break;
    case "bool":
      input = (
        <select
          value={value === undefined || value === null ? "" : String(value)}
          onChange={(e) => onChange(e.target.value === "" ? null : e.target.value === "true")}
          {...invalid}
        >
          <option value="">{t("forms.unanswered")}</option>
          <option value="true">{t("common.yes")}</option>
          <option value="false">{t("common.no")}</option>
        </select>
      );
      break;
    case "choice":
      input = (
        <select
          value={String(value ?? "")}
          onChange={(e) => onChange(e.target.value || null)}
          {...invalid}
        >
          <option value="">{t("forms.unanswered")}</option>
          {options.map((o) => (
            <option key={o.code} value={o.code}>
              {label(o.fr, o.ar)}
            </option>
          ))}
        </select>
      );
      break;
    case "multi": {
      const picked = Array.isArray(value) ? (value as string[]) : [];
      return (
        <fieldset className="multi">
          <legend>{name}</legend>
          <ul className="checks two">
            {options.map((o) => (
              <li key={o.code}>
                <label>
                  <input
                    type="checkbox"
                    checked={picked.includes(o.code)}
                    onChange={(e) =>
                      onChange(
                        e.target.checked ? [...picked, o.code] : picked.filter((c) => c !== o.code),
                      )
                    }
                  />
                  <span>{label(o.fr, o.ar)}</span>
                </label>
              </li>
            ))}
          </ul>
          {error && <small className="field-error">{error}</small>}
        </fieldset>
      );
    }
    default:
      input = (
        <input
          type={field.type === "date" ? "date" : "text"}
          inputMode={field.type === "number" ? "decimal" : undefined}
          value={String(value ?? "")}
          onChange={(e) => onChange(e.target.value)}
          {...invalid}
        />
      );
  }
  return (
    <label className={field.type === "text" ? "wide" : undefined}>
      {name}
      {input}
      {field.type === "number" && field.min !== undefined && field.max !== undefined && (
        <small className="muted">{t("forms.bounds", { min: field.min, max: field.max })}</small>
      )}
      {error && <small className="field-error">{error}</small>}
    </label>
  );
}

/** Schéma dentaire : on choisit un état, puis on touche les dents. Toujours de gauche à droite, même en arabe. */
function Teeth({
  field,
  name,
  value,
  onChange,
}: {
  field: Field;
  name: string;
  value: unknown;
  onChange: (v: unknown) => void;
}): ReactNode {
  const options = field.options ?? [];
  const [state, setState] = useState(options[0]?.code ?? "");
  const teeth = (isMap(value) ? value : {}) as Record<string, string[]>;
  const nameOf = (code: string): string => {
    const o = options.find((x) => x.code === code);
    return o ? label(o.fr, o.ar) : code;
  };
  const toggle = (tooth: string): void => {
    const states = teeth[tooth] ?? [];
    const next = states.includes(state) ? states.filter((s) => s !== state) : [...states, state];
    const rest = Object.fromEntries(Object.entries(teeth).filter(([k]) => k !== tooth));
    onChange(next.length > 0 ? { ...rest, [tooth]: next } : rest);
  };
  return (
    <div className="teeth" role="group" aria-label={name}>
      <label>
        {name}
        <select value={state} onChange={(e) => setState(e.target.value)} data-tooth-state>
          {options.map((o) => (
            <option key={o.code} value={o.code}>
              {label(o.fr, o.ar)}
            </option>
          ))}
        </select>
      </label>
      <p className="muted">{t("forms.teethHint")}</p>
      <div className="scroll" tabIndex={0} role="region" aria-label={name}>
        <div className="jaw" dir="ltr">
          {QUADRANTS.map((row) => (
            <div key={row[0]} className="jaw-row">
              {row.map((q) => (
                <div key={q} className="jaw-half">
                  {half(q).map((tooth) => {
                    const states = teeth[tooth] ?? [];
                    return (
                      <button
                        key={tooth}
                        type="button"
                        className="tooth"
                        data-tooth={tooth}
                        aria-pressed={states.length > 0}
                        aria-label={[tooth, ...states.map(nameOf)].join(", ")}
                        title={states.map(nameOf).join(", ")}
                        onClick={() => toggle(tooth)}
                      >
                        {tooth}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
      {Object.keys(teeth).length > 0 && (
        <ul className="plain">
          {Object.entries(teeth).map(([tooth, states]) => (
            <li key={tooth}>
              <strong className="code">{tooth}</strong> {states.map(nameOf).join(", ")}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface Filled {
  id: string;
  subject: "consultation" | "ticket";
  titleFr: string;
  titleAr: string;
  recordedAt: string;
  recordedByName: string | null;
  lines: { labelFr: string; labelAr: string; valueFr: string; valueAr: string }[];
}

export async function printRecord(id: string): Promise<void> {
  const { html } = await api<{ html: string }>(`/api/specialty-records/${id}/print`);
  window.open(URL.createObjectURL(new Blob([html], { type: "text/html" })), "_blank");
}

/** Examens et actes spécialisés déjà faits, tous services confondus : le médecin les relit sans changer d'écran. */
export function SpecialtyHistory({ patientId }: { patientId: string }): ReactNode {
  const [failure, setFailure] = useState<unknown>(null);
  const live = useLive(
    useCallback(
      async () =>
        (await api<{ records: Filled[] }>(`/api/patients/${patientId}/specialty-records`)).records,
      [patientId],
    ),
  );
  const list = live.data ?? [];
  if (list.length === 0) return <ErrorBox error={live.error} />;
  return (
    <div className="block" data-specialty-history>
      <h3>{t("forms.history")}</h3>
      <ErrorBox error={failure ?? live.error} />
      {list.map((r) => (
        <details key={r.id}>
          <summary>
            {label(r.titleFr, r.titleAr)}{" "}
            <span className="muted">
              {when(r.recordedAt)} · {r.recordedByName ?? "—"}
            </span>
          </summary>
          <dl className="answers">
            {r.lines.map((l) => (
              <div key={l.labelFr}>
                <dt>{label(l.labelFr, l.labelAr)}</dt>
                <dd>{label(l.valueFr, l.valueAr)}</dd>
              </div>
            ))}
          </dl>
          <button className="ghost" onClick={() => void printRecord(r.id).catch(setFailure)}>
            {t("forms.print")}
          </button>
        </details>
      ))}
    </div>
  );
}
