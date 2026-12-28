import { useCallback, useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { RecordForm, inputs, showDate, type FieldSpec, type Values } from "../care.tsx";
import { SECTIONS, withUnit, type IcuItem, type IcuSettings as Settings } from "../icu.tsx";
import { t } from "../i18n.ts";
import { Callout, ErrorBox, Notice, Skeleton, useLive } from "../ui.tsx";

const LABELS: FieldSpec[] = [
  { key: "labelFr", label: "icuset.labelFr", type: "line", required: true },
  { key: "labelAr", label: "icuset.labelAr", type: "line", required: true },
];
const BOUNDS: FieldSpec[] = [
  { key: "hardMin", label: "limset.hardMin", type: "number" },
  { key: "warnMin", label: "limset.warnMin", type: "number" },
  { key: "warnMax", label: "limset.warnMax", type: "number" },
  { key: "hardMax", label: "limset.hardMax", type: "number" },
  { key: "validatedBy", label: "vset.by", type: "line" },
  { key: "validatedOn", label: "vset.on", type: "date" },
];
const VALIDATION: FieldSpec[] = [
  {
    key: "dayStartHour",
    label: "icuset.dayStart",
    type: "choice",
    options: Array.from({ length: 24 }, (_, h) => String(h)),
    optionLabel: (h) => `${h.padStart(2, "0")}:00`,
    required: true,
  },
  { key: "validatedBy", label: "vset.by", type: "line", required: true },
  { key: "validatedOn", label: "vset.on", type: "date", required: true },
];
/** Seule une mesure chiffrée a des bornes. */
const fieldsOf = (i: IcuItem): FieldSpec[] =>
  i.valueType === "number" && ["ventilation", "monitoring", "score"].includes(i.section)
    ? [...LABELS, ...BOUNDS]
    : LABELS;

/** Liste de surveillance de la réanimation : des noms à valider, aucune borne ni aucun score livrés (D-10). */
export function IcuSettings(): ReactNode {
  const live = useLive(
    useCallback(() => api<{ settings: Settings; items: IcuItem[] }>("/api/catalog/icu"), []),
    60_000,
  );
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const data = live.data;
  if (!data) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={6} />;
  const s = data.settings;
  const put = async (i: IcuItem, body: Values): Promise<void> => {
    await api(`/api/catalog/icu/items/${i.code}`, { method: "PUT", body });
    await live.reload();
  };
  const toggle = async (i: IcuItem): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      const { labelFr, labelAr, validatedBy, validatedOn, hardMin, warnMin, warnMax, hardMax } = i;
      const kept = {
        labelFr,
        labelAr,
        validatedBy,
        validatedOn,
        hardMin,
        warnMin,
        warnMax,
        hardMax,
      };
      await put(i, {
        ...Object.fromEntries(Object.entries(kept).filter(([, v]) => v !== null)),
        active: !i.active,
      });
      setNotice(t("cat.saved"));
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="stack" data-icu-settings>
      <Callout tone="warn">{t("icuset.warning")}</Callout>
      <ErrorBox error={error ?? live.error} />
      <Notice>{notice}</Notice>
      <div className="card" data-icu-validation={s.validated}>
        <h2>{t("icuset.validation")}</h2>
        <p>
          {s.validated ? (
            <span className="flag ok">
              {t("eset.validated", { by: s.validatedBy ?? "—", on: showDate(s.validatedOn) })}
            </span>
          ) : (
            <span className="flag abnormal">{t("icuset.toValidate")}</span>
          )}
        </p>
        <p className="muted">{t("icuset.validation.help")}</p>
        <RecordForm
          // La liste a changé : la personne relit avant de signer.
          key={s.version}
          draftKey={`icu-settings:${s.version}`}
          fields={VALIDATION}
          initial={() => ({
            ...inputs(VALIDATION, s as unknown as Values),
            dayStartHour: String(s.dayStartHour),
          })}
          submit={t("icuset.validate")}
          onSubmit={async (v) => {
            await api("/api/catalog/icu/settings", {
              method: "PUT",
              body: { ...v, dayStartHour: Number(v.dayStartHour), version: s.version },
            });
            setNotice(t("icuset.validatedNow"));
            await live.reload();
            return t("icuset.validatedNow");
          }}
        />
      </div>
      <details className="setting" data-new-icu-item>
        <summary>{t("icuset.new")}</summary>
        <RecordForm
          draftKey="icu-item:new"
          fields={[
            { key: "code", label: "cat.code", type: "line", required: true },
            {
              key: "section",
              label: "icuset.section",
              type: "choice",
              options: SECTIONS,
              optionPrefix: "icu.group.",
              emptyLabel: "plan.choose",
              required: true,
            },
            ...LABELS,
            {
              key: "valueType",
              label: "icuset.type",
              type: "choice",
              options: ["number", "text"],
              optionPrefix: "icuset.type.",
              emptyLabel: "icuset.type.number",
            },
            { key: "unit", label: "icuset.unit", type: "line" },
            ...BOUNDS,
          ]}
          initial={() => ({})}
          submit={t("icuset.create")}
          onSubmit={async (v) => {
            await api("/api/catalog/icu/items", {
              method: "POST",
              body: { ...v, code: String(v.code).toUpperCase() },
            });
            await live.reload();
            return t("cat.saved");
          }}
        />
      </details>
      {SECTIONS.map((section) => {
        const list = data.items.filter((i) => i.section === section);
        return (
          <div key={section} className="card" data-icu-section={section}>
            <h2>{t(`icu.group.${section}`)}</h2>
            {list.length === 0 && (
              <p className="muted">{t(section === "score" ? "icuset.noScore" : "care.empty")}</p>
            )}
            {list.map((i) => {
              const fields = fieldsOf(i);
              return (
                <details key={i.code} className="setting" data-icu-item={i.code}>
                  <summary>
                    <strong>{withUnit(i)}</strong> <span className="muted">{i.code}</span>{" "}
                    {!i.active && <span className="flag">{t("cat.inactive")}</span>}
                    {i.validatedBy && (
                      <span className="muted">
                        {t("eset.validated", { by: i.validatedBy, on: showDate(i.validatedOn) })}
                      </span>
                    )}
                  </summary>
                  <RecordForm
                    draftKey={`icu-item:${i.code}`}
                    fields={fields}
                    initial={() => inputs(fields, i as unknown as Values)}
                    submit={t("common.save")}
                    onSubmit={async (v) => {
                      await put(i, v);
                      return t("cat.saved");
                    }}
                  />
                  <button onClick={() => void toggle(i)}>
                    {t(i.active ? "cat.deactivate" : "cat.activate")}
                  </button>
                </details>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
