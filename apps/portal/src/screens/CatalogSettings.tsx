import { useCallback, useEffect, useState, type ReactNode } from "react";
import { AGE_UNITS, ageFromDays, ageRange, ageToDays, type AgeUnit } from "../ages.ts";
import { ApiError, api } from "../api.ts";
import { RecordForm, inputs, showDate, showValue, type FieldSpec, type Values } from "../care.tsx";
import { label, t } from "../i18n.ts";
import {
  Callout,
  Empty,
  ErrorBox,
  Notice,
  ScrollTable,
  SearchBox,
  Skeleton,
  confirmAction,
  useLive,
} from "../ui.tsx";

/** Compléments des catalogues : modèles de consultation, interactions, posologies et seuils des constantes. */

const VALIDATION: FieldSpec[] = [
  { key: "validatedBy", label: "vset.by", type: "line", required: true },
  { key: "validatedOn", label: "vset.on", type: "date", required: true },
];

/** Action hors formulaire (désactiver, retirer) : son message ou son erreur s'affiche en haut de l'onglet. */
function useQuick(reload: () => Promise<void> | void): {
  view: ReactNode;
  run: (action: () => Promise<unknown>, done: string) => Promise<void>;
} {
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  return {
    view: (
      <>
        <ErrorBox error={error} />
        <Notice>{notice}</Notice>
      </>
    ),
    run: async (action, done) => {
      setError(null);
      setNotice("");
      try {
        await action();
        await reload();
        setNotice(done);
      } catch (e) {
        setError(e);
      }
    },
  };
}

/** Lignes rangées sous leur titre (unité, spécialité), dans l'ordre reçu. */
const grouped = <T,>(rows: readonly T[], by: (row: T) => string): [string, T[]][] => {
  const groups = new Map<string, T[]>();
  for (const r of rows) groups.set(by(r), [...(groups.get(by(r)) ?? []), r]);
  return [...groups];
};

function Loading({ error }: { error: unknown }): ReactNode {
  return error ? <ErrorBox error={error} /> : <Skeleton rows={6} />;
}

/* ------------------------------------------------------------------ modèles de consultation */

interface Template {
  id: number;
  specialty: string;
  name: string;
  reasonText: string;
  examText: string;
  departmentCode: string | null;
  active: boolean;
}
interface Department {
  code: string;
  nameFr: string;
  nameAr: string;
  active: boolean;
}

