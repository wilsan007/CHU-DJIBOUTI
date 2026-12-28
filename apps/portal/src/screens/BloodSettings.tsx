import { useState, type ReactNode } from "react";
import { api, invalidFields } from "../api.ts";
import {
  BloodError,
  COMPONENTS,
  GROUPS,
  OffNotice,
  groupText,
  useBloodSettings,
  type BloodSettings as Settings,
  type Product,
  type Screening,
} from "../blood.tsx";
import { Fields, inputs, sendValues, type FieldSpec, type Values } from "../care.tsx";
import { label, t } from "../i18n.ts";
import { showDay, today, useRun } from "../inpatient.tsx";
import { Btn, Callout, ErrorBox, Notice, ScrollTable, Skeleton } from "../ui.tsx";

/**
 * Réglages de la banque du sang. Aucune valeur n'est proposée : l'administrateur recopie ce que le responsable de la transfusion a
 * validé, puis met le module en service.
 */

type Run = ReturnType<typeof useRun>["run"];
const VALIDATION: FieldSpec[] = [
  { key: "validatedBy", label: "vset.by", type: "line", required: true },
  { key: "validatedOn", label: "vset.on", type: "date", required: true },
];
const RULES: FieldSpec[] = [
  { key: "crossmatchValidHours", label: "bset.crossHours", type: "number" },
  { key: "startWithinMinutes", label: "bset.start", type: "number" },
  { key: "returnWithinMinutes", label: "bset.return", type: "number" },
  {
    key: "emergencyUnknownGroup",
    label: "bset.unknownGroup",
    type: "bool",
    emptyLabel: "bset.undecided",
  },
  ...VALIDATION,
];

export function BloodSettings(): ReactNode {
  const live = useBloodSettings();
  const { error, notice, run } = useRun(live.reload);
  const s = live.data;
  if (!s) return live.error ? <ErrorBox error={live.error} /> : <Skeleton />;
  return (
    <div className="stack" data-blood-settings>
      <BloodError error={error ?? live.error} />
      <Notice>{notice}</Notice>
      <Callout tone="warn">{t("bset.warning")}</Callout>
      <Service key={String(s.enabled)} s={s} run={run} />
      <div className="card">
        <h2>{t("bset.rules")}</h2>
        <Card
          name="rules"
          fields={RULES}
          initial={{ ...s.settings }}
          run={run}
          save={(body) =>
            api("/api/blood/settings", {
              method: "PUT",
              body: {
                crossmatchValidHours: null,
                startWithinMinutes: null,
                returnWithinMinutes: null,
                emergencyUnknownGroup: null,
                ...body,
              },
            })
          }
        />
      </div>
      <div className="card">
        <h2>{t("bset.products")}</h2>
        <p className="muted">{t("bset.products.help")}</p>
        {s.products.map((p) => (
          <details key={p.code} data-product={p.code}>
            <summary>
              {label(p.labelFr, p.labelAr)} ·{" "}
              {p.shelfLifeDays === null
                ? t("bset.toValidate")
                : t("bset.days", { n: p.shelfLifeDays, by: p.validatedBy ?? "" })}
            </summary>
            <ProductForm p={p} run={run} />
          </details>
        ))}
        <details data-product="new">
          <summary>{t("bset.product.new")}</summary>
          <ProductForm key={s.products.length} p={null} run={run} />
        </details>
      </div>
      <div className="card">
        <h2>{t("bset.screening")}</h2>
        <p className="muted">{t("bset.screening.help")}</p>
        {s.screening.length === 0 && <p>{t("bset.screening.none")}</p>}
        {s.screening.map((x) => (
          <details key={x.code} data-screening={x.code}>
            <summary>
              {label(x.labelFr, x.labelAr)} ·{" "}
              {x.active
                ? t("bset.by", { by: x.validatedBy, on: showDay(x.validatedOn) })
                : t("bset.inactive")}
            </summary>
            <ScreeningForm x={x} run={run} />
          </details>
        ))}
        <details data-screening="new">
          <summary>{t("bset.screening.new")}</summary>
          <ScreeningForm key={s.screening.length} x={null} run={run} />
        </details>
      </div>
      {(["plasma", "platelets"] as const).map((c) => (
        <Compatibility key={`${c}${JSON.stringify(s.compatibility[c])}`} s={s} c={c} run={run} />
      ))}
    </div>
  );
}

