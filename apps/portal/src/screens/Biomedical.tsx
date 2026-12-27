import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { showDate, showTime, VoidDialog } from "../care.tsx";
import { t } from "../i18n.ts";
import {
  Btn,
  Callout,
  Empty,
  ErrorBox,
  Notice,
  PageHead,
  ScrollTable,
  Skeleton,
  Split,
  Tabs,
  confirmAction,
  fdj,
  useLive,
  useLiveFor,
} from "../ui.tsx";
import { BiomedicalAssets } from "./BiomedicalAssets.tsx";
import {
  STATUS_FLAG,
  departmentName,
  useDepartments,
  type Department,
} from "./EquipmentFaults.tsx";

/** P5-04, côté atelier : interventions, maintenance à échéance, inventaire. */

export interface Intervention {
  id: string;
  number: string;
  kind: "breakdown" | "maintenance";
  asset: {
    id: string;
    number: string;
    name: string;
    location: string | null;
    status: string;
  } | null;
  equipment: string;
  departmentCode: string;
  description: string;
  unusable: boolean;
  status: "open" | "in_progress" | "waiting" | "done" | "cancelled";
  reportedBy: string;
  reportedAt: string;
  closedBy: string | null;
  closedAt: string | null;
  workDone: string | null;
  provider: string | null;
  cost: number | null;
  cancelReason: string | null;
}
type Detail = Intervention & { notes: { note: string; by: string; at: string }[] };
export interface Plan {
  id: string;
  assetId: string;
  assetNumber: string;
  assetName: string;
  departmentCode: string;
  label: string;
  every: number;
  unit: "day" | "month";
  nextDueOn: string;
  active: boolean;
  openNumber: string | null;
}
const TABS = ["work", "due", "assets", "closed"] as const;

export const everyText = (p: { every: number; unit: "day" | "month" }): string =>
  t(p.unit === "day" ? "biomed.every.day" : "biomed.every.month", { n: p.every });

export function Biomedical(): ReactNode {
  const [tab, setTab] = useState<(typeof TABS)[number]>("work");
  const [picked, setPicked] = useState<string | null>(null);
  const departments = useDepartments();
  const open = (id: string): void => {
    setPicked(id);
    setTab("work");
  };
  return (
    <section>
      <PageHead title={t("nav.biomedical")} sub={t("biomed.sub")} />
      <Tabs
        name={t("nav.biomedical")}
        tabs={TABS}
        current={tab}
        onPick={(x) => {
          setPicked(null);
          setTab(x);
        }}
        label={(x) => t(`biomed.tab.${x}`)}
      />
      {(tab === "work" || tab === "closed") && (
        <Interventions
          key={tab}
          state={tab === "work" ? "open" : "closed"}
          picked={picked}
          onPick={setPicked}
          departments={departments}
        />
      )}
      {tab === "due" && <Due departments={departments} onStarted={open} />}
      {tab === "assets" && <BiomedicalAssets departments={departments} />}
    </section>
  );
}

