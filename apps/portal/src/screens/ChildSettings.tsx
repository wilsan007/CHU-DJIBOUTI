import { useCallback, useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { RecordForm, inputs, showDate, todayLocal, type FieldSpec, type Values } from "../care.tsx";
import { label, t } from "../i18n.ts";
import { Btn, Callout, ErrorBox, Notice, Skeleton, useLive } from "../ui.tsx";
import type { Vaccine } from "../Vaccination.tsx";

interface Step {
  vaccineCode: string;
  doseNo: number;
  minAgeDays: number;
  maxAgeDays: number | null;
  minIntervalDays: number | null;
  validatedBy: string;
  validatedOn: string;
}
interface Item {
  code: string;
  category: string;
  labelFr: string;
  labelAr: string;
  active: boolean;
  fromDays: number | null;
  toDays: number | null;
  validatedBy: string | null;
  validatedOn: string | null;
}
interface Curves {
  curves: { indicator: string; sex: string; points: number; source: string; validatedBy: string }[];
}

const VACCINE: FieldSpec[] = [
  { key: "labelFr", label: "cat.nameFr", type: "line", required: true },
  { key: "labelAr", label: "cat.nameAr", type: "line", required: true },
  { key: "itemCode", label: "vset.item", type: "line" },
];
const NEW_VACCINE: FieldSpec[] = [
  { key: "code", label: "cat.code", type: "line", required: true },
  ...VACCINE,
];
const SIGNED: FieldSpec[] = [
  { key: "validatedBy", label: "vset.by", type: "line", required: true },
  { key: "validatedOn", label: "vset.on", type: "date", required: true },
];
const AGE: FieldSpec[] = [
  { key: "fromDays", label: "vset.from", type: "number", required: true },
  { key: "toDays", label: "vset.to", type: "number" },
  ...SIGNED,
];

/** Réglages du carnet de l'enfant : vaccins et calendrier, âges des examens, courbes. Rien n'est livré rempli. */
export function ChildSettings({
  importer,
}: {
  /** Import CSV du catalogue, avec l'adresse des courbes. */
  importer: (onDone: () => void) => ReactNode;
}): ReactNode {
  const live = useLive(
    useCallback(async () => {
      const [v, i, c] = await Promise.all([
        api<{ vaccines: Vaccine[]; schedule: Step[] }>("/api/vaccination/vaccines"),
        api<{ items: Item[] }>("/api/child-health/items"),
        api<Curves>("/api/child-health/curves"),
      ]);
      return { ...v, ...i, ...c };
    }, []),
  );
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const data = live.data;
  if (!data) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={6} />;
  const put = async (path: string, body: unknown): Promise<string> => {
    await api(path, { method: "PUT", body });
    await live.reload();
    return t("cat.saved");
  };
  const quick = async (path: string, body: unknown): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      setNotice(await put(path, body));
    } catch (e) {
      setError(e);
    }
  };
  const vaccineBody = (v: Vaccine, change: Values): Values => ({
    labelFr: v.labelFr,
    labelAr: v.labelAr,
    itemCode: v.itemCode,
    active: v.active,
    ...change,
  });
  return (
    <div className="stack" data-child-settings>
      <Callout tone="warn">{t("vset.warning")}</Callout>
      <ErrorBox error={error ?? live.error} />
      <Notice>{notice}</Notice>
      <div className="card">
        <h2>{t("vset.vaccines")}</h2>
        {data.vaccines.map((v) => {
          const steps = data.schedule.filter((s) => s.vaccineCode === v.code);
          const path = `/api/vaccination/vaccines/${v.code}`;
          return (
            <details key={v.code} className="setting" data-vaccine={v.code}>
              <summary>
                <strong>{label(v.labelFr, v.labelAr)}</strong>{" "}
                <span className="muted">
                  {v.code} ·{" "}
                  {steps[0]
                    ? t("vset.validated", {
                        n: steps.length,
                        by: steps[0].validatedBy,
                        on: showDate(steps[0].validatedOn),
                      })
                    : t("vset.none")}
                </span>{" "}
                {!v.active && <span className="flag abnormal">{t("cat.inactive")}</span>}
              </summary>
              <RecordForm
                draftKey={`vaccine:${v.code}`}
                fields={VACCINE}
                initial={() => inputs(VACCINE, { ...v })}
                submit={t("common.save")}
                onSubmit={(body) => put(path, vaccineBody(v, { itemCode: null, ...body }))}
              />
              <button onClick={() => void quick(path, vaccineBody(v, { active: !v.active }))}>
                {t(v.active ? "cat.deactivate" : "cat.activate")}
              </button>
              <Schedule
                key={JSON.stringify(steps)}
                code={v.code}
                steps={steps}
                onSave={(b) => put(`${path}/schedule`, b)}
              />
            </details>
          );
        })}
        <details className="setting">
          <summary>{t("vset.new")}</summary>
          <RecordForm
            draftKey="vaccine:new"
            fields={NEW_VACCINE}
            initial={() => ({})}
            submit={t("vset.create")}
            onSubmit={({ code, ...body }) =>
              put(
                `/api/vaccination/vaccines/${encodeURIComponent(String(code).toUpperCase())}`,
                body,
              )
            }
          />
        </details>
      </div>
      <div className="card">
        <h2>{t("vset.exams")}</h2>
        <p className="muted">{t("vset.exams.help")}</p>
        {data.items.map((i) => {
          const path = `/api/child-health/items/${i.code}`;
          const age =
            i.fromDays === null
              ? null
              : {
                  fromDays: i.fromDays,
                  ...(i.toDays === null ? {} : { toDays: i.toDays }),
                  validatedBy: i.validatedBy,
                  validatedOn: i.validatedOn,
                };
          return (
            <details key={i.code} className="setting" data-setting-item={i.code}>
              <summary>
                <strong>{label(i.labelFr, i.labelAr)}</strong>{" "}
                <span className="muted">
                  {t(`child.cat.${i.category}`)} ·{" "}
                  {i.fromDays === null
                    ? t("vset.noAge")
                    : t("vset.age", { from: i.fromDays, to: i.toDays ?? "…" })}
                </span>{" "}
                {!i.active && <span className="flag abnormal">{t("cat.inactive")}</span>}
              </summary>
              <RecordForm
                key={JSON.stringify(age)}
                draftKey={`item:${i.code}`}
                fields={AGE}
                initial={() => inputs(AGE, { ...i })}
                submit={t("vset.saveAge")}
                onSubmit={(body) => put(path, { active: i.active, age: body })}
              />
              <div className="actions">
                <button onClick={() => void quick(path, { active: !i.active, age })}>
                  {t(i.active ? "cat.deactivate" : "cat.activate")}
                </button>
                {age && (
                  <button onClick={() => void quick(path, { active: i.active, age: null })}>
                    {t("vset.clearAge")}
                  </button>
                )}
              </div>
            </details>
          );
        })}
      </div>
      <div className="card">
        <h2>{t("vset.curves")}</h2>
        {data.curves.length === 0 ? (
          <p className="muted">{t("vset.curves.none")}</p>
        ) : (
          <ul>
            {data.curves.map((c) => (
              <li key={`${c.indicator}/${c.sex}`}>
                {t(`vset.curve.${c.indicator}`)} · {t(`care.opt.${c.sex}`)} :{" "}
                {t("vset.points", { n: c.points })} · {c.source} · {c.validatedBy}
              </li>
            ))}
          </ul>
        )}
        <p className="muted">{t("vset.curves.help")}</p>
        {importer(() => void live.reload())}
      </div>
    </div>
  );
}

