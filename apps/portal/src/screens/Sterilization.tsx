import { useCallback, useState, type ReactNode } from "react";
import { api, can } from "../api.ts";
import { localStamp, showDay, today, useRun, WithReason } from "../inpatient.tsx";
import { label, t } from "../i18n.ts";
import {
  Capped,
  Btn,
  Empty,
  ErrorBox,
  Notice,
  PageHead,
  Skeleton,
  Split,
  Tabs,
  useLive,
} from "../ui.tsx";

interface Tray {
  code: string;
  labelFr: string;
  labelAr: string;
  status: "dirty" | "in_cycle" | "sterile" | "in_use" | "retired";
  cycleNumber: string | null;
  sterileUntil: string | null;
  expired: boolean;
}
interface Cycle {
  id: string;
  number: string;
  machine: string;
  program: string;
  status: "running" | "released" | "rejected";
  startedBy: string | null;
  startedAt: string;
  physicalOk: boolean | null;
  chemicalOk: boolean | null;
  biological: "ok" | "failed" | "not_done" | null;
  note: string | null;
  finishedBy: string | null;
  finishedAt: string | null;
  trays: string[];
}
interface CycleDetail extends Cycle {
  uses: {
    tray: string;
    operation: {
      number: string;
      startedAt: string | null;
      patient: { name: string; identifier: string } | null;
    } | null;
  }[];
}
type Run = ReturnType<typeof useRun>["run"];

const useTrays = () =>
  useLive(
    useCallback(async () => (await api<{ trays: Tray[] }>("/api/sterilization/trays")).trays, []),
    10_000,
  );

/** Stérilisation : plateaux, cycles et traçabilité jusqu'au patient opéré. */
export function Sterilization(): ReactNode {
  const [tab, setTab] = useState<"trays" | "cycles">("trays");
  return (
    <section>
      <PageHead title={t("steri.title")} sub={t("steri.intro")} />
      <Tabs
        name={t("steri.title")}
        tabs={["trays", "cycles"] as const}
        current={tab}
        onPick={setTab}
        label={(x) => t(`steri.tab.${x}`)}
      />
      {tab === "trays" ? <Trays /> : <Cycles />}
    </section>
  );
}

function Trays(): ReactNode {
  const live = useTrays();
  const { error, notice, run } = useRun(live.reload);
  const [f, setF] = useState({ code: "", labelFr: "", labelAr: "" });
  return (
    <div className="cols wide-first">
      <div className="card">
        <ErrorBox error={error ?? live.error} />
        <Notice>{notice}</Notice>
        {!live.data && !live.error && <Skeleton />}
        {live.data?.length === 0 && <Empty icon="sterilization">{t("steri.noTrays")}</Empty>}
        <ul className="plain">
          {live.data?.map((x) => (
            <li key={x.code} className="item" data-tray={x.code} data-tray-status={x.status}>
              <span className="grow">
                <strong className="code">{x.code}</strong> {label(x.labelFr, x.labelAr)}
                <br />
                <span className="muted">
                  {x.sterileUntil && t("steri.until", { date: showDay(x.sterileUntil) })}
                  {x.cycleNumber ? ` · ${x.cycleNumber}` : ""}
                </span>
              </span>
              <span
                className={
                  x.expired ? "flag critical" : x.status === "sterile" ? "flag ok" : "badge"
                }
              >
                {x.expired ? t("steri.expired") : t(`steri.status.${x.status}`)}
              </span>
              {can("sterilization:manage") && (x.status === "sterile" || x.status === "dirty") && (
                <>
                  {x.status === "sterile" && (
                    <StatusButton tray={x} status="dirty" run={run} action={t("steri.toDirty")} />
                  )}
                  <StatusButton tray={x} status="retired" run={run} action={t("steri.retire")} />
                </>
              )}
              {can("sterilization:manage") && x.status === "retired" && (
                <StatusButton tray={x} status="dirty" run={run} action={t("steri.restore")} />
              )}
            </li>
          ))}
        </ul>
      </div>
      {can("sterilization:manage") && (
        <div className="card form" data-new-tray>
          <h2>{t("steri.newTray")}</h2>
          <label>
            {t("steri.code")}
            <input
              value={f.code}
              dir="ltr"
              onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })}
            />
          </label>
          <label>
            {t("steri.labelFr")}
            <input value={f.labelFr} onChange={(e) => setF({ ...f, labelFr: e.target.value })} />
          </label>
          <label>
            {t("steri.labelAr")}
            <input
              value={f.labelAr}
              dir="rtl"
              lang="ar"
              onChange={(e) => setF({ ...f, labelAr: e.target.value })}
            />
          </label>
          <Btn
            className="primary"
            why={
              !f.code.trim() || f.labelFr.trim().length < 2 || f.labelAr.trim().length < 2
                ? t("why.fields")
                : null
            }
            onClick={() =>
              void run(async () => {
                await api("/api/sterilization/trays", { method: "POST", body: f });
                setF({ code: "", labelFr: "", labelAr: "" });
                return t("steri.trayAdded");
              })
            }
          >
            {t("steri.addTray")}
          </Btn>
        </div>
      )}
    </div>
  );
}

