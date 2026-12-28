import { useCallback, useState, type ReactNode } from "react";
import { api, can } from "../api.ts";
import {
  CarerSelect,
  DayPicker,
  isFree,
  localTime,
  periodBody,
  PeriodFields,
  today,
  useCarers,
  useRun,
  validPeriod,
  WithReason,
  type Period,
} from "../inpatient.tsx";
import { t } from "../i18n.ts";
import { Btn, Empty, ErrorBox, Notice, PatientBand, Skeleton, Split, useLive } from "../ui.tsx";
import { Notes } from "./stay/Notes.tsx";

interface Round {
  id: string;
  ward: string;
  doctor: { id: string; name: string };
  nurse: { id: string; name: string } | null;
  startsAt: string;
  endsAt: string;
  status: "planned" | "done" | "cancelled";
  closingNote: string | null;
}
/** Prévue, en cours, ou heure passée sans avoir été terminée : trois situations que le soignant doit distinguer. */
const phase = (r: Round): string => {
  if (r.status !== "planned") return r.status;
  const now = Date.now();
  if (now < Date.parse(r.startsAt)) return "planned";
  return now < Date.parse(r.endsAt) ? "running" : "late";
};
const PHASE_CLASS: Record<string, string> = { running: "badge go", late: "badge unpaid" };

interface RoundDetail extends Round {
  patients: {
    stayId: string;
    number: string;
    bedCode: string;
    bedLabel: string;
    status: string;
    patient: { name: string; identifier: string; deceasedAt?: string | null } | null;
    seenAt: string | null;
    activeTreatments: number;
    lateDoses: number;
  }[];
}

