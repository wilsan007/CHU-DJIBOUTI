import { useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { inputs, RecordForm, type FieldSpec, type Values } from "../care.tsx";
import { isTime, parseTime, showDay, today } from "../inpatient.tsx";
import { t } from "../i18n.ts";
import { named, useMealSettings, type Diet, type MealService, type Setting } from "../meals.tsx";
import { Callout, Empty, ErrorBox, Skeleton } from "../ui.tsx";

const CODE: FieldSpec = { key: "code", type: "line", label: "steri.code", required: true };
const NAMES: FieldSpec[] = [
  { key: "labelFr", type: "line", label: "steri.labelFr", required: true },
  { key: "labelAr", type: "line", label: "steri.labelAr", required: true },
];
const VALIDATION: FieldSpec[] = [
  { key: "validatedBy", type: "line", label: "meals.set.validatedBy" },
  { key: "validatedOn", type: "date", label: "meals.set.validatedOn" },
];
const TIMES: FieldSpec[] = [
  { key: "position", type: "number", label: "meals.set.position", required: true },
  { key: "orderBefore", type: "line", label: "meals.set.orderBefore" },
  { key: "orderDayBefore", type: "bool", label: "meals.set.orderDayBefore" },
  { key: "servedAt", type: "line", label: "meals.set.servedAt" },
];

type Kind = "services" | "diets" | "textures" | "allergens";

/** Réglages des repas (décision D-15) : rien n'est livré, tout reste « à valider » tant qu'une personne ne l'a pas validé. */
export function MealSettings(): ReactNode {
  const live = useMealSettings();
  if (!live.data) return live.error ? <ErrorBox error={live.error} /> : <Skeleton />;
  const { options, services, diets, allergens } = live.data;
  const lists: Record<Kind, Setting[]> = {
    services,
    diets: diets.filter((d) => d.kind === "diet"),
    textures: diets.filter((d) => d.kind === "texture"),
    allergens,
  };
  const pending = Object.values(lists)
    .flat()
    .filter((x) => x.active && !x.validatedBy).length;
  return (
    <div className="stack" data-meal-settings>
      <ErrorBox error={live.error} />
      <Callout>{t("meals.set.intro")}</Callout>
      {pending > 0 && <Callout tone="warn">{t("meals.set.pending", { n: pending })}</Callout>}
      {(Object.keys(lists) as Kind[]).map((kind) => (
        <SettingList key={kind} kind={kind} list={lists[kind]} onSaved={live.reload} />
      ))}
      <div className="card" data-meal-options>
        <h2>{t("meals.set.name")}</h2>
        <p>
          {t(options.kitchenSeesName ? "meals.set.nameShown" : "meals.set.nameHidden")}{" "}
          <span className="muted">
            {options.decidedBy
              ? `${options.decidedBy} · ${showDay(options.decidedOn ?? "")}`
              : t("meals.set.noDecision")}
          </span>
        </p>
        <RecordForm
          draftKey="meal-options"
          fields={[
            {
              key: "kitchenSeesName",
              type: "bool",
              label: "meals.set.kitchenSeesName",
              required: true,
            },
            { key: "decidedBy", type: "line", label: "meals.set.decidedBy", required: true },
            { key: "decidedOn", type: "date", label: "meals.set.decidedOn", required: true },
          ]}
          initial={() => ({
            kitchenSeesName: String(options.kitchenSeesName),
            decidedBy: "",
            decidedOn: today(),
          })}
          submit={t("common.save")}
          onSubmit={async (body) => {
            await api("/api/meals/options", { method: "PUT", body });
            await live.reload();
            return t("theatre.saved");
          }}
        />
      </div>
    </div>
  );
}

function SettingList({
  kind,
  list,
  onSaved,
}: {
  kind: Kind;
  list: Setting[];
  onSaved: () => Promise<void>;
}): ReactNode {
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const fields = [...NAMES, ...(kind === "services" ? TIMES : []), ...VALIDATION];
  const save = async (code: string, active: boolean, values: Values): Promise<void> => {
    const path = kind === "textures" ? "diets" : kind;
    await api(`/api/meals/${path}/${encodeURIComponent(code)}`, {
      method: "PUT",
      body: {
        ...values,
        ...(kind === "diets" ? { kind: "diet" } : kind === "textures" ? { kind: "texture" } : {}),
        active,
      },
    });
    setOpen(null);
    await onSaved();
  };
  const read = (v: Values): Values =>
    Object.fromEntries(
      Object.entries(v)
        .filter(([key]) => key !== "code")
        .map(([key, x]) => [
          key,
          (key === "orderBefore" || key === "servedAt") && isTime(parseTime(String(x)))
            ? parseTime(String(x))
            : x,
        ]),
    );
  const toggle = async (x: Setting): Promise<void> => {
    setError(null);
    const all = x as Setting & Partial<MealService & Diet>;
    try {
      await save(
        x.code,
        !x.active,
        Object.fromEntries(fields.map((f) => [f.key, all[f.key as keyof typeof all] ?? undefined])),
      );
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="card" data-setting-list={kind}>
      <h2>{t(`meals.set.${kind}`)}</h2>
      <p className="muted">{t(`meals.set.${kind}.help`)}</p>
      <ErrorBox error={error} />
      {list.length === 0 && <Empty icon="kitchen">{t("meals.set.empty")}</Empty>}
      <ul className="plain">
        {list.map((x) => (
          <li key={x.code} data-setting={x.code}>
            <div className="item">
              <span className={x.active ? "grow" : "grow struck"}>
                <span className="code">{x.code}</span> {named(x)}
                {kind === "services" && <ServiceTimes s={x as MealService} />}
              </span>
              <span className={x.validatedBy ? "flag ok" : "badge unpaid"}>
                {x.validatedBy
                  ? `${x.validatedBy} · ${showDay(x.validatedOn ?? "")}`
                  : t("theatre.notValidated")}
              </span>
              <button
                className="ghost"
                aria-label={`${t("meals.set.edit")} : ${named(x)}`}
                onClick={() => setOpen(open === x.code ? null : x.code)}
              >
                {t("meals.set.edit")}
              </button>
              <button
                className="ghost"
                aria-label={`${t(x.active ? "common.remove" : "steri.restore")} : ${named(x)}`}
                onClick={() => void toggle(x)}
              >
                {t(x.active ? "common.remove" : "steri.restore")}
              </button>
            </div>
            {open === x.code && (
              <RecordForm
                draftKey={`meal-set:${kind}:${x.code}`}
                fields={fields}
                initial={() => inputs(fields, x as unknown as Values)}
                submit={t("common.save")}
                onSubmit={async (v) => {
                  await save(x.code, x.active, read(v));
                  return t("theatre.saved");
                }}
              />
            )}
          </li>
        ))}
      </ul>
      {open === "" ? (
        <RecordForm
          draftKey={`meal-set:${kind}:`}
          fields={[CODE, ...fields]}
          initial={() => (kind === "services" ? { position: String(list.length + 1) } : {})}
          submit={t("common.save")}
          onSubmit={async (v) => {
            await save(String(v.code), true, read(v));
            return t("theatre.saved");
          }}
        />
      ) : (
        <button className="ghost" data-add-setting onClick={() => setOpen("")}>
          {t(`meals.set.${kind}.add`)}
        </button>
      )}
    </div>
  );
}

const ServiceTimes = ({ s }: { s: MealService }): ReactNode => (
  <span className="muted">
    {" "}
    ·{" "}
    {s.orderBefore
      ? t(s.orderDayBefore ? "meals.set.beforeEve" : "meals.set.before", { time: s.orderBefore })
      : t("meals.noCutoff")}
    {" · "}
    {s.servedAt ? t("meals.set.served", { time: s.servedAt }) : t("meals.set.noServed")}
  </span>
);