function Card({
  name,
  fields,
  initial,
  run,
  save,
}: {
  name: string;
  fields: FieldSpec[];
  initial: Values;
  run: Run;
  save: (body: Values) => Promise<unknown>;
}): ReactNode {
  const [values, setValues] = useState<Values>(() => inputs(fields, initial));
  const [error, setError] = useState<unknown>(null);
  const [touched, setTouched] = useState(false);
  const body = sendValues(fields, values);
  const missing = fields.some((f) => f.required && body[f.key] === undefined);
  return (
    <div className="form" data-settings-form={name}>
      <Fields
        fields={fields}
        values={values}
        onChange={(v) => {
          setTouched(true);
          setValues(v);
        }}
        wrong={invalidFields(error)}
      />
      <div className="actions">
        <Btn
          className="primary"
          why={missing ? t("why.fields") : touched ? null : t("why.nothingChanged")}
          onClick={() =>
            void run(async () => {
              try {
                await save(body);
              } catch (e) {
                setError(e);
                throw e;
              }
              setError(null);
              setTouched(false);
              return t("blood.saved");
            })
          }
        >
          {t("common.save")}
        </Btn>
      </div>
    </div>
  );
}

function Service({ s, run }: { s: Settings; run: Run }): ReactNode {
  const [values, setValues] = useState<Values>({ validatedOn: today() });
  const [reason, setReason] = useState("");
  const body = sendValues(VALIDATION, values);
  const missing = s.missing.required.length > 0;
  return (
    <div className="card form" data-service={s.enabled ? "on" : "off"}>
      <h2>{t("bset.service")}</h2>
      {s.enabled ? (
        <>
          <p>
            {t("bset.service.on", {
              by: s.settings.serviceValidatedBy ?? "",
              on: showDay(s.settings.serviceValidatedOn ?? ""),
            })}
          </p>
          {s.missing.optional.length > 0 && (
            <Callout>
              {t("bset.optional")}
              <ul>
                {s.missing.optional.map((m) => (
                  <li key={m}>{t(`blood.missing.${m}`)}</li>
                ))}
              </ul>
            </Callout>
          )}
          <label>
            {t("bset.service.reason")}
            <input value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <div className="actions">
            <Btn
              className="danger"
              why={reason.trim().length < 5 ? t("why.reason", { n: 5 }) : null}
              onClick={() =>
                void run(async () => {
                  await api("/api/blood/service", {
                    method: "POST",
                    body: { enabled: false, reason: reason.trim() },
                  });
                  return t("bset.service.stopped");
                })
              }
              data-service-stop
            >
              {t("bset.service.stop")}
            </Btn>
          </div>
        </>
      ) : (
        <>
          <OffNotice settings={s} />
          <p>{t("bset.service.help")}</p>
          <Fields fields={VALIDATION} values={values} onChange={setValues} />
          <div className="actions">
            <Btn
              className="primary"
              why={
                missing
                  ? t("bset.service.missing")
                  : body["validatedBy"] === undefined || body["validatedOn"] === undefined
                    ? t("why.fields")
                    : null
              }
              onClick={() =>
                void run(async () => {
                  await api("/api/blood/service", {
                    method: "POST",
                    body: { enabled: true, ...body },
                  });
                  return t("bset.service.started");
                })
              }
              data-service-start
            >
              {t("bset.service.start")}
            </Btn>
          </div>
        </>
      )}
    </div>
  );
}

const NAMES: FieldSpec[] = [
  { key: "labelFr", label: "bset.labelFr", type: "line", required: true },
  { key: "labelAr", label: "bset.labelAr", type: "line", required: true },
];
const ACTIVE: FieldSpec = { key: "active", label: "bset.active", type: "bool", required: true };

