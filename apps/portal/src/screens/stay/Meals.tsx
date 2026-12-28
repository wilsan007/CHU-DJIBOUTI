import { useCallback, useState, type ReactNode } from "react";
import { AllergyTools } from "../../AllergyTools.tsx";
import { api } from "../../api.ts";
import { RecordForm } from "../../care.tsx";
import { localStamp, showDay, useRun } from "../../inpatient.tsx";
import { t } from "../../i18n.ts";
import {
  CallKitchen,
  DietText,
  named,
  OUTCOME_FLAG,
  useMealSettings,
  type Diet,
  type Fast,
  type MealAllergy,
  type MealOperation,
  type MealOrder,
  type ToCall,
} from "../../meals.tsx";
import { Btn, Callout, Empty, ErrorBox, Notice, Skeleton, useLive } from "../../ui.tsx";

interface StayMealsData {
  present: boolean;
  patientId: string;
  allergies: MealAllergy[];
  operations: MealOperation[];
  diets: {
    id: number;
    dietCode: string | null;
    textureCode: string | null;
    note: string | null;
    by: string | null;
    at: string;
  }[];
  fast: Fast | null;
  fasts: (Fast & { liftedAt: string | null })[];
  orders: MealOrder[];
}
const ALLERGY_FLAG: Record<MealAllergy["state"], string> = {
  sent: "flag ok",
  drug: "badge",
  not_food: "badge",
  to_sort: "flag abnormal",
};