function Interventions({
  state,
  picked,
  onPick,
  departments,
}: {
  state: "open" | "closed";
  picked: string | null;
  onPick: (id: string | null) => void;
  departments: Department[];
}): ReactNode {
  const [notice, setNotice] = useState("");
  const [department, setDepartment] = useState("");
  const live = useLiveFor(
    useCallback(
      async () =>
        (
          await api<{ interventions: Intervention[] }>(
            `/api/biomedical/interventions?state=${state}${department ? `&department=${encodeURIComponent(department)}` : ""}`,
          )
        ).interventions,
      [state, department],
    ),
    15_000,
  );
  return (
    <div className="stack">
      <Notice>{notice}</Notice>
      <Split
        picked={picked}
        list={
          <div className="stack">
            <label>
              {t("biomed.department")}
              <select
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                data-filter-department
              >
                <option value="">{t("biomed.allDepartments")}</option>
                {departments.map((d) => (
                  <option key={d.code} value={d.code}>
                    {departmentName(departments, d.code)}
                  </option>
                ))}
              </select>
            </label>
            <ErrorBox error={live.error} />
            {!live.data && !live.error && <Skeleton rows={5} />}
            {live.data?.length === 0 && (
              <Empty icon="biomedical">
                {t(state === "open" ? "biomed.work.none" : "biomed.closed.none")}
              </Empty>
            )}
            {live.data && live.data.length > 0 && (
              <ul className="list">
                {live.data.map((i) => (
                  <li key={i.id} data-intervention={i.number}>
                    <button
                      className={picked === i.id ? "row active" : "row"}
                      aria-current={picked === i.id ? "true" : undefined}
                      onClick={() => onPick(i.id)}
                      data-open-intervention
                    >
                      <span className="item">
                        <strong className="grow">{i.equipment}</strong>
                        <span className={STATUS_FLAG[i.status]} data-status={i.status}>
                          {t(`biomed.status.${i.status}`)}
                        </span>
                      </span>
                      <span>{i.description}</span>
                      <span className="muted">
                        {i.number} · {departmentName(departments, i.departmentCode)} ·{" "}
                        {showTime(state === "open" ? i.reportedAt : (i.closedAt ?? i.reportedAt))}
                      </span>
                      {state === "open" && i.unusable && (
                        <span>
                          <span className="flag critical">{t("biomed.unusable")}</span>
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        }
      >
        {picked ? (
          <InterventionCard
            key={picked}
            id={picked}
            departments={departments}
            onChanged={live.reload}
            onClosed={(message) => {
              setNotice(message);
              onPick(null);
              void live.reload();
            }}
          />
        ) : (
          <Empty icon="biomedical">{t("biomed.pick")}</Empty>
        )}
      </Split>
    </div>
  );
}

const NO_WORK = { workDone: "", provider: "", cost: "", back: "" };

function InterventionCard({
  id,
  departments,
  onChanged,
  onClosed,
}: {
  id: string;
  departments: Department[];
  onChanged: () => Promise<void>;
  onClosed: (message: string) => void;
}): ReactNode {
  const live = useLive(useCallback(() => api<Detail>(`/api/biomedical/interventions/${id}`), [id]));
  const [note, setNote] = useState("");
  const [f, setF] = useState(NO_WORK);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const i = live.data;
  if (!i) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={6} />;
  const open = i.status !== "done" && i.status !== "cancelled";
  const act = async (path: string, body: object, message: string): Promise<boolean> => {
    setError(null);
    setNotice("");
    try {
      await api(`/api/biomedical/interventions/${id}/${path}`, { method: "POST", body });
      setNotice(message);
      await Promise.all([live.reload(), onChanged()]);
      return true;
    } catch (e) {
      setError(e);
      return false;
    }
  };
  const withNote = async (path: string, extra: object, message: string): Promise<void> => {
    if (await act(path, { ...extra, ...(note.trim() ? { note } : {}) }, message)) setNote("");
  };
  const cost = f.cost.replace(/\s/g, "");
  const why =
    f.workDone.trim().length < 5
      ? t("why.text", { n: 5 })
      : cost && !/^\d{1,9}$/.test(cost)
        ? t("why.cost")
        : i.asset && !f.back
          ? t("why.back")
          : null;
  const complete = async (): Promise<void> => {
    const back = f.back !== "no";
    if (
      i.asset &&
      !(await confirmAction(
        t(back ? "biomed.complete.confirmBack" : "biomed.complete.confirmDown", {
          name: i.equipment,
        }),
        t("biomed.complete"),
      ))
    )
      return;
    setError(null);
    try {
      await api(`/api/biomedical/interventions/${id}/complete`, {
        method: "POST",
        body: {
          workDone: f.workDone,
          backInService: back,
          ...(f.provider.trim() ? { provider: f.provider } : {}),
          ...(cost ? { cost: Number(cost) } : {}),
        },
      });
      onClosed(t("biomed.completed", { number: i.number }));
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="stack" data-intervention-card={i.number} data-status={i.status}>
      <div className="row-top">
        <h2>{i.equipment}</h2>
        <span className={STATUS_FLAG[i.status]}>{t(`biomed.status.${i.status}`)}</span>
      </div>
      <p className="muted">
        <span className="code">{i.number}</span> · {t(`biomed.kind.${i.kind}`)} ·{" "}
        {[
          departmentName(departments, i.departmentCode),
          i.asset?.location,
          i.asset?.number ?? t("biomed.notListed"),
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <p>{i.description}</p>
      <p className="muted">
        {t(i.kind === "breakdown" ? "biomed.reportedBy" : "biomed.startedBy", {
          name: i.reportedBy,
          at: showTime(i.reportedAt),
        })}
      </p>
      {open && i.unusable && <Callout tone="warn">{t("biomed.unusable.long")}</Callout>}
      {i.notes.length > 0 && (
        <>
          <h3>{t("biomed.notes")}</h3>
          <ul className="plain" data-notes>
            {i.notes.map((n) => (
              <li key={`${n.at}${n.note}`}>
                <p>{n.note}</p>
                <p className="muted">
                  {n.by} · {showTime(n.at)}
                </p>
              </li>
            ))}
          </ul>
        </>
      )}
      <ErrorBox error={error ?? live.error} />
      <Notice>{notice}</Notice>
      {!open && (
        <div data-closed>
          <h3>{t(i.status === "done" ? "biomed.workDone" : "biomed.cancelled")}</h3>
          <p>{i.workDone ?? i.cancelReason}</p>
          <p className="muted">
            {[
              i.closedBy,
              i.closedAt ? showTime(i.closedAt) : null,
              i.provider,
              i.cost !== null ? fdj(i.cost) : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
      )}
      {open && !i.asset && (
        <Attach
          onAttach={(assetId) => act("attach", { assetId }, t("biomed.attached"))}
          department={i.departmentCode}
        />
      )}
      {open && (
        <div className="form">
          <h3>{t("biomed.follow")}</h3>
          <label>
            {t("biomed.note")}
            <textarea
              rows={2}
              maxLength={1000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              data-note
            />
          </label>
          <div className="actions">
            {i.status !== "in_progress" && (
              <button
                onClick={() =>
                  void withNote("progress", { status: "in_progress" }, t("biomed.progressed"))
                }
                data-progress
              >
                {t(i.status === "open" ? "biomed.take" : "biomed.resume")}
              </button>
            )}
            {i.status !== "waiting" && (
              <Btn
                why={note.trim() ? null : t("why.waiting")}
                onClick={() =>
                  void withNote("progress", { status: "waiting" }, t("biomed.progressed"))
                }
                data-waiting
              >
                {t("biomed.wait")}
              </Btn>
            )}
            <Btn
              why={note.trim() ? null : t("why.note")}
              onClick={() => void withNote("notes", {}, t("biomed.noted"))}
              data-add-note
            >
              {t("biomed.addNote")}
            </Btn>
          </div>
          <h3>{t("biomed.finish")}</h3>
          <label>
            {t("biomed.workDone")} *
            <textarea
              rows={3}
              maxLength={2000}
              value={f.workDone}
              onChange={(e) => setF({ ...f, workDone: e.target.value })}
              data-work-done
            />
          </label>
          <div className="fields">
            <label>
              {t("biomed.provider")}
              <input
                value={f.provider}
                maxLength={120}
                onChange={(e) => setF({ ...f, provider: e.target.value })}
              />
            </label>
            <label>
              {t("biomed.cost")}
              <input
                inputMode="numeric"
                value={f.cost}
                onChange={(e) => setF({ ...f, cost: e.target.value })}
                data-cost
              />
            </label>
            {i.asset && (
              <label>
                {t("biomed.back")} *
                <select
                  value={f.back}
                  onChange={(e) => setF({ ...f, back: e.target.value })}
                  data-back
                >
                  <option value="">{t("biomed.choose")}</option>
                  <option value="yes">{t("biomed.back.yes")}</option>
                  <option value="no">{t("biomed.back.no")}</option>
                </select>
              </label>
            )}
          </div>
          <div className="actions">
            <Btn className="primary" why={why} onClick={() => void complete()} data-complete>
              {t("biomed.complete")}
            </Btn>
            <button className="ghost" onClick={() => setCancelling(true)} data-cancel>
              {t("biomed.cancel")}
            </button>
          </div>
        </div>
      )}
      {cancelling && (
        <VoidDialog
          path={`/api/biomedical/interventions/${id}/cancel`}
          title={t("biomed.cancel.title", { number: i.number })}
          onClose={() => setCancelling(false)}
          help={t("biomed.cancel.help")}
          action={t("biomed.cancel")}
          onDone={async () => {
            onClosed(t("biomed.cancelDone", { number: i.number }));
          }}
        />
      )}
    </div>
  );
}

/** Un appareil signalé par son nom : le retrouver à l'inventaire. */
function Attach({
  department,
  onAttach,
}: {
  department: string;
  onAttach: (assetId: string) => Promise<boolean>;
}): ReactNode {
  const [all, setAll] = useState(false);
  const [asset, setAsset] = useState("");
  const live = useLiveFor(
    useCallback(
      async () =>
        (
          await api<{
            assets: { id: string; number: string; name: string; location: string | null }[];
          }>(
            `/api/biomedical/assets?limit=500${all ? "" : `&department=${encodeURIComponent(department)}`}`,
          )
        ).assets,
      [all, department],
    ),
  );
  return (
    <div className="form" data-attach>
      <h3>{t("biomed.attach")}</h3>
      <p className="muted">{t("biomed.attach.help")}</p>
      <ErrorBox error={live.error} />
      <label>
        {t("biomed.asset")}
        <select value={asset} onChange={(e) => setAsset(e.target.value)} data-attach-asset>
          <option value="">{t("biomed.chooseAsset")}</option>
          {live.data?.map((a) => (
            <option key={a.id} value={a.id}>
              {[a.name, a.location, a.number].filter(Boolean).join(" · ")}
            </option>
          ))}
        </select>
      </label>
      <label className="checks">
        <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
        {t("biomed.attach.all")}
      </label>
      <div className="actions">
        <Btn
          why={asset ? null : t("why.equipment")}
          onClick={() => void onAttach(asset)}
          data-attach-do
        >
          {t("biomed.attach.do")}
        </Btn>
      </div>
    </div>
  );
}

const HORIZONS = [30, 90, 365] as const;

function Due({
  departments,
  onStarted,
}: {
  departments: Department[];
  onStarted: (id: string) => void;
}): ReactNode {
  const [days, setDays] = useState<number>(30);
  const [error, setError] = useState<unknown>(null);
  const live = useLiveFor(
    useCallback(
      () =>
        api<{ today: string; plans: (Plan & { late: boolean })[] }>(
          `/api/biomedical/due?days=${days}`,
        ),
      [days],
    ),
    60_000,
  );
  useEffect(() => setError(null), [days]);
  const start = async (plan: Plan): Promise<void> => {
    setError(null);
    try {
      onStarted(
        (await api<{ id: string }>(`/api/biomedical/plans/${plan.id}/start`, { method: "POST" }))
          .id,
      );
    } catch (e) {
      setError(e);
    }
  };
  const plans = live.data?.plans;
  return (
    <div className="card stack">
      <label>
        {t("biomed.due.until")}
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} data-horizon>
          {HORIZONS.map((n) => (
            <option key={n} value={n}>
              {t("biomed.due.days", { n })}
            </option>
          ))}
        </select>
      </label>
      <ErrorBox error={error ?? live.error} />
      {!plans && !live.error && <Skeleton rows={5} />}
      {plans?.length === 0 && <Empty icon="biomedical">{t("biomed.due.none")}</Empty>}
      {plans && plans.length > 0 && (
        <ScrollTable>
          <table className="table">
            <thead>
              <tr>
                <th>{t("biomed.due.on")}</th>
                <th>{t("biomed.asset")}</th>
                <th>{t("biomed.maintenance")}</th>
                <th>{t("biomed.action")}</th>
              </tr>
            </thead>
            <tbody>
              {plans.map((p) => (
                <tr key={p.id} data-due={p.assetNumber}>
                  <td className="nowrap" data-label={t("biomed.due.on")}>
                    {showDate(p.nextDueOn)}{" "}
                    {p.late && <span className="flag critical">{t("biomed.late")}</span>}
                  </td>
                  <td data-label={t("biomed.asset")}>
                    {p.assetName}
                    <br />
                    <span className="muted">
                      <span className="code">{p.assetNumber}</span> ·{" "}
                      {departmentName(departments, p.departmentCode)}
                    </span>
                  </td>
                  <td data-label={t("biomed.maintenance")}>
                    {p.label}
                    <br />
                    <span className="muted">{everyText(p)}</span>
                  </td>
                  <td data-label={t("biomed.action")}>
                    {p.openNumber ? (
                      <span className="badge">{t("biomed.running", { number: p.openNumber })}</span>
                    ) : (
                      <button onClick={() => void start(p)} data-start-plan>
                        {t("biomed.start")}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      )}
    </div>
  );
}
