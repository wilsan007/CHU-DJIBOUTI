import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, can } from "../../api.ts";
import {
  CarerSelect,
  isFree,
  localStamp,
  localTime,
  periodBody,
  PeriodFields,
  today,
  useCarers,
  useRun,
  validPeriod,
  WithReason,
  type Period,
} from "../../inpatient.tsx";
import { label, t } from "../../i18n.ts";
import { Btn, Empty, ErrorBox, Notice, Skeleton, fdj, useLive } from "../../ui.tsx";

interface Session {
  id: string;
  therapist: { name: string };
  startsAt: string;
  endsAt: string;
  status: "planned" | "done" | "missed" | "cancelled";
  note: string | null;
}
interface Program {
  id: string;
  orderNumber: string;
  orderStatus: string;
  actLabel: string;
  goals: string;
  sessionsPlanned: number;
  status: "active" | "done" | "stopped";
  stopReason: string | null;
  prescribedBy: string | null;
  sessions: Session[];
}
interface Act {
  code: string;
  labelFr: string;
  labelAr: string;
  tariff: number;
  departmentCode: string;
}

export function Rehab({ stayId, open }: { stayId: string; open: boolean }): ReactNode {
  const live = useLive(
    useCallback(
      async () => (await api<{ programs: Program[] }>(`/api/stays/${stayId}/rehab`)).programs,
      [stayId],
    ),
    10_000,
  );
  const { error, notice, run } = useRun(live.reload);
  return (
    <div className="stack" data-rehab>
      {open && can("inpatient:prescribe") && <NewProgram stayId={stayId} run={run} />}
      <ErrorBox error={error ?? live.error} />
      <Notice keep>{notice}</Notice>
      {!live.data && !live.error && <Skeleton rows={3} />}
      {live.data?.length === 0 && <Empty icon="user">{t("rehab.empty")}</Empty>}
      {live.data?.map((p) => (
        <ProgramCard key={p.id} program={p} open={open} run={run} />
      ))}
    </div>
  );
}
type Run = ReturnType<typeof useRun>["run"];

