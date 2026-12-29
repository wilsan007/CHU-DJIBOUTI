import { useCallback, useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { RecordForm } from "../care.tsx";
import { localStamp, today, useRun } from "../inpatient.tsx";
import { t } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import {
  DietText,
  MealFacts,
  MealPicker,
  mealPath,
  named,
  OUTCOME_FLAG,
  STATE_FLAG,
  useMealSettings,
  type MealService,
  type MealSettingsData,
  type Menu,
  type Named,
  type Outcome,
  type State,
} from "../meals.tsx";
import { PrintDialog } from "../Print.tsx";
import {
  Btn,
  Callout,
  Empty,
  ErrorBox,
  Notice,
  PageHead,
  ScrollTable,
  Skeleton,
  Tabs,
  useLiveFor,
} from "../ui.tsx";

interface Tray {
  state: State;
  ward: string | null;
  bedCode: string | null;
  room: string | null;
  diet: Named | null;
  texture: Named | null;
  note: string | null;
  allergies: Named[];
  allergyToCheck: boolean;
}
interface Line extends Tray {
  orderId: string;
  stayNumber: string;
  patientName?: string | null;
  before: Tray | null;
  prepared: boolean;
  changes: string[];
  late: boolean;
  outcome: Outcome | null;
}
interface Sheet {
  day: string;
  service: MealService;
  cutoffAt: string | null;
  open: boolean;
  sheet: { version: number; by: string | null; at: string } | null;
  fingerprint: string;
  counts: { diet: Named | null; texture: Named | null; count: number }[];
  trays: number;
  changes: number;
  wards: { ward: string; patients: number; validatedAt: string | null; missingBeds: string[] }[];
  menus: Menu[];
  lines: Line[];
}
type Tab = "prep" | "menus";

/** Cuisine : ce qu'il faut préparer et ce qui a changé. Ni diagnostic, ni motif de jeûne. */
export function Kitchen(): ReactNode {
  const settings = useMealSettings();
  const [tab, setTab] = useState<Tab>("prep");
  const [day, setDay] = useState(today());
  const [picked, setPicked] = useState<string | null>(null);
  const services = settings.data?.services ?? [];
  const service = picked ?? (services.find((s) => s.active) ?? services[0])?.code;
  return (
    <section>
      <PageHead title={t("kitchen.title")} sub={t("kitchen.intro")} />
      <Tabs
        name={t("kitchen.title")}
        tabs={["prep", "menus"] as const}
        current={tab}
        onPick={setTab}
        label={(x) => t(`kitchen.tab.${x}`)}
      />
      <ErrorBox error={settings.error} />
      {!settings.data && !settings.error && <Skeleton />}
      {settings.data && !service && (
        <Empty icon="kitchen" big>
          {t("meals.notSet")}
        </Empty>
      )}
      {settings.data && service && (
        <div className="stack">
          <MealPicker
            day={day}
            service={service}
            services={services}
            onDay={setDay}
            onService={setPicked}
          />
          <Service
            key={`${day}/${service}/${tab}`}
            tab={tab}
            day={day}
            service={service}
            settings={settings.data}
          />
        </div>
      )}
    </section>
  );
}

function Service({
  tab,
  day,
  service,
  settings,
}: {
  tab: Tab;
  day: string;
  service: string;
  settings: MealSettingsData;
}): ReactNode {
  const live = useLiveFor(
    useCallback(() => api<Sheet>(mealPath("kitchen", day, service)), [day, service]),
    10_000,
  );
  const s = live.data;
  return (
    <>
      <ErrorBox error={live.error} />
      {!s && !live.error && <Skeleton />}
      {s && tab === "prep" && <Preparation s={s} settings={settings} reload={live.reload} />}
      {s && tab === "menus" && <Menus s={s} settings={settings} reload={live.reload} />}
    </>
  );
}

function Preparation({
  s,
  settings,
  reload,
}: {
  s: Sheet;
  settings: MealSettingsData;
  reload: () => Promise<void>;
}): ReactNode {
  const { error, notice, run } = useRun();
  const [print, setPrint] = useState<{ html: string | null; error: unknown } | null>(null);
  const changed = s.lines.filter((l) => l.changes.length > 0);
  const missing = s.wards.filter((w) => w.missingBeds.length > 0);
  const openPrint = (kind: string): void => {
    setPrint({ html: null, error: null });
    api<{ html: string }>(`${mealPath("kitchen/print", s.day, s.service.code)}&kind=${kind}`)
      .then((r) => setPrint({ html: r.html, error: null }))
      .catch((e: unknown) => setPrint({ html: null, error: e }));
  };
  const prepare = async (): Promise<void> => {
    await run(async () => {
      await api("/api/meals/kitchen/prepare", {
        method: "POST",
        body: { day: s.day, serviceCode: s.service.code, fingerprint: s.fingerprint },
      });
      return t(s.sheet ? "kitchen.changesTaken" : "kitchen.prepared");
    });
    // Même après un refus : la liste relue montre ce qui a changé.
    await reload();
  };
  const noTray = s.trays === 0 ? t("kitchen.why.noTray") : null;
  return (
    <div className="stack" data-kitchen-sheet>
      <MealFacts cutoffAt={s.cutoffAt} menus={s.menus} diets={settings.diets} />
      {missing.length > 0 && (
        <div data-missing>
          <Callout tone="warn">
            {t("kitchen.missing")}{" "}
            {missing.map((w) => `${w.ward} (${w.missingBeds.join(", ")})`).join(" ; ")}
          </Callout>
        </div>
      )}
      <div className="card">
        <h2>
          {t("kitchen.toPrepare")} <span className="badge go">{s.trays}</span>
        </h2>
        {s.trays === 0 ? (
          <Empty icon="kitchen">{t("kitchen.empty")}</Empty>
        ) : (
          <ul className="plain" data-counts>
            {s.counts.map((c) => (
              <li key={`${c.diet?.code}|${c.texture?.code}`} className="item">
                <span className="grow">
                  <DietText diet={c.diet} texture={c.texture} />
                </span>
                <span className="badge">{c.count}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="muted" data-sheet-version={s.sheet?.version ?? 0}>
          {s.sheet
            ? t("kitchen.preparedBy", { name: s.sheet.by ?? "—", at: localStamp(s.sheet.at) })
            : t("kitchen.notPrepared")}
        </p>
        <ErrorBox error={error} />
        <Notice>{notice}</Notice>
        <div className="actions">
          <Btn
            className="primary"
            data-prepare
            why={
              !s.open
                ? t("kitchen.why.closed")
                : s.sheet
                  ? s.changes === 0
                    ? t("kitchen.why.noChange")
                    : null
                  : s.lines.length === 0
                    ? t("kitchen.why.noOrder")
                    : null
            }
            onClick={() => void prepare()}
          >
            {s.sheet ? t("kitchen.takeChanges", { n: s.changes }) : t("kitchen.start")}
          </Btn>
          <Btn
            why={s.lines.length === 0 ? t("kitchen.why.noOrder") : null}
            data-print="sheet"
            onClick={() => openPrint("sheet")}
          >
            <Icon name="print" size={18} /> {t("kitchen.printSheet")}
          </Btn>
          <Btn why={noTray} data-print="labels" onClick={() => openPrint("labels")}>
            <Icon name="print" size={18} /> {t("kitchen.printLabels")}
          </Btn>
          {changed.some((l) => l.state === "tray") && (
            <button data-print="changes" onClick={() => openPrint("changes")}>
              <Icon name="print" size={18} /> {t("kitchen.printChanges")}
            </button>
          )}
        </div>
      </div>
      {changed.length > 0 && (
        <div className="card" data-changes>
          <h2>
            {t("kitchen.changes")} <span className="badge unpaid">{changed.length}</span>
          </h2>
          <ul className="plain">
            {changed.map((l) => (
              <li key={l.orderId} data-change={l.stayNumber}>
                <p className="row-flags">
                  <strong className="code">{l.bedCode ?? l.before?.bedCode ?? "—"}</strong>
                  <span className="muted">{l.ward ?? l.before?.ward}</span>
                  {l.changes.map((c) => (
                    <span key={c} className={c === "stop" ? "flag critical" : "flag abnormal"}>
                      {t(`meals.change.${c}`)}
                    </span>
                  ))}
                </p>
                <p>
                  {l.state === "tray" ? <LineText l={l} /> : t(`meals.state.${l.state}`)}
                  {l.before && l.changes.includes("bed") && (
                    <span className="muted">
                      {" "}
                      {t("kitchen.wasBed", { bed: l.before.bedCode ?? "—" })}
                    </span>
                  )}
                  {l.before && l.changes.includes("diet") && (
                    <span className="muted">
                      {" "}
                      {t("kitchen.wasDiet", {
                        diet: [
                          named(l.before.diet) || t("meals.dietUnset"),
                          named(l.before.texture),
                        ]
                          .filter(Boolean)
                          .join(" · "),
                      })}
                    </span>
                  )}
                </p>
              </li>
            ))}
          </ul>
        </div>
      )}
      {s.lines.length > 0 && (
        <ScrollTable name={t("kitchen.list")}>
          <table className="table stacked">
            <thead>
              <tr>
                <th>{t("kitchen.bed")}</th>
                <th>{t("meals.diet")}</th>
                <th>{t("kitchen.allergies")}</th>
                <th>{t("meals.note")}</th>
                <th>{t("common.status")}</th>
              </tr>
            </thead>
            <tbody>
              {s.lines.map((l) => (
                <tr key={l.orderId} data-line={l.stayNumber} data-state={l.state}>
                  <td data-label={t("kitchen.bed")}>
                    <strong className="code">{l.bedCode ?? "—"}</strong> {l.ward}{" "}
                    <span className="muted">
                      {l.stayNumber}
                      {l.patientName ? ` · ${l.patientName}` : ""}
                    </span>
                  </td>
                  <td data-label={t("meals.diet")}>
                    <DietText diet={l.diet} texture={l.texture} />
                  </td>
                  <td data-label={t("kitchen.allergies")}>
                    <FoodAllergies l={l} />
                  </td>
                  <td data-label={t("meals.note")}>{l.note ?? "—"}</td>
                  <td data-label={t("common.status")}>
                    <span className="row-flags">
                      {l.outcome ? (
                        <span className={OUTCOME_FLAG[l.outcome]}>
                          {t(`meals.outcome.${l.outcome}`)}
                        </span>
                      ) : (
                        <span className={STATE_FLAG[l.state]}>{t(`meals.state.${l.state}`)}</span>
                      )}
                      {l.late && <span className="flag abnormal">{t("meals.late")}</span>}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      )}
      {print && (
        <PrintDialog
          title={t("kitchen.print")}
          html={print.html}
          error={print.error}
          onClose={() => setPrint(null)}
        />
      )}
    </div>
  );
}

function FoodAllergies({ l }: { l: Tray }): ReactNode {
  if (l.allergies.length === 0 && !l.allergyToCheck) return "—";
  return (
    <span className="row-flags">
      {l.allergies.map((a, i) => (
        <span key={`${a.code}${i}`} className="flag critical">
          {named(a)}
        </span>
      ))}
      {l.allergyToCheck && <span className="flag abnormal">{t("kitchen.allergyToCheck")}</span>}
    </span>
  );
}
const LineText = ({ l }: { l: Line }): ReactNode => (
  <>
    <DietText diet={l.diet} texture={l.texture} />
    {l.note && <> · {l.note}</>}{" "}
    {(l.allergies.length > 0 || l.allergyToCheck) && <FoodAllergies l={l} />}
  </>
);

function Menus({
  s,
  settings,
  reload,
}: {
  s: Sheet;
  settings: MealSettingsData;
  reload: () => Promise<void>;
}): ReactNode {
  const diets = settings.diets.filter((d) => d.kind === "diet" && d.active);
  const [diet, setDiet] = useState("");
  const current = s.menus.find((m) => (m.dietCode ?? "") === diet);
  if (!s.open) return <Callout>{t("kitchen.why.closed")}</Callout>;
  return (
    <div className="card" data-menu-form>
      <h2>{t("kitchen.tab.menus")}</h2>
      <MealFacts cutoffAt={s.cutoffAt} menus={s.menus} diets={settings.diets} />
      <label>
        {t("kitchen.menuFor")}
        <select value={diet} onChange={(e) => setDiet(e.target.value)}>
          <option value="">{t("meals.menu.common")}</option>
          {diets.map((d) => (
            <option key={d.code} value={d.code}>
              {named(d)}
            </option>
          ))}
        </select>
      </label>
      <RecordForm
        key={diet}
        draftKey={`meal-menu:${s.day}:${s.service.code}:${diet}`}
        fields={[
          { key: "textFr", type: "text", label: "kitchen.menuFr" },
          { key: "textAr", type: "text", label: "kitchen.menuAr" },
        ]}
        initial={() => ({ textFr: current?.textFr ?? "", textAr: current?.textAr ?? "" })}
        submit={t("common.save")}
        onSubmit={async (v) => {
          await api("/api/meals/menus", {
            method: "PUT",
            body: {
              day: s.day,
              serviceCode: s.service.code,
              dietCode: diet || null,
              textFr: v.textFr ?? "",
              textAr: v.textAr ?? "",
            },
          });
          await reload();
          return t("kitchen.menuSaved");
        }}
      />
      <p className="muted">{t("kitchen.menuHelp")}</p>
    </div>
  );
}