/** Tournées du jour : planifiées avec des soignants libres, puis patient par patient. */
export function Rounds({ onOpen }: { onOpen: (stayId: string) => void }): ReactNode {
  const [date, setDate] = useState(today());
  const [picked, setPicked] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const live = useLive(
    useCallback(
      async () => (await api<{ rounds: Round[] }>(`/api/rounds?date=${date}`)).rounds,
      [date],
    ),
    10_000,
  );
  return (
    <Split
      picked={creating ? "new" : picked}
      list={
        <>
          <DayPicker
            date={date}
            onChange={(d) => {
              setDate(d);
              setPicked(null);
            }}
          />
          {can("stay:manage") && (
            <button
              className="primary"
              data-new-round
              onClick={() => {
                setCreating(true);
                setPicked(null);
              }}
            >
              {t("round.new")}
            </button>
          )}
          <ErrorBox error={live.error} />
          {!live.data && !live.error && <Skeleton />}
          {live.data?.length === 0 && <Empty icon="doctor">{t("round.empty")}</Empty>}
          <ul className="list">
            {live.data?.map((r) => (
              <li key={r.id}>
                <button
                  className={picked === r.id ? "row active" : "row"}
                  data-round={r.status}
                  onClick={() => {
                    setCreating(false);
                    setPicked(r.id);
                  }}
                >
                  <span className="row-top">
                    <strong>{r.ward}</strong>
                    <span className="code">
                      {localTime(r.startsAt)}–{localTime(r.endsAt)}
                    </span>
                  </span>
                  <span className="row-flags">
                    <span className={PHASE_CLASS[phase(r)] ?? "badge"} data-phase={phase(r)}>
                      {t(`round.status.${phase(r)}`)}
                    </span>
                    <span className="muted">{r.doctor.name}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      }
    >
      {creating ? (
        <NewRound
          date={date}
          onDone={async (r) => {
            setCreating(false);
            setDate(r.day);
            setPicked(r.id);
            await live.reload();
          }}
          onCancel={() => setCreating(false)}
        />
      ) : picked ? (
        <RoundPanel key={picked} id={picked} onChanged={live.reload} onOpen={onOpen} />
      ) : (
        <Empty icon="doctor" big>
          {t("round.pick")}
        </Empty>
      )}
    </Split>
  );
}

function NewRound({
  date,
  onDone,
  onCancel,
}: {
  date: string;
  onDone: (r: { id: string; day: string }) => Promise<void>;
  onCancel: () => void;
}): ReactNode {
  const beds = useLive(
    useCallback(
      async () => (await api<{ beds: { ward: string; active: boolean }[] }>("/api/beds")).beds,
      [],
    ),
  );
  const wards = [...new Set((beds.data ?? []).filter((b) => b.active).map((b) => b.ward))];
  const [ward, setWard] = useState("");
  const [period, setPeriod] = useState<Period>({
    date: date < today() ? today() : date,
    from: "",
    to: "",
  });
  const [doctor, setDoctor] = useState("");
  const [nurse, setNurse] = useState("");
  const { carers, error: carersError } = useCarers("round", "HOSP", period);
  const { error, run } = useRun();
  const why = !ward
    ? t("round.why.ward")
    : !validPeriod(period)
      ? t("plan.why.period")
      : !isFree(carers, doctor) || (nurse !== "" && !isFree(carers, nurse))
        ? t("plan.why.person")
        : null;
  return (
    <div className="form" data-round-form>
      <h2>{t("round.new")}</h2>
      <label>
        {t("round.ward")}
        <select value={ward} onChange={(e) => setWard(e.target.value)}>
          <option value="">{t("plan.choose")}</option>
          {wards.map((w) => (
            <option key={w}>{w}</option>
          ))}
        </select>
      </label>
      <PeriodFields value={period} onChange={setPeriod} />
      <CarerSelect
        label={t("round.doctor")}
        carers={carers}
        categories={["physician"]}
        value={doctor}
        onChange={setDoctor}
      />
      <CarerSelect
        label={t("round.nurse")}
        carers={carers}
        categories={["nurse", "midwife", "care_assistant"]}
        value={nurse}
        onChange={setNurse}
      />
      <p className="muted">{t("plan.rule")}</p>
      <ErrorBox error={error ?? carersError ?? beds.error} />
      <div className="actions">
        <Btn
          className="primary"
          why={why}
          data-save-round
          onClick={() =>
            void run(async () => {
              const r = await api<{ id: string }>("/api/rounds", {
                method: "POST",
                body: {
                  ward,
                  doctorId: doctor,
                  ...(nurse ? { nurseId: nurse } : {}),
                  ...periodBody(period),
                },
              });
              await onDone({ id: r.id, day: period.date });
            })
          }
        >
          {t("round.plan")}
        </Btn>
        <button className="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}

function RoundPanel({
  id,
  onChanged,
  onOpen,
}: {
  id: string;
  onChanged: () => Promise<void>;
  onOpen: (stayId: string) => void;
}): ReactNode {
  const live = useLive(
    useCallback(() => api<RoundDetail>(`/api/rounds/${id}`), [id]),
    10_000,
  );
  const [stay, setStay] = useState<string | null>(null);
  const { error, notice, run } = useRun(async () => {
    await live.reload();
    await onChanged();
  });
  const r = live.data;
  if (!r) return live.error ? <ErrorBox error={live.error} /> : <Skeleton />;
  const unseen = r.patients.filter((p) => !p.seenAt).length;
  const close = (action: "finish" | "cancel", body: unknown): Promise<boolean> =>
    run(async () => {
      await api(`/api/rounds/${id}/${action}`, { method: "POST", body });
      return t(`round.done.${action}`);
    });
  const active = r.status === "planned";
  return (
    <div className="form" data-round-panel={r.status}>
      <h2>
        {r.ward}{" "}
        <span className="badge">
          {localTime(r.startsAt)}–{localTime(r.endsAt)}
        </span>{" "}
        <span className={PHASE_CLASS[phase(r)] ?? "badge"}>{t(`round.status.${phase(r)}`)}</span>
      </h2>
      <p className="muted">
        {r.doctor.name}
        {r.nurse ? ` · ${r.nurse.name}` : ""}
        {r.closingNote ? ` · ${r.closingNote}` : ""}
      </p>
      <ErrorBox error={error ?? live.error} />
      <Notice>{notice}</Notice>
      {r.patients.length === 0 && <Empty icon="hosp">{t("round.noPatients")}</Empty>}
      <ul className="plain">
        {r.patients.map((p) => (
          <li key={p.stayId} className="block" data-round-patient={p.seenAt ? "seen" : "unseen"}>
            <p className="row-top">
              <strong>
                {p.bedLabel} · {p.patient?.name}
              </strong>
              <span className={p.seenAt ? "flag ok" : "badge unpaid"}>
                {p.seenAt ? t("round.seen", { at: localTime(p.seenAt) }) : t("round.unseen")}
              </span>
            </p>
            <p className="row-flags">
              <span className="muted">{t("round.treatments", { n: p.activeTreatments })}</span>
              {p.lateDoses > 0 && (
                <span className="flag critical">{t("round.late", { n: p.lateDoses })}</span>
              )}
            </p>
            <div className="actions">
              {active && (
                <button
                  aria-expanded={stay === p.stayId}
                  data-visit
                  onClick={() => setStay(stay === p.stayId ? null : p.stayId)}
                >
                  {can("inpatient:prescribe") ? t("round.visit") : t("round.readNotes")}
                </button>
              )}
              <button className="ghost" data-open-stay onClick={() => onOpen(p.stayId)}>
                {t("round.open")}
              </button>
            </div>
            {stay === p.stayId && (
              <>
                <PatientBand
                  name={p.patient?.name}
                  id={p.patient?.identifier}
                  meta={p.number}
                  deceasedAt={p.patient?.deceasedAt}
                />
                <Notes
                  stayId={p.stayId}
                  open={active}
                  roundId={r.id}
                  onSaved={async () => {
                    await live.reload();
                  }}
                />
              </>
            )}
          </li>
        ))}
      </ul>
      {active && can("stay:manage") && (
        <div className="actions end-action">
          {unseen > 0 ? (
            <WithReason
              primary
              action={t("round.finish")}
              label={t("round.finishWhy", { n: unseen })}
              onConfirm={(note) => close("finish", { note })}
            />
          ) : (
            <button className="primary" data-finish-round onClick={() => void close("finish", {})}>
              {t("round.finish")}
            </button>
          )}
          <WithReason
            danger
            action={t("round.cancel")}
            onConfirm={(reason) => close("cancel", { reason })}
          />
        </div>
      )}
    </div>
  );
}