function NewProgram({ stayId, run }: { stayId: string; run: Run }): ReactNode {
  const [acts, setActs] = useState<Act[] | null>(null);
  const [f, setF] = useState({ act: "", sessions: "", goals: "" });
  useEffect(() => {
    api<Act[]>("/api/catalog/acts")
      .then((list) => setActs(list.filter((a) => a.departmentCode === "REEDU")))
      .catch(() => setActs([]));
  }, []);
  const n = Number(f.sessions);
  const act = acts?.find((a) => a.code === f.act);
  if (acts?.length === 0) return <p className="callout info">{t("rehab.noActs")}</p>;
  return (
    <div className="block form">
      <h3>{t("rehab.new")}</h3>
      <div className="care-grid">
        <label>
          {t("rehab.act")}
          <select value={f.act} onChange={(e) => setF({ ...f, act: e.target.value })}>
            <option value="">{t("plan.choose")}</option>
            {acts?.map((a) => (
              <option key={a.code} value={a.code}>
                {label(a.labelFr, a.labelAr)} · {fdj(a.tariff)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("rehab.sessions")}
          <input
            inputMode="numeric"
            value={f.sessions}
            onChange={(e) => setF({ ...f, sessions: e.target.value })}
          />
        </label>
      </div>
      <label>
        {t("rehab.goals")}
        <textarea
          rows={2}
          value={f.goals}
          onChange={(e) => setF({ ...f, goals: e.target.value })}
        />
      </label>
      <div className="actions">
        {act && n > 0 && <strong className="grow">{fdj(act.tariff * n)}</strong>}
        <Btn
          className="primary"
          data-new-rehab
          why={
            !f.act || !Number.isInteger(n) || n < 1 || n > 50 || f.goals.trim().length < 3
              ? t("rehab.why")
              : null
          }
          onClick={() =>
            void run(async () => {
              const r = await api<{ orderNumber: string }>(`/api/stays/${stayId}/rehab`, {
                method: "POST",
                body: { actCode: f.act, sessions: n, goals: f.goals.trim() },
              });
              setF({ act: "", sessions: "", goals: "" });
              return t("hosp.order.sent", { number: r.orderNumber });
            })
          }
        >
          {t("rehab.prescribe")}
        </Btn>
      </div>
    </div>
  );
}

function ProgramCard({
  program: p,
  open,
  run,
}: {
  program: Program;
  open: boolean;
  run: Run;
}): ReactNode {
  const used = p.sessions.filter((s) => s.status === "planned" || s.status === "done").length;
  const done = p.sessions.filter((s) => s.status === "done").length;
  const work = can("stay:admit") && open && p.status === "active";
  return (
    <div className="block" data-program={p.status}>
      <p className="row-top">
        <strong>{p.actLabel}</strong>
        <span className="code">{p.orderNumber}</span>
      </p>
      <p dir="auto">{p.goals}</p>
      <p className="row-flags">
        <span className="badge">{t("rehab.progress", { done, total: p.sessionsPlanned })}</span>
        <span className="badge">{t(`rehab.status.${p.status}`)}</span>
        {p.orderStatus === "awaiting_payment" && (
          <span className="badge unpaid">{t("hosp.order.status.awaiting_payment")}</span>
        )}
        <span className="muted">{p.stopReason ?? p.prescribedBy}</span>
      </p>
      <ul className="plain">
        {p.sessions.map((s) => (
          <li key={s.id} className="item" data-session={s.status}>
            <span className="grow">
              {localStamp(s.startsAt)}–{localTime(s.endsAt)} · {s.therapist.name}
              {s.note && (
                <>
                  <br />
                  <span className="muted" dir="auto">
                    {s.note}
                  </span>
                </>
              )}
            </span>
            <span className={s.status === "done" ? "flag ok" : "badge"}>
              {t(`rehab.session.${s.status}`)}
            </span>
            {work &&
              s.status === "planned" &&
              (["done", "missed", "cancelled"] as const)
                .filter((o) => o !== "done" || new Date(s.startsAt) <= new Date())
                .map((outcome) => (
                  <WithReason
                    key={outcome}
                    action={t(`rehab.close.${outcome}`)}
                    label={outcome === "done" ? t("rehab.note") : t("common.reason")}
                    onConfirm={(note) =>
                      run(async () => {
                        await api(`/api/rehab/sessions/${s.id}/close`, {
                          method: "POST",
                          body: { outcome, note },
                        });
                        return t("rehab.saved");
                      })
                    }
                  />
                ))}
          </li>
        ))}
      </ul>
      {work && used < p.sessionsPlanned && (
        <PlanSession program={p} run={run} paid={p.orderStatus !== "awaiting_payment"} />
      )}
      {open && p.status === "active" && can("inpatient:prescribe") && (
        <WithReason
          danger
          action={t("rehab.stop")}
          onConfirm={(reason) =>
            run(async () => {
              await api(`/api/rehab/programs/${p.id}/stop`, { method: "POST", body: { reason } });
              return t("rehab.stopped");
            })
          }
        />
      )}
    </div>
  );
}

function PlanSession({
  program,
  paid,
  run,
}: {
  program: Program;
  paid: boolean;
  run: Run;
}): ReactNode {
  const [period, setPeriod] = useState<Period>({ date: today(), from: "", to: "" });
  const [who, setWho] = useState("");
  const { carers, error } = useCarers("rehab", "REEDU", period);
  if (!paid) return <p className="muted">{t("rehab.unpaid")}</p>;
  return (
    <div className="form" data-plan-session>
      <h4>{t("rehab.plan")}</h4>
      <PeriodFields value={period} onChange={setPeriod} />
      <CarerSelect
        label={t("rehab.therapist")}
        carers={carers}
        categories={["nurse", "care_assistant", "physician", "midwife"]}
        value={who}
        onChange={setWho}
      />
      <ErrorBox error={error} />
      <Btn
        className="primary"
        why={
          !validPeriod(period)
            ? t("plan.why.period")
            : !isFree(carers, who)
              ? t("plan.why.person")
              : null
        }
        onClick={() =>
          void run(async () => {
            await api(`/api/rehab/programs/${program.id}/sessions`, {
              method: "POST",
              body: { therapistId: who, ...periodBody(period) },
            });
            setWho("");
            return t("rehab.planned");
          })
        }
      >
        {t("rehab.plan")}
      </Btn>
    </div>
  );
}