/** Repas d'un séjour : régime, jeûne, allergies lues par la cuisine, derniers repas. */
export function StayMeals({ stayId }: { stayId: string }): ReactNode {
  const settings = useMealSettings();
  const live = useLive(
    useCallback(() => api<StayMealsData>(`/api/stays/${stayId}/meals`), [stayId]),
  );
  const { error, notice, run } = useRun(live.reload);
  const [toCall, setToCall] = useState<ToCall[]>([]);
  if (!live.data || !settings.data)
    return (live.error ?? settings.error) ? (
      <ErrorBox error={live.error ?? settings.error} />
    ) : (
      <Skeleton />
    );
  const d = live.data;
  const { diets, allergens, services } = settings.data;
  const find = (code: string | null): Diet | null => diets.find((x) => x.code === code) ?? null;
  const last = d.diets[0];
  /** Écriture dont la cuisine doit peut-être être prévenue de vive voix. */
  const send = async (path: string, method: string, body?: unknown): Promise<void> => {
    try {
      const r = await api<{ toCall: ToCall[] }>(path, {
        method,
        ...(body !== undefined ? { body } : {}),
      });
      setToCall(r.toCall);
    } finally {
      await live.reload();
    }
  };
  const options = (kind: Diet["kind"], current: string | null | undefined): string[] =>
    diets.filter((x) => x.kind === kind && (x.active || x.code === current)).map((x) => x.code);
  const optionLabel = (code: string): string => {
    const x = find(code);
    return x ? `${named(x)}${x.validatedBy ? "" : ` (${t("theatre.notValidated")})`}` : code;
  };
  return (
    <div className="stack" data-stay-meals>
      <ErrorBox error={error ?? live.error} />
      <Notice>{notice}</Notice>
      <CallKitchen meals={toCall} />
      <div className="block" data-stay-diet>
        <h3>{t("meals.diet")}</h3>
        <p data-current-diet>
          <DietText diet={find(last?.dietCode ?? null)} texture={find(last?.textureCode ?? null)} />
          {last?.note && ` · ${last.note}`}
        </p>
        {last && (
          <p className="muted">
            {t("meals.setBy", { name: last.by ?? "—", at: localStamp(last.at) })}
          </p>
        )}
        {d.present && diets.length === 0 && <Callout>{t("meals.noDiets")}</Callout>}
        {d.present && (
          <RecordForm
            draftKey={`stay-diet:${stayId}`}
            fields={[
              {
                key: "dietCode",
                type: "choice",
                label: "meals.diet",
                options: options("diet", last?.dietCode),
                optionLabel,
                emptyLabel: "meals.dietUnset",
              },
              {
                key: "textureCode",
                type: "choice",
                label: "meals.texture",
                options: options("texture", last?.textureCode),
                optionLabel,
                emptyLabel: "meals.textureUnset",
              },
              { key: "note", type: "line", label: "meals.noteForKitchen" },
            ]}
            initial={() => ({
              dietCode: last?.dietCode ?? "",
              textureCode: last?.textureCode ?? "",
              note: last?.note ?? "",
            })}
            submit={t("meals.saveDiet")}
            onSubmit={async (v) => {
              await send(`/api/stays/${stayId}/diet`, "POST", {
                dietCode: v.dietCode ?? null,
                textureCode: v.textureCode ?? null,
                note: v.note ?? null,
                lastId: last?.id ?? null,
              });
              return t("meals.dietSaved");
            }}
          />
        )}
        {d.diets.length > 1 && (
          <details data-diet-history>
            <summary>{t("meals.dietHistory")}</summary>
            <ul className="plain">
              {d.diets.slice(1).map((x) => (
                <li key={x.id}>
                  <DietText diet={find(x.dietCode)} texture={find(x.textureCode)} />
                  {x.note && ` · ${x.note}`}{" "}
                  <span className="muted">
                    {x.by} · {localStamp(x.at)}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
      <div className="block" data-stay-fast>
        <h3>{t("meals.fast")}</h3>
        {d.operations.map((o) => (
          <p key={o.id} className="muted">
            {t("meals.operation", { at: localStamp(o.startsAt) })}
          </p>
        ))}
        {d.fast ? (
          <>
            <p>
              <span className="flag abnormal">{t("meals.state.fasting")}</span>{" "}
              {t("meals.fastFrom", { from: localStamp(d.fast.startsAt) })}{" "}
              {d.fast.endsAt
                ? t("meals.fastTo", { to: localStamp(d.fast.endsAt) })
                : t("meals.fastOpen")}{" "}
              · {d.fast.reason} <span className="muted">{d.fast.setBy}</span>
            </p>
            <button
              data-lift-fast
              onClick={() =>
                void run(async () => {
                  await send(`/api/meals/fasts/${d.fast?.id ?? ""}/lift`, "POST");
                  return t("meals.fastLifted");
                })
              }
            >
              {t("meals.liftFast")}
            </button>
          </>
        ) : (
          <p className="muted">{t("meals.noFast")}</p>
        )}
        {!d.fast && d.present && (
          <RecordForm
            draftKey={`stay-fast:${stayId}`}
            fields={[
              { key: "reason", type: "line", label: "common.reason", required: true },
              { key: "startsAt", type: "datetime", label: "meals.fastStart" },
              { key: "endsAt", type: "datetime", label: "meals.fastEnd" },
            ]}
            initial={() => ({})}
            submit={t("meals.startFast")}
            onSubmit={async (v) => {
              await send(`/api/stays/${stayId}/fasts`, "POST", v);
              return t("meals.fastSaved");
            }}
          />
        )}
      </div>
      <div className="block" data-stay-allergies>
        <h3>{t("meals.allergies")}</h3>
        <p className="muted">{t("meals.allergies.help")}</p>
        {d.allergies.length === 0 && <p className="muted">{t("allergies.none")}</p>}
        <ul className="plain">
          {d.allergies.map((a) => (
            <li key={a.id} data-allergy-state={a.state}>
              <p className="row-flags">
                <strong>{a.label}</strong>
                <span className={ALLERGY_FLAG[a.state]}>{t(`meals.allergy.${a.state}`)}</span>
                {a.kitchen && (
                  <span className="muted">
                    {t("meals.kitchenReads", { text: named(a.kitchen) })}
                  </span>
                )}
              </p>
              {d.present &&
                !allergens.some(
                  (x) => x.active && x.code === a.substanceClass.trim().toLowerCase(),
                ) && (
                  <SortAllergy
                    key={a.state}
                    a={a}
                    onSort={(body) =>
                      run(async () => {
                        await send(`/api/stays/${stayId}/meal-allergies/${a.id}`, "PUT", body);
                        return t("meals.allergySorted");
                      })
                    }
                  />
                )}
            </li>
          ))}
        </ul>
        {d.present && (
          <AllergyTools
            patientId={d.patientId}
            list={d.allergies}
            foods={allergens.filter((x) => x.active).map((x) => x.code)}
            onChanged={live.reload}
          />
        )}
      </div>
      <div className="block" data-stay-orders>
        <h3>{t("meals.lastMeals")}</h3>
        {d.orders.length === 0 && <Empty icon="kitchen">{t("meals.noMeals")}</Empty>}
        <ul className="plain">
          {d.orders.map((o) => (
            <li key={o.id} className="item">
              <span className="grow">
                {showDay(o.day)} ·{" "}
                {named(services.find((s) => s.code === o.serviceCode)) || o.serviceCode}
              </span>
              <span className={o.outcome ? OUTCOME_FLAG[o.outcome] : "badge"}>
                {t(o.outcome ? `meals.outcome.${o.outcome}` : `meals.decision.${o.decision}`)}
              </span>
              {(o.outcomeReason ?? o.reason) && (
                <span className="muted">{o.outcomeReason ?? o.reason}</span>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Une allergie que le catalogue ne connaît pas : un soignant dit si la cuisine doit la lire, et avec quels mots. */
function SortAllergy({
  a,
  onSort,
}: {
  a: MealAllergy;
  onSort: (body: { isFood: boolean; kitchenLabel?: string }) => Promise<boolean>;
}): ReactNode {
  const [open, setOpen] = useState(a.state === "to_sort");
  const [text, setText] = useState(named(a.kitchen));
  if (!open)
    return (
      <button
        className="ghost"
        aria-label={`${t("meals.sortAgain")} : ${a.label}`}
        onClick={() => setOpen(true)}
      >
        {t("meals.sortAgain")}
      </button>
    );
  return (
    <div className="inline" data-sort-allergy>
      <label>
        {t("meals.kitchenWords")}
        <input value={text} maxLength={60} onChange={(e) => setText(e.target.value)} />
      </label>
      <Btn
        className="primary"
        why={text.trim().length < 2 ? t("meals.why.words") : null}
        onClick={() => void onSort({ isFood: true, kitchenLabel: text.trim() })}
      >
        {t("meals.isFood")}
      </Btn>
      <button onClick={() => void onSort({ isFood: false })}>{t("meals.isNotFood")}</button>
    </div>
  );
}
