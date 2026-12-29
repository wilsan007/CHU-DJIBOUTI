import { useCallback, useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { localStamp, today, useRun, WithReason } from "../inpatient.tsx";
import { t } from "../i18n.ts";
import {
  DietText,
  MealFacts,
  MealPicker,
  mealPath,
  OUTCOME_FLAG,
  STATE_FLAG,
  useMealSettings,
  type Decision,
  type Diet,
  type Fast,
  type MealAllergy,
  type MealOperation,
  type MealOrder,
  type MealService,
  type Menu,
  type Named,
  type State,
} from "../meals.tsx";
import { IsolationFlags, useIsolations } from "../quality.tsx";
import {
  Btn,
  Callout,
  Empty,
  ErrorBox,
  Notice,
  Skeleton,
  useDraft,
  useLive,
  useLiveFor,
} from "../ui.tsx";

interface Line {
  stayId: string;
  stayNumber: string;
  patient: { name: string; identifier: string } | null;
  bedCode: string | null;
  here: boolean;
  present: boolean;
  diet: Named | null;
  texture: Named | null;
  note: string | null;
  allergies: MealAllergy[];
  fasting: Fast | null;
  maybeFasting: Fast | null;
  operations: MealOperation[];
  concerns: string[];
  order: MealOrder | null;
  state: State | null;
  changes: string[];
}
interface View {
  ward: string;
  day: string;
  service: MealService;
  cutoffAt: string | null;
  late: boolean;
  preparedAt: string | null;
  validated: { by: string | null; at: string } | null;
  menus: Menu[];
  lines: Line[];
}
interface Choice {
  decision: Decision;
  reason: string;
  confirmed: string[];
}
type Run = ReturnType<typeof useRun>["run"];

const proposed = (l: Line): Choice => ({
  decision: l.fasting ? "fasting" : "meal",
  reason: "",
  confirmed: [],
});
/** Pourquoi ce choix ne peut pas partir ; null : il est complet. */
function incomplete(l: Line, c: Choice): string | null {
  if (c.decision === "none" && c.reason.trim().length < 3) return t("meals.why.reason");
  if (c.decision !== "meal") return null;
  if (l.fasting) return t("meals.why.fasting");
  return l.concerns.every((x) => c.confirmed.includes(x)) ? null : t("meals.why.confirm");
}
const body = (c: Choice) => ({
  decision: c.decision,
  confirmed: c.decision === "meal" ? c.confirmed : [],
  ...(c.decision === "none" ? { reason: c.reason.trim() } : {}),
});

/** Repas d'une unité : commander pour chaque patient au lit, puis noter ce qui a été distribué. */
export function WardMeals({ onOpen }: { onOpen: (stayId: string) => void }): ReactNode {
  const settings = useMealSettings();
  const beds = useLive(
    useCallback(async () => (await api<{ beds: { ward: string }[] }>("/api/beds")).beds, []),
  );
  const [ward, setWard] = useState<string | null>(null);
  const [day, setDay] = useState(today());
  const [picked, setPicked] = useState<string | null>(null);
  const wards = [...new Set(beds.data?.map((b) => b.ward))].sort();
  const services = settings.data?.services ?? [];
  const service = picked ?? (services.find((s) => s.active) ?? services[0])?.code;
  const unit = ward ?? wards[0];
  if (!settings.data || !beds.data)
    return settings.error || beds.error ? (
      <ErrorBox error={settings.error ?? beds.error} />
    ) : (
      <Skeleton />
    );
  if (!service)
    return (
      <Empty icon="kitchen" big>
        {t("meals.notSet")}
      </Empty>
    );
  if (!unit)
    return (
      <Empty icon="hosp" big>
        {t("meals.noWard")}
      </Empty>
    );
  return (
    <div className="stack" data-ward-meals>
      <label className="inline">
        {t("meals.ward")}
        <select data-meal-ward value={unit} onChange={(e) => setWard(e.target.value)}>
          {wards.map((w) => (
            <option key={w}>{w}</option>
          ))}
        </select>
      </label>
      <MealPicker
        day={day}
        service={service}
        services={services}
        onDay={setDay}
        onService={setPicked}
      />
      <WardService
        key={`${unit}/${day}/${service}`}
        ward={unit}
        day={day}
        service={service}
        diets={settings.data.diets}
        onOpen={onOpen}
      />
    </div>
  );
}

function WardService({
  ward,
  day,
  service,
  diets,
  onOpen,
}: {
  ward: string;
  day: string;
  service: string;
  diets: Diet[];
  onOpen: (stayId: string) => void;
}): ReactNode {
  const live = useLiveFor(
    useCallback(
      () => api<View>(`${mealPath("ward", day, service)}&ward=${encodeURIComponent(ward)}`),
      [ward, day, service],
    ),
    15_000,
  );
  const isolations = useIsolations();
  const { error, notice, run } = useRun();
  const [draft, setDraft] = useDraft<Record<string, Choice>>(
    `ward-meals:${ward}:${day}:${service}`,
  );
  const [called, setCalled] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const v = live.data;
  if (!v) return live.error ? <ErrorBox error={live.error} /> : <Skeleton />;
  const open = day >= today() && v.service.active;
  const waiting = open ? v.lines.filter((l) => !l.order && l.present) : [];
  const ordered = v.lines.filter((l) => l.order);
  const choice = (l: Line): Choice => draft?.[l.stayId] ?? proposed(l);
  const setChoice = (l: Line, c: Choice): void => setDraft({ ...draft, [l.stayId]: c });
  const act: Run = async (action) => {
    const ok = await run(action);
    // Même après un refus : la liste relue montre ce qu'un collègue vient de faire.
    await live.reload();
    return ok;
  };
  const blocked = waiting.map((l) => ({ l, why: incomplete(l, choice(l)) })).find((x) => x.why);
  const lateWhy = (list: Choice[]): string | null =>
    v.late && !called && list.some((c) => c.decision === "meal") ? t("meals.why.call") : null;
  const validate = (): Promise<boolean> =>
    act(async () => {
      await api("/api/meals/ward-orders", {
        method: "POST",
        body: {
          ward,
          day,
          serviceCode: service,
          confirmLate: called,
          lines: waiting.map((l) => ({ stayId: l.stayId, ...body(choice(l)) })),
        },
      });
      setDraft(null);
      return t("meals.wardOrdered");
    });
  const orderOne = (l: Line, c: Choice): Promise<boolean> =>
    act(async () => {
      await api(`/api/stays/${l.stayId}/meals`, {
        method: "PUT",
        body: {
          day,
          serviceCode: service,
          version: l.order?.version ?? 0,
          confirmLate: called,
          ...body(c),
        },
      });
      setEditing(null);
      setDraft(Object.fromEntries(Object.entries(draft ?? {}).filter(([id]) => id !== l.stayId)));
      return t("meals.ordered");
    });
  const record = (l: Line, outcome: string, reason?: string): Promise<boolean> =>
    act(async () => {
      await api("/api/meals/outcomes", {
        method: "POST",
        body: {
          day,
          serviceCode: service,
          items: [
            {
              orderId: l.order?.id,
              version: l.order?.version,
              outcome,
              ...(reason ? { reason } : {}),
            },
          ],
        },
      });
      return t("meals.outcomeSaved");
    });
  return (
    <div className="stack">
      <MealFacts cutoffAt={v.cutoffAt} menus={v.menus} diets={diets} />
      <ErrorBox error={error ?? live.error} />
      <Notice>{notice}</Notice>
      {v.validated && (
        <p data-validated>
          <span className="flag ok">
            {t("meals.validatedBy", {
              name: v.validated.by ?? "—",
              at: localStamp(v.validated.at),
            })}
          </span>
        </p>
      )}
      {open && v.late && (
        <div data-late>
          <Callout tone="warn">
            <p>{t(v.preparedAt ? "meals.lateStarted" : "meals.lateCutoff")}</p>
            <label className="checks">
              <input
                type="checkbox"
                checked={called}
                onChange={(e) => setCalled(e.target.checked)}
              />
              {t("meals.called")}
            </label>
          </Callout>
        </div>
      )}
      {v.lines.length === 0 && <Empty icon="hosp">{t("meals.wardEmpty")}</Empty>}
      {waiting.length > 0 && (
        <div className="card" data-to-order>
          <h2>
            {t("meals.toOrder")} <span className="badge unpaid">{waiting.length}</span>
          </h2>
          <ul className="plain">
            {waiting.map((l) => (
              <li key={l.stayId} data-meal-line={l.stayNumber}>
                <Who l={l} isolation={isolations.of.get(l.stayId)} onOpen={onOpen} />
                <ChoiceFields l={l} value={choice(l)} onChange={(c) => setChoice(l, c)} />
                {v.validated && (
                  <Btn
                    className="primary"
                    why={incomplete(l, choice(l)) ?? lateWhy([choice(l)])}
                    onClick={() => void orderOne(l, choice(l))}
                  >
                    {t("meals.orderOne")}
                  </Btn>
                )}
              </li>
            ))}
          </ul>
          {!v.validated && (
            <div className="actions">
              <Btn
                className="primary"
                data-validate-ward
                why={
                  blocked
                    ? `${blocked.l.bedCode ?? ""} : ${blocked.why ?? ""}`
                    : lateWhy(waiting.map(choice))
                }
                onClick={() => void validate()}
              >
                {t("meals.validateWard", { n: waiting.length })}
              </Btn>
            </div>
          )}
        </div>
      )}
      {ordered.length > 0 && (
        <div className="card" data-ordered>
          <h2>{t("meals.orders")}</h2>
          <ul className="plain">
            {ordered.map((l) => {
              const o = l.order as MealOrder;
              const outdated = l.changes.some((c) => c !== "bed" && c !== "note");
              return (
                <li key={l.stayId} data-meal-line={l.stayNumber} data-state={l.state}>
                  <Who l={l} isolation={isolations.of.get(l.stayId)} onOpen={onOpen} />
                  <p className="row-flags">
                    {o.outcome ? (
                      <span className={OUTCOME_FLAG[o.outcome]} data-outcome={o.outcome}>
                        {t(`meals.outcome.${o.outcome}`)}
                      </span>
                    ) : (
                      l.state && (
                        <span className={STATE_FLAG[l.state]}>{t(`meals.state.${l.state}`)}</span>
                      )
                    )}
                    {o.prepared && !o.outcome && (
                      <span className="badge">{t("meals.isPrepared")}</span>
                    )}
                    {o.late && <span className="flag abnormal">{t("meals.late")}</span>}
                    <span className="muted">
                      {o.outcome
                        ? `${o.outcomeBy ?? "—"} · ${localStamp(o.outcomeAt ?? o.at)}`
                        : `${o.by ?? "—"} · ${localStamp(o.at)}`}
                      {(o.outcomeReason ?? o.reason) && ` · ${o.outcomeReason ?? o.reason}`}
                    </span>
                  </p>
                  {!o.outcome && o.prepared && l.changes.length > 0 && (
                    <Callout tone="warn">
                      {t(l.state === "tray" ? "meals.trayChanged" : "meals.trayStop", {
                        list: l.changes.map((c) => t(`meals.change.${c}`)).join(", "),
                      })}
                    </Callout>
                  )}
                  {o.outcome && (
                    <WithReason
                      action={t("meals.voidOutcome")}
                      danger
                      onConfirm={(reason) =>
                        act(async () => {
                          await api(`/api/meals/orders/${o.id}/outcome/void`, {
                            method: "POST",
                            body: { reason },
                          });
                          return t("meals.outcomeVoided");
                        })
                      }
                    />
                  )}
                  {!o.outcome && o.prepared && day <= today() && (
                    <div className="actions" data-distribute>
                      {outdated ? (
                        <WithReason
                          action={t("meals.act.servedAnyway")}
                          onConfirm={(why) => record(l, "served", why)}
                        />
                      ) : (
                        <button className="primary" onClick={() => void record(l, "served")}>
                          {t("meals.act.served")}
                        </button>
                      )}
                      <WithReason
                        action={t("meals.act.refused")}
                        onConfirm={(why) => record(l, "refused", why)}
                      />
                      <WithReason
                        action={t("meals.act.not_served")}
                        onConfirm={(why) => record(l, "not_served", why)}
                      />
                    </div>
                  )}
                  {!o.outcome && open && l.present && editing !== l.stayId && (
                    <button
                      className="ghost"
                      data-edit-order
                      onClick={() => {
                        setChoice(l, {
                          decision: o.decision,
                          reason: o.reason ?? "",
                          confirmed: o.confirmed,
                        });
                        setEditing(l.stayId);
                      }}
                    >
                      {t("meals.editOrder")}
                    </button>
                  )}
                  {editing === l.stayId && !o.outcome && (
                    <div className="form">
                      <ChoiceFields l={l} value={choice(l)} onChange={(c) => setChoice(l, c)} />
                      <div className="actions">
                        <Btn
                          className="primary"
                          why={incomplete(l, choice(l)) ?? lateWhy([choice(l)])}
                          onClick={() => void orderOne(l, choice(l))}
                        >
                          {t("common.save")}
                        </Btn>
                        <button className="ghost" onClick={() => setEditing(null)}>
                          {t("common.cancel")}
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

function Who({
  l,
  isolation,
  onOpen,
}: {
  l: Line;
  isolation: string[] | undefined;
  onOpen: (stayId: string) => void;
}): ReactNode {
  const toSort = l.allergies.some((a) => a.state === "to_sort");
  return (
    <>
      <div className="item">
        <span className="grow">
          <strong className="code">{l.bedCode ?? "—"}</strong>{" "}
          <strong>{l.patient?.name ?? l.stayNumber}</strong>{" "}
          <span className="muted">{l.patient?.identifier}</span>
        </span>
        {l.here && (
          <button
            className="ghost"
            aria-label={`${t("meals.openStay")} : ${l.patient?.name ?? l.stayNumber}`}
            onClick={() => onOpen(l.stayId)}
          >
            {t("meals.openStay")}
          </button>
        )}
      </div>
      <p>
        <DietText diet={l.diet} texture={l.texture} />
        {l.note && ` · ${l.note}`}
      </p>
      <p className="row-flags">
        {l.allergies
          .filter((a) => a.state === "sent")
          .map((a) => (
            <span key={a.id} className="flag critical">
              {t("meals.allergy", { name: a.label })}
            </span>
          ))}
        {toSort && <span className="flag abnormal">{t("meals.allergyToSort")}</span>}
        {l.fasting && <span className="flag abnormal">{t("meals.state.fasting")}</span>}
        {l.maybeFasting && (
          <span className="flag abnormal">
            {t("meals.maybeFasting", {
              from: localStamp(l.maybeFasting.startsAt),
              to: l.maybeFasting.endsAt ? localStamp(l.maybeFasting.endsAt) : "…",
            })}
          </span>
        )}
        {l.operations.map((o) => (
          <span key={o.id} className={o.sameDay ? "flag abnormal" : "badge"}>
            {t("meals.operation", { at: localStamp(o.startsAt) })}
          </span>
        ))}
        {!l.here && <span className="flag abnormal">{t("meals.gone")}</span>}
        <IsolationFlags kinds={isolation} />
      </p>
    </>
  );
}

function ChoiceFields({
  l,
  value,
  onChange,
}: {
  l: Line;
  value: Choice;
  onChange: (c: Choice) => void;
}): ReactNode {
  return (
    <div className="inline">
      <select
        aria-label={`${t("meals.decision")} : ${l.bedCode ?? l.stayNumber}`}
        data-decision
        value={value.decision}
        onChange={(e) => onChange({ ...value, decision: e.target.value as Decision })}
      >
        {(["meal", "fasting", "none"] as const).map((d) => (
          <option key={d} value={d}>
            {t(`meals.decision.${d}`)}
          </option>
        ))}
      </select>
      {value.decision === "none" && (
        <input
          aria-label={t("common.reason")}
          placeholder={t("common.reason")}
          value={value.reason}
          onChange={(e) => onChange({ ...value, reason: e.target.value })}
        />
      )}
      {value.decision === "meal" && !l.fasting && l.concerns.length > 0 && (
        <label className="checks">
          <input
            type="checkbox"
            data-confirm-eat
            checked={l.concerns.every((c) => value.confirmed.includes(c))}
            onChange={(e) =>
              onChange({ ...value, confirmed: e.target.checked ? [...l.concerns] : [] })
            }
          />
          {t("meals.mayEat")}
        </label>
      )}
    </div>
  );
}