function ProductForm({ p, run }: { p: Product | null; run: Run }): ReactNode {
  const fields: FieldSpec[] = [
    ...(p
      ? []
      : [
          { key: "code", label: "cat.code", type: "line", required: true } satisfies FieldSpec,
          {
            key: "component",
            label: "bset.component",
            type: "choice",
            options: COMPONENTS,
            optionPrefix: "blood.component.",
            required: true,
          } satisfies FieldSpec,
        ]),
    ...NAMES,
    ACTIVE,
    { key: "shelfLifeDays", label: "bset.shelfLife", type: "number" },
    { key: "storage", label: "bset.storage", type: "line" },
    ...VALIDATION.map((f) => ({ ...f, required: false })),
  ];
  return (
    <Card
      name={p?.code ?? "product"}
      fields={fields}
      initial={p ? { ...p } : { active: true }}
      run={run}
      save={({ code, ...body }) =>
        api(`/api/blood/products/${encodeURIComponent(p?.code ?? String(code).toUpperCase())}`, {
          method: "PUT",
          body: { shelfLifeDays: null, ...(p ? { component: p.component } : {}), ...body },
        })
      }
    />
  );
}

function ScreeningForm({ x, run }: { x: Screening | null; run: Run }): ReactNode {
  const fields: FieldSpec[] = [
    ...(x
      ? []
      : [{ key: "code", label: "cat.code", type: "line", required: true } satisfies FieldSpec]),
    ...NAMES,
    ACTIVE,
    ...VALIDATION,
  ];
  return (
    <Card
      name={x?.code ?? "screening"}
      fields={fields}
      initial={x ? { ...x } : { active: true }}
      run={run}
      save={({ code, ...body }) =>
        api(`/api/blood/screening/${encodeURIComponent(x?.code ?? String(code).toUpperCase())}`, {
          method: "PUT",
          body,
        })
      }
    />
  );
}

/** Table entière : une ligne par groupe de poche, une colonne par groupe de patient. Case vide : interdit. */
function Compatibility({
  s,
  c,
  run,
}: {
  s: Settings;
  c: "plasma" | "platelets";
  run: Run;
}): ReactNode {
  const table = s.compatibility[c];
  const [allowed, setAllowed] = useState<Record<string, string[]>>(
    () => table?.allowed ?? Object.fromEntries(GROUPS.map((g) => [g, []])),
  );
  const [values, setValues] = useState<Values>({
    validatedBy: table?.validatedBy,
    validatedOn: table?.validatedOn,
  });
  const body = sendValues(VALIDATION, values);
  const flip = (d: string, r: string): void => {
    const own = allowed[d] ?? [];
    setAllowed({ ...allowed, [d]: own.includes(r) ? own.filter((x) => x !== r) : [...own, r] });
  };
  return (
    <div className="card" data-compatibility={c}>
      <h2>{t("bset.compat", { product: t(`blood.component.${c}`) })}</h2>
      <p>
        {table
          ? t("bset.by", { by: table.validatedBy, on: showDay(table.validatedOn) })
          : t("bset.compat.none")}
      </p>
      <details>
        <summary>{t(table ? "bset.compat.edit" : "bset.compat.fill")}</summary>
        <ScrollTable name={t("bset.compat", { product: t(`blood.component.${c}`) })}>
          <table className="table">
            <thead>
              <tr>
                <th>{t("bset.compat.axis")}</th>
                {GROUPS.map((r) => (
                  <th key={r}>{groupText(r)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {GROUPS.map((d) => (
                <tr key={d}>
                  <th scope="row">{groupText(d)}</th>
                  {GROUPS.map((r) => (
                    <td key={r}>
                      <label className="tick">
                        <input
                          type="checkbox"
                          aria-label={t("bset.compat.cell", {
                            unit: groupText(d),
                            patient: groupText(r),
                          })}
                          checked={(allowed[d] ?? []).includes(r)}
                          onChange={() => flip(d, r)}
                        />
                      </label>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
        <div className="form">
          <Fields fields={VALIDATION} values={values} onChange={setValues} />
          <div className="actions">
            <Btn
              className="primary"
              why={Object.keys(body).length < 2 ? t("why.fields") : null}
              onClick={() =>
                void run(async () => {
                  await api(`/api/blood/compatibility/${c}`, {
                    method: "PUT",
                    body: { allowed, ...body },
                  });
                  return t("blood.saved");
                })
              }
            >
              {t("bset.compat.save")}
            </Btn>
            {table && (
              <button
                className="ghost quiet-danger"
                onClick={() =>
                  void run(async () => {
                    await api(`/api/blood/compatibility/${c}`, { method: "DELETE" });
                    return t("bset.compat.removed");
                  })
                }
              >
                {t("bset.compat.remove")}
              </button>
            )}
          </div>
        </div>
      </details>
    </div>
  );
}