export function TemplateSettings(): ReactNode {
  const live = useLive(
    useCallback(async () => {
      const [m, departments] = await Promise.all([
        api<{ templates: Template[] }>("/api/clinical/templates?all=true"),
        api<Department[]>("/api/catalog/departments"),
      ]);
      return { templates: m.templates, departments };
    }, []),
    60_000,
  );
  const quick = useQuick(live.reload);
  const data = live.data;
  if (!data) return <Loading error={live.error} />;
  const nameOf = (code: string): string => {
    const d = data.departments.find((x) => x.code === code);
    return d ? label(d.nameFr, d.nameAr) : code;
  };
  const content = (current: string | null): FieldSpec[] => [
    {
      key: "departmentCode",
      label: "tplset.department",
      type: "choice",
      options: data.departments.filter((d) => d.active || d.code === current).map((d) => d.code),
      optionLabel: nameOf,
      emptyLabel: "tplset.everywhere",
    },
    { key: "reasonText", label: "tplset.reason", type: "text" },
    { key: "examText", label: "tplset.exam", type: "text" },
  ];
  const identity: FieldSpec[] = [
    {
      key: "specialty",
      label: "tplset.specialty",
      type: "line",
      required: true,
      suggest: [...new Set(data.templates.map((x) => x.specialty))],
    },
    { key: "name", label: "tplset.name", type: "line", required: true },
  ];
  const put = (body: Values): Promise<unknown> =>
    api("/api/clinical/templates", { method: "PUT", body });
  const toggle = ({ id: _id, departmentCode, active, ...x }: Template): Promise<void> =>
    quick.run(
      () => put({ ...x, ...(departmentCode ? { departmentCode } : {}), active: !active }),
      t(active ? "tplset.retired" : "tplset.restored"),
    );
  return (
    <div className="stack" data-template-settings>
      <p className="muted">{t("tplset.help")}</p>
      <ErrorBox error={live.error} />
      {quick.view}
      <details className="setting">
        <summary>{t("tplset.new")}</summary>
        <RecordForm
          draftKey="template:new"
          fields={[...identity, ...content(null)]}
          initial={() => ({})}
          submit={t("tplset.create")}
          onSubmit={async (v) => {
            // L'API remplace un modèle de même nom : ici on crée, donc on prévient au lieu d'écraser.
            if (data.templates.some((x) => x.specialty === v.specialty && x.name === v.name))
              throw new ApiError(409, "exists", t("tplset.exists"), null);
            await put(v);
            await live.reload();
            return t("tplset.created");
          }}
        />
      </details>
      {data.templates.length === 0 && <Empty icon="catalog">{t("tplset.none")}</Empty>}
      {grouped(data.templates, (x) => x.specialty).map(([specialty, list]) => (
        <div className="card" key={specialty}>
          <h2>{specialty}</h2>
          {list.map((x) => {
            const fields = content(x.departmentCode);
            return (
              <details key={x.id} className="setting" data-template={x.name}>
                <summary>
                  <strong>{x.name}</strong>{" "}
                  <span className="muted">
                    {x.departmentCode ? nameOf(x.departmentCode) : t("tplset.everywhere")}
                  </span>{" "}
                  {!x.active && <span className="flag">{t("tplset.isRetired")}</span>}
                </summary>
                {x.active ? (
                  <RecordForm
                    draftKey={`template:${x.id}`}
                    fields={fields}
                    initial={() => inputs(fields, x as unknown as Values)}
                    submit={t("common.save")}
                    onSubmit={async (v) => {
                      await put({ ...v, specialty: x.specialty, name: x.name });
                      await live.reload();
                      return t("cat.saved");
                    }}
                  />
                ) : (
                  <p className="muted">{t("tplset.retiredHelp")}</p>
                )}
                <button onClick={() => void toggle(x)}>
                  {t(x.active ? "tplset.retire" : "tplset.restore")}
                </button>
              </details>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ interactions */

interface Interaction {
  id: number;
  classA: string;
  classB: string;
  messageFr: string;
  messageAr: string;
  validatedBy: string;
  validatedOn: string;
}

export function InteractionSettings(): ReactNode {
  const live = useLive(
    useCallback(
      () => api<{ interactions: Interaction[]; classes: string[] }>("/api/catalog/interactions"),
      [],
    ),
    60_000,
  );
  const quick = useQuick(live.reload);
  const data = live.data;
  if (!data) return <Loading error={live.error} />;
  const classField = (key: string, text: string): FieldSpec => ({
    key,
    label: text,
    type: "line",
    required: true,
    suggest: data.classes,
  });
  const content: FieldSpec[] = [
    { key: "messageFr", label: "intset.messageFr", type: "text", required: true },
    { key: "messageAr", label: "intset.messageAr", type: "text", required: true },
    ...VALIDATION,
  ];
  const put = async (body: Values): Promise<string> => {
    await api("/api/catalog/interactions", { method: "PUT", body });
    await live.reload();
    return t("cat.saved");
  };
  const remove = async (x: Interaction): Promise<void> => {
    const pair = `${x.classA} + ${x.classB}`;
    if (await confirmAction(t("intset.confirm", { pair }), t("intset.remove")))
      await quick.run(
        () => api(`/api/catalog/interactions/${x.id}`, { method: "DELETE" }),
        t("intset.removed", { pair }),
      );
  };
  return (
    <div className="stack" data-interaction-settings>
      <Callout tone="warn">{t("intset.warning")}</Callout>
      <ErrorBox error={live.error} />
      {quick.view}
      <details className="setting">
        <summary>{t("intset.new")}</summary>
        <p className="muted">{t("intset.classHelp")}</p>
        <RecordForm
          draftKey="interaction:new"
          fields={[
            classField("classA", "intset.classA"),
            classField("classB", "intset.classB"),
            ...content,
          ]}
          initial={() => ({})}
          submit={t("intset.create")}
          onSubmit={async (v) => {
            const pair = [v.classA, v.classB];
            if (
              v.classA !== v.classB &&
              data.interactions.some((x) => pair.includes(x.classA) && pair.includes(x.classB))
            )
              throw new ApiError(409, "exists", t("intset.exists"), null);
            return put(v);
          }}
        />
      </details>
      <div className="card">
        <h2>{t("cat.tab.interactions")}</h2>
        {data.interactions.length === 0 && <Empty icon="catalog">{t("intset.none")}</Empty>}
        {data.interactions.map((x) => {
          const unused = [x.classA, x.classB].filter((c) => !data.classes.includes(c));
          return (
            <details key={x.id} className="setting" data-interaction={`${x.classA}+${x.classB}`}>
              <summary>
                <strong>
                  {x.classA} + {x.classB}
                </strong>{" "}
                <span className="muted">
                  {t("eset.validated", { by: x.validatedBy, on: showDate(x.validatedOn) })}
                </span>{" "}
                {unused.length > 0 && <span className="flag">{t("intset.silent")}</span>}
              </summary>
              {unused.length > 0 && (
                <Callout tone="warn">
                  {t("intset.silentHelp", { classes: unused.join(", ") })}
                </Callout>
              )}
              <RecordForm
                draftKey={`interaction:${x.id}`}
                fields={content}
                initial={() => inputs(content, x as unknown as Values)}
                submit={t("common.save")}
                onSubmit={(v) => put({ ...v, classA: x.classA, classB: x.classB })}
              />
              <button className="ghost" onClick={() => void remove(x)}>
                {t("intset.remove")}
              </button>
            </details>
          );
        })}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ posologies */

interface Drug {
  code: string;
  dci: string;
  form: string;
  strength: string;
}
interface Dosage {
  id: number;
  dose: number;
  perDay: number;
  days: number;
  route: string;
  validatedBy: string;
  validatedOn: string;
}
const DOSAGE: FieldSpec[] = [
  { key: "dose", label: "rx.dose", type: "number", required: true },
  { key: "perDay", label: "rx.perDay", type: "number", required: true },
  { key: "days", label: "rx.days", type: "number", required: true },
  {
    key: "route",
    label: "rx.route",
    type: "choice",
    options: ["oral", "injectable", "cutaneous", "other"],
    optionPrefix: "rx.route.",
    required: true,
  },
  ...VALIDATION,
];

function DrugDosages({ drug }: { drug: Drug }): ReactNode {
  const path = `/api/catalog/drugs/${encodeURIComponent(drug.code)}/standard-dosages`;
  const live = useLive(
    useCallback(async () => (await api<{ dosages: Dosage[] }>(path)).dosages, [path]),
    60_000,
  );
  const quick = useQuick(live.reload);
  const remove = async (d: Dosage): Promise<void> => {
    if (await confirmAction(t("dosset.confirm"), t("dosset.remove")))
      await quick.run(() => api(`${path}/${d.id}`, { method: "DELETE" }), t("dosset.removed"));
  };
  return (
    <div className="card" data-dosages={drug.code}>
      <h2>
        {drug.dci} {drug.strength} <span className="muted">{drug.form}</span>
      </h2>
      <ErrorBox error={live.error} />
      {quick.view}
      {!live.data && !live.error && <Skeleton rows={3} />}
      {live.data?.length === 0 && <p className="muted">{t("dosset.none")}</p>}
      {live.data && live.data.length > 0 && (
        <ScrollTable name={t("cat.tab.dosages")}>
          <table className="table stacked">
            <thead>
              <tr>
                {DOSAGE.map((f) => (
                  <th key={f.key}>{t(f.label as string)}</th>
                ))}
                <th>
                  <span className="visually-hidden">{t("cat.action")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {live.data.map((d) => (
                <tr key={d.id} data-dosage={`${d.dose}x${d.perDay}x${d.days}`}>
                  {DOSAGE.map((f) => (
                    <td key={f.key} data-label={t(f.label as string)}>
                      {showValue(f, d[f.key as keyof Dosage])}
                    </td>
                  ))}
                  <td>
                    <button className="ghost" onClick={() => void remove(d)}>
                      {t("dosset.remove")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      )}
      <h3>{t("dosset.new")}</h3>
      <RecordForm
        draftKey={`dosage:${drug.code}`}
        fields={DOSAGE}
        initial={() => ({})}
        submit={t("dosset.create")}
        onSubmit={async (body) => {
          const cents = Number(body.dose) * 100;
          if (Math.abs(cents - Math.round(cents)) > 1e-6)
            throw new ApiError(400, "dose_precision", t("why.rxDose"), null);
          await api(path, { method: "POST", body });
          await live.reload();
          return t("cat.saved");
        }}
      />
    </div>
  );
}

export function DosageSettings(): ReactNode {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Drug[] | null>(null);
  const [drug, setDrug] = useState<Drug | null>(null);
  const [error, setError] = useState<unknown>(null);
  const text = q.trim();
  useEffect(() => {
    setHits(null);
    setError(null);
    if (text.length < 2) return undefined;
    let stale = false;
    const timer = setTimeout(() => {
      api<{ drugs: Drug[] }>(`/api/catalog/drugs?q=${encodeURIComponent(text)}`)
        .then((r) => !stale && setHits(r.drugs))
        .catch((e: unknown) => !stale && setError(e));
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [text]);
  return (
    <div className="stack" data-dosage-settings>
      <Callout tone="warn">{t("dosset.warning")}</Callout>
      <SearchBox
        aria-label={t("rx.drug.search")}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <ErrorBox error={error} />
      {hits?.length === 0 && <p className="muted">{t("common.noMatch", { q: text })}</p>}
      {hits && hits.length > 0 && (
        <ul className="list">
          {hits.map((d) => (
            <li key={d.code}>
              <button
                className="row"
                onClick={() => {
                  setDrug(d);
                  setQ("");
                }}
              >
                {d.dci} {d.strength} <span className="muted">{d.form}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {drug ? (
        <DrugDosages key={drug.code} drug={drug} />
      ) : (
        <Empty icon="catalog">{t("dosset.pick")}</Empty>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ seuils des constantes */

interface Bounds {
  kind: string;
  hardMin: number;
  hardMax: number;
  warnMin: number;
  warnMax: number;
  validated: boolean;
  validatedBy: string | null;
  validatedOn: string | null;
}
type Limit = Bounds;
interface AgeLimit extends Bounds {
  id: number;
  ageMinDays: number;
  ageMaxDays: number;
}
const bound = (key: string): FieldSpec => ({
  key,
  label: `limset.${key}`,
  type: "number",
  required: true,
});
const BOUNDS = [bound("hardMin"), bound("warnMin"), bound("warnMax"), bound("hardMax")];
const LIMIT: FieldSpec[] = [...BOUNDS, ...VALIDATION];
const ageUnit = (key: string): FieldSpec => ({
  key,
  label: `limset.${key}`,
  type: "choice",
  options: AGE_UNITS,
  optionPrefix: "limset.unit.",
  required: true,
});
/** Sans nom ni date de validation, la tranche reste un brouillon : ces deux champs sont donc facultatifs. */
const AGE_LIMIT: FieldSpec[] = [
  bound("ageMin"),
  ageUnit("ageMinUnit"),
  bound("ageMax"),
  ageUnit("ageMaxUnit"),
  ...BOUNDS,
  ...VALIDATION.map((f) => ({ ...f, required: false })),
];
const usual = (l: Bounds): string => {
  const n = (v: number): string => showValue(bound("hardMin"), v);
  return t("limset.usual", { min: n(l.warnMin), max: n(l.warnMax) });
};
const validatedText = (l: Bounds): string =>
  t("eset.validated", { by: l.validatedBy ?? "—", on: showDate(l.validatedOn) });
const ageInputs = (l: AgeLimit): Values => {
  const [min, max] = [ageFromDays(l.ageMinDays), ageFromDays(l.ageMaxDays)];
  return inputs(AGE_LIMIT, {
    ...l,
    ageMin: min.n,
    ageMinUnit: min.unit,
    ageMax: max.n,
    ageMaxUnit: max.unit,
  });
};
/** Saisie → demande : un nombre illisible part tel quel, l'API le refuse. */
function ageBody({ ageMin, ageMinUnit, ageMax, ageMaxUnit, kind: _kind, ...rest }: Values): Values {
  const days = (n: unknown, unit: unknown): unknown =>
    typeof n === "number" ? ageToDays(n, unit as AgeUnit) : n;
  return { ...rest, ageMinDays: days(ageMin, ageMinUnit), ageMaxDays: days(ageMax, ageMaxUnit) };
}

/** Tranches d'âge : elles remplacent les seuils généraux, constante par constante, une fois validées. */
function AgeLimits({
  kinds,
  ages,
  reload,
}: {
  kinds: string[];
  ages: AgeLimit[];
  reload: () => Promise<void>;
}): ReactNode {
  const quick = useQuick(reload);
  const save = async (path: string, method: string, body: Values): Promise<string> => {
    try {
      const saved = await api<AgeLimit>(path, { method, body });
      await reload();
      return t(saved.validated ? "limset.age.applied" : "limset.age.drafted");
    } catch (e) {
      if (e instanceof ApiError && e.code === "age_range_overlap") {
        const { ageMinDays, ageMaxDays } = e.details as AgeLimit;
        const range = ageRange(ageMinDays, ageMaxDays);
        throw new ApiError(409, e.code, t("limset.age.overlap", { range }), null);
      }
      throw e;
    }
  };
  const remove = async (l: AgeLimit): Promise<void> => {
    if (await confirmAction(t("limset.age.confirm"), t("limset.age.remove")))
      await quick.run(
        () => api(`/api/catalog/vital-limits/${l.kind}/ages/${l.id}`, { method: "DELETE" }),
        t("limset.age.removed"),
      );
  };
  const order = [...ages].sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind));
  const kind: FieldSpec = {
    key: "kind",
    label: "limset.kind",
    type: "choice",
    options: kinds,
    optionPrefix: "consult.vital.",
    required: true,
  };
  return (
    <div className="card" data-age-limits>
      <h2>{t("limset.age.title")}</h2>
      <p className="muted">{t("limset.age.help")}</p>
      {quick.view}
      <details className="setting">
        <summary>{t("limset.age.new")}</summary>
        <RecordForm
          draftKey="limit-age:new"
          fields={[kind, ...AGE_LIMIT]}
          initial={() => ({ ageMinUnit: "days", ageMaxUnit: "days" })}
          submit={t("limset.age.create")}
          onSubmit={(v) =>
            save(`/api/catalog/vital-limits/${String(v.kind)}/ages`, "POST", ageBody(v))
          }
        />
      </details>
      {ages.length === 0 && <p className="muted">{t("limset.age.none")}</p>}
      {order.map((l) => (
        <details
          key={l.id}
          className="setting"
          data-age-limit={`${l.kind}:${l.ageMinDays}-${l.ageMaxDays}`}
        >
          <summary>
            <strong>{t(`consult.vital.${l.kind}`)}</strong> {ageRange(l.ageMinDays, l.ageMaxDays)}{" "}
            <span className="muted">{usual(l)}</span>{" "}
            {l.validated ? (
              <span className="muted">{validatedText(l)}</span>
            ) : (
              <span className="flag abnormal">{t("limset.age.draft")}</span>
            )}
          </summary>
          <RecordForm
            draftKey={`limit-age:${l.id}`}
            fields={AGE_LIMIT}
            initial={() => ageInputs(l)}
            submit={t("limset.age.save")}
            onSubmit={(v) =>
              save(`/api/catalog/vital-limits/${l.kind}/ages/${l.id}`, "PUT", ageBody(v))
            }
          />
          <button className="quiet-danger" onClick={() => void remove(l)}>
            {t("limset.age.remove")}
          </button>
        </details>
      ))}
    </div>
  );
}

export function VitalLimitSettings(): ReactNode {
  const live = useLive(
    useCallback(() => api<{ limits: Limit[]; ages: AgeLimit[] }>("/api/catalog/vital-limits"), []),
    60_000,
  );
  if (!live.data) return <Loading error={live.error} />;
  return (
    <div className="stack" data-limit-settings>
      <Callout tone="warn">{t("limset.warning")}</Callout>
      <ErrorBox error={live.error} />
      <div className="card">
        <h2>{t("cat.tab.limits")}</h2>
        {live.data.limits.map((l) => (
          <details key={l.kind} className="setting" data-limit={l.kind}>
            <summary>
              <strong>{t(`consult.vital.${l.kind}`)}</strong>{" "}
              <span className="muted">{usual(l)}</span>{" "}
              {l.validated ? (
                <span className="muted">{validatedText(l)}</span>
              ) : (
                <span className="flag abnormal">{t("limset.example")}</span>
              )}
            </summary>
            <RecordForm
              draftKey={`limit:${l.kind}`}
              fields={LIMIT}
              initial={() => inputs(LIMIT, l as unknown as Values)}
              submit={t("limset.save")}
              onSubmit={async (body) => {
                await api(`/api/catalog/vital-limits/${l.kind}`, { method: "PUT", body });
                await live.reload();
                return t("cat.saved");
              }}
            />
          </details>
        ))}
      </div>
      <AgeLimits
        kinds={live.data.limits.map((l) => l.kind)}
        ages={live.data.ages}
        reload={live.reload}
      />
    </div>
  );
}