const dose = (n: number): FieldSpec[] => [
  { key: `min${n}`, label: "vset.min", type: "number", required: true },
  { key: `max${n}`, label: "vset.max", type: "number" },
  { key: `gap${n}`, label: "vset.gap", type: "number" },
];

function Schedule({
  code,
  steps,
  onSave,
}: {
  code: string;
  steps: Step[];
  onSave: (body: unknown) => Promise<string>;
}): ReactNode {
  const [count, setCount] = useState(steps.length);
  const [clearing, setClearing] = useState<unknown>(null);
  const saved: Values = {
    validatedBy: steps[0]?.validatedBy,
    validatedOn: steps[0]?.validatedOn ?? todayLocal(),
    ...Object.fromEntries(
      steps.flatMap((s, i) => [
        [`min${i + 1}`, String(s.minAgeDays)],
        [`max${i + 1}`, s.maxAgeDays === null ? undefined : String(s.maxAgeDays)],
        [`gap${i + 1}`, s.minIntervalDays === null ? undefined : String(s.minIntervalDays)],
      ]),
    ),
  };
  return (
    <div className="form" data-schedule>
      <h3>{t("vset.schedule")}</h3>
      <div className="actions">
        <span>{t("vset.count", { n: count })}</span>
        <Btn why={count >= 10 ? t("vset.maxDoses") : null} onClick={() => setCount(count + 1)}>
          {t("vset.addDose")}
        </Btn>
        {count > 0 && <button onClick={() => setCount(count - 1)}>{t("vset.removeDose")}</button>}
      </div>
      {count > 0 ? (
        <RecordForm
          key={count}
          draftKey={`schedule:${code}:${count}`}
          fields={[...Array.from({ length: count }, (_, i) => dose(i + 1)).flat(), ...SIGNED]}
          initial={() => saved}
          submit={t("vset.saveSchedule")}
          always
          onSubmit={(v) =>
            onSave({
              validatedBy: v["validatedBy"],
              validatedOn: v["validatedOn"],
              doses: Array.from({ length: count }, (_, i) => ({
                minAgeDays: v[`min${i + 1}`],
                maxAgeDays: v[`max${i + 1}`],
                minIntervalDays: v[`gap${i + 1}`],
              })),
            })
          }
        />
      ) : (
        steps[0] && (
          <>
            <ErrorBox error={clearing} />
            <button
              onClick={() =>
                void onSave({
                  validatedBy: steps[0]?.validatedBy,
                  validatedOn: steps[0]?.validatedOn,
                  doses: [],
                }).catch(setClearing)
              }
            >
              {t("vset.clear")}
            </button>
          </>
        )
      )}
    </div>
  );
}