const StatusButton = ({
  tray,
  status,
  action,
  run,
}: {
  tray: Tray;
  status: "dirty" | "retired";
  action: string;
  run: Run;
}): ReactNode => (
  <WithReason
    danger={status === "retired"}
    action={action}
    onConfirm={(reason) =>
      run(async () => {
        await api(`/api/sterilization/trays/${encodeURIComponent(tray.code)}/status`, {
          method: "POST",
          body: { status, reason },
        });
        return t("steri.trayChanged");
      })
    }
  />
);

function Cycles(): ReactNode {
  const live = useLive(
    useCallback(
      async () => (await api<{ cycles: Cycle[] }>("/api/sterilization/cycles")).cycles,
      [],
    ),
    10_000,
  );
  const [picked, setPicked] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  return (
    <Split
      picked={creating ? "new" : picked}
      list={
        <>
          {can("sterilization:manage") && (
            <button
              className="primary"
              data-new-cycle
              onClick={() => {
                setCreating(true);
                setPicked(null);
              }}
            >
              {t("steri.newCycle")}
            </button>
          )}
          <ErrorBox error={live.error} />
          <Capped list="cycles" count={live.data?.length} />
          {!live.data && !live.error && <Skeleton />}
          {live.data?.length === 0 && <Empty icon="sterilization">{t("steri.noCycles")}</Empty>}
          <ul className="list">
            {live.data?.map((c) => (
              <li key={c.id}>
                <button
                  className={picked === c.id ? "row active" : "row"}
                  data-cycle={c.status}
                  onClick={() => {
                    setCreating(false);
                    setPicked(c.id);
                  }}
                >
                  <span className="row-top">
                    <strong>{c.machine}</strong>
                    <span className="code">{c.number}</span>
                  </span>
                  <span className="row-flags">
                    <span
                      className={
                        c.status === "released"
                          ? "flag ok"
                          : c.status === "rejected"
                            ? "flag critical"
                            : "badge go"
                      }
                    >
                      {t(`steri.cycle.${c.status}`)}
                    </span>
                    <span className="muted">{localStamp(c.startedAt)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      }
    >
      {creating ? (
        <NewCycle
          onDone={async (id) => {
            setCreating(false);
            setPicked(id);
            await live.reload();
          }}
          onCancel={() => setCreating(false)}
        />
      ) : picked ? (
        <CyclePanel key={picked} id={picked} onChanged={live.reload} />
      ) : (
        <Empty icon="sterilization" big>
          {t("steri.pickCycle")}
        </Empty>
      )}
    </Split>
  );
}

function NewCycle({
  onDone,
  onCancel,
}: {
  onDone: (id: string) => Promise<void>;
  onCancel: () => void;
}): ReactNode {
  const trays = useTrays();
  const [f, setF] = useState({ machine: "", program: "" });
  const [picked, setPicked] = useState<string[]>([]);
  const { error, run } = useRun();
  const ready = (trays.data ?? []).filter((x) => x.status === "dirty" || x.expired);
  return (
    <div className="form" data-cycle-form>
      <h2>{t("steri.newCycle")}</h2>
      <label>
        {t("steri.machine")}
        <input value={f.machine} onChange={(e) => setF({ ...f, machine: e.target.value })} />
      </label>
      <label>
        {t("steri.program")}
        <input value={f.program} onChange={(e) => setF({ ...f, program: e.target.value })} />
      </label>
      <fieldset className="order-group">
        <legend>{t("steri.traysToDo")}</legend>
        {trays.data && ready.length === 0 && <p className="muted">{t("steri.nothingToDo")}</p>}
        <ul className="checks two">
          {ready.map((x) => (
            <li key={x.code}>
              <label>
                <input
                  type="checkbox"
                  checked={picked.includes(x.code)}
                  onChange={(e) =>
                    setPicked(
                      e.target.checked ? [...picked, x.code] : picked.filter((c) => c !== x.code),
                    )
                  }
                />
                <span className="grow">
                  {x.code} · {label(x.labelFr, x.labelAr)}
                </span>
              </label>
            </li>
          ))}
        </ul>
      </fieldset>
      <ErrorBox error={error ?? trays.error} />
      <div className="actions">
        <Btn
          className="primary"
          data-start-cycle
          why={
            !f.machine.trim() || !f.program.trim()
              ? t("why.fields")
              : picked.length === 0
                ? t("steri.why.trays")
                : null
          }
          onClick={() =>
            void run(async () => {
              const c = await api<{ id: string }>("/api/sterilization/cycles", {
                method: "POST",
                body: { ...f, trays: picked },
              });
              await onDone(c.id);
            })
          }
        >
          {t("steri.start")}
        </Btn>
        <button className="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}

function CyclePanel({ id, onChanged }: { id: string; onChanged: () => Promise<void> }): ReactNode {
  const live = useLive(
    useCallback(() => api<CycleDetail>(`/api/sterilization/cycles/${id}`), [id]),
  );
  const { error, notice, run } = useRun(async () => {
    await live.reload();
    await onChanged();
  });
  const c = live.data;
  if (!c) return live.error ? <ErrorBox error={live.error} /> : <Skeleton />;
  const result = (ok: boolean | null): string =>
    ok === null ? "—" : ok ? t("steri.ok") : t("steri.notOk");
  return (
    <div className="form" data-cycle-panel={c.status}>
      <h2>
        {c.machine} <span className="code">{c.number}</span>
      </h2>
      <p className="muted">
        {c.program} · {localStamp(c.startedAt)} · {c.startedBy}
      </p>
      <p>
        {t("steri.trays")} : <strong>{c.trays.join(", ")}</strong>
      </p>
      <ErrorBox error={error ?? live.error} />
      <Notice>{notice}</Notice>
      {c.status === "running" && can("sterilization:manage") && (
        <FinishCycle
          onFinish={(body) =>
            run(async () => {
              const r = await api<Cycle>(`/api/sterilization/cycles/${id}/finish`, {
                method: "POST",
                body,
              });
              return t(`steri.done.${r.status}`);
            })
          }
        />
      )}
      {c.finishedAt && (
        <>
          <ul className="plain">
            <li className="item">
              <span className="grow">{t("steri.physical")}</span>
              <strong>{result(c.physicalOk)}</strong>
            </li>
            <li className="item">
              <span className="grow">{t("steri.chemical")}</span>
              <strong>{result(c.chemicalOk)}</strong>
            </li>
            <li className="item">
              <span className="grow">{t("steri.biological")}</span>
              <strong>{t(`steri.bio.${c.biological}`)}</strong>
            </li>
          </ul>
          <p className="muted">
            {localStamp(c.finishedAt)} · {c.finishedBy}
            {c.note ? ` · ${c.note}` : ""}
          </p>
          <h3>{t("steri.uses")}</h3>
          {c.uses.length === 0 && <p className="muted">{t("steri.noUses")}</p>}
          <ul className="plain" data-uses>
            {c.uses.map((u) => (
              <li key={`${u.tray}${u.operation?.number}`} className="item">
                <span className="grow">
                  {u.operation?.patient?.name}{" "}
                  <span className="code">{u.operation?.patient?.identifier}</span>
                </span>
                <span className="code">{u.operation?.number}</span>
                <span className="badge">{u.tray}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {c.status === "released" && can("sterilization:manage") && (
        <WithReason
          danger
          action={t("steri.recall")}
          label={t("steri.recallWhy")}
          onConfirm={(note) =>
            run(async () => {
              await api(`/api/sterilization/cycles/${id}/recall`, {
                method: "POST",
                body: { note },
              });
              return t("steri.recalled");
            })
          }
        />
      )}
    </div>
  );
}

function FinishCycle({ onFinish }: { onFinish: (body: unknown) => Promise<boolean> }): ReactNode {
  const [f, setF] = useState({ physical: "", chemical: "", biological: "", until: "", note: "" });
  const all = f.physical !== "" && f.chemical !== "" && f.biological !== "";
  const ok = all && f.physical === "ok" && f.chemical === "ok" && f.biological !== "failed";
  const pick = (key: "physical" | "chemical" | "biological", options: string[]): ReactNode => (
    <label>
      {t(`steri.${key}`)}
      <select value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })}>
        <option value="">{t("plan.choose")}</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {t(`steri.bio.${o}`)}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="block form" data-finish-cycle>
      <h3>{t("steri.finish")}</h3>
      <div className="care-grid">
        {pick("physical", ["ok", "failed"])}
        {pick("chemical", ["ok", "failed"])}
        {pick("biological", ["not_done", "ok", "failed"])}
      </div>
      {ok && (
        <label>
          {t("steri.untilField")}
          <input
            type="date"
            min={today()}
            value={f.until}
            onChange={(e) => setF({ ...f, until: e.target.value })}
          />
        </label>
      )}
      <label>
        {all && !ok ? t("steri.noteRequired") : t("steri.note")}
        <input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
      </label>
      {all && !ok && <p className="warn">{t("steri.willReject")}</p>}
      <Btn
        className="primary"
        why={
          !all
            ? t("steri.why.controls")
            : ok && !f.until
              ? t("steri.why.until")
              : !ok && f.note.trim().length < 3
                ? t("why.reason", { n: 3 })
                : null
        }
        onClick={() =>
          void onFinish({
            physicalOk: f.physical === "ok",
            chemicalOk: f.chemical === "ok",
            biological: f.biological,
            ...(ok ? { sterileUntil: f.until } : {}),
            ...(f.note.trim() ? { note: f.note.trim() } : {}),
          })
        }
      >
        {t("steri.finish")}
      </Btn>
    </div>
  );
}
