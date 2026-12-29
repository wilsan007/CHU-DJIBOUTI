import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, can, type Me, untilLoaded } from "../api.ts";
import { BedTree, Spot, placeName } from "../beds.tsx";
import { DepartmentPicker, useDepartment } from "../department.tsx";
import { label, t } from "../i18n.ts";
import {
  Capped,
  Allergies,
  Btn,
  Callout,
  Empty,
  ErrorBox,
  Notice,
  PageHead,
  PatientBand,
  SearchBox,
  Skeleton,
  Split,
  Tabs,
  confirmAction,
  fdj,
  useLive,
} from "../ui.tsx";
import { DeclareButton } from "../deaths.tsx";
import { IsolationFlags, useIsolations } from "../quality.tsx";
import { ImagingReports, Notifications, Results } from "./Doctor.tsx";
import { PaperMark, usePaperMarks } from "../downtime.tsx";
import { StayInfections } from "./StayInfections.tsx";
import { WithReason } from "../inpatient.tsx";
import { Rounds } from "./Rounds.tsx";
import { LevelFlag, type Level } from "../icu.tsx";
import { Icu } from "./stay/Icu.tsx";
import { Nursing } from "./stay/Nursing.tsx";
import { Notes } from "./stay/Notes.tsx";
import { Operations } from "./stay/Operations.tsx";
import { PatientBlood } from "./PatientBlood.tsx";
import { Rehab } from "./stay/Rehab.tsx";
import { Summary } from "./stay/Summary.tsx";
import { StayMeals } from "./stay/Meals.tsx";
import { Treatments } from "./stay/Treatments.tsx";
import { WardMeals } from "./WardMeals.tsx";
import type { RecentConsultation } from "./Record.tsx";

const NIGHT_ACT = "HOSP-1J";

interface Patient {
  name: string;
  identifier: string;
  deceasedAt?: string | null;
}
interface Stay {
  id: string;
  number: string;
  status: string;
  bedCode: string | null;
  admittedAt: string | null;
  patient: Patient | null;
}
interface Bed {
  code: string;
  ward: string;
  label: string;
  active: boolean;
  floor: number | null;
  room: string | null;
  level: Level;
  occupied: boolean;
  stay: { id: string; number: string; patient: Patient | null } | null;
}
interface Act {
  code: string;
  labelFr: string;
  labelAr: string;
  tariff: number;
  category: string;
}
interface StayDetail extends Stay {
  patientId: string;
  moves: {
    from: string;
    to: string;
    fromLevel: Level;
    toLevel: Level;
    reason: string;
    by: string | null;
    at: string;
  }[];
  allergies?: { label: string }[];
  orders: { id: string; number: string; kind: string; status: string }[];
  charges: {
    id: number;
    kind: string;
    nightDate: string | null;
    actCode: string;
    quantity: number;
    unitPrice: number;
    invoiced: boolean;
  }[];
  projected: { nights: number; extraNights: number; total: number } | null;
  finalInvoice: { number: string; status: string; amountDue: number } | null;
  finalInvoiceId: string | null;
  endedByDeath: boolean;
}
interface QueueEntry {
  id: string;
  ticket: string;
  patientId: string;
  encounterId: string | null;
  patient?: Patient;
}

type Tab = "stays" | "rounds" | "meals" | "beds" | "new";
const STAY_TABS = [
  "file",
  "nursing",
  "icu",
  "notes",
  "treatments",
  "meals",
  "operations",
  "transfusion",
  "rehab",
  "results",
  "summary",
] as const;
type StayTab = (typeof STAY_TABS)[number];

export function Hospitalization({ me }: { me: Me }): ReactNode {
  const [tab, setTab] = useState<Tab>("stays");
  const [selected, setSelected] = useState<string | null>(null);
  const [sent, setSent] = useState("");
  const can = (p: string): boolean => me.permissions.includes(p);
  const tabs: Tab[] = [
    "stays",
    "rounds",
    ...(can("meals:order") ? (["meals"] as Tab[]) : []),
    "beds",
    ...(can("stay:manage") ? (["new"] as Tab[]) : []),
  ];
  return (
    <section>
      <PageHead title={t("hosp.title")} />
      <Notice>{sent}</Notice>
      {can("lab:read") && <Notifications />}
      <Tabs
        name={t("hosp.title")}
        tabs={tabs}
        current={tab}
        onPick={setTab}
        label={(x) => t(`hosp.tab.${x}`)}
      />
      {tab === "stays" && <Stays me={me} selected={selected} onSelect={setSelected} />}
      {tab === "rounds" && (
        <Rounds
          onOpen={(id) => {
            setSelected(id);
            setTab("stays");
          }}
        />
      )}
      {tab === "meals" && (
        <WardMeals
          onOpen={(id) => {
            setSelected(id);
            setTab("stays");
          }}
        />
      )}
      {tab === "beds" && (
        <Beds
          onOpen={(id) => {
            setSelected(id);
            setTab("stays");
          }}
        />
      )}
      {tab === "new" && (
        <NewStay
          onCreated={(id, number) => {
            setSent(t("hosp.new.sent", { number }));
            setSelected(id);
            setTab("stays");
          }}
        />
      )}
    </section>
  );
}

function Stays({
  me,
  selected,
  onSelect,
}: {
  me: Me;
  selected: string | null;
  onSelect: (id: string) => void;
}): ReactNode {
  const live = useLive(
    useCallback(
      async () =>
        (await api<{ stays: Stay[] }>("/api/stays")).stays.filter(
          (s) => s.status !== "discharged" && s.status !== "cancelled",
        ),
      [],
    ),
    5000,
  );
  const isolations = useIsolations();
  return (
    <Split
      picked={selected}
      list={
        <>
          <ErrorBox error={live.error ?? isolations.error} />
          <Capped list="stays" count={live.data?.length} />
          {!live.data && !live.error && <Skeleton />}
          {live.data?.length === 0 && <Empty icon="hosp">{t("hosp.emptyStays")}</Empty>}
          <ul className="list">
            {live.data?.map((s) => (
              <li key={s.id}>
                <button
                  className={selected === s.id ? "row active" : "row"}
                  data-stay={s.number}
                  onClick={() => onSelect(s.id)}
                >
                  <span className="row-top">
                    <strong>{s.patient?.name}</strong>
                    <span className="code">{s.number}</span>
                  </span>
                  <span className="row-flags">
                    <span className={STATUS_CLASS[s.status] ?? "badge"}>
                      {t(`hosp.status.${s.status}`)}
                    </span>
                    {s.bedCode && <span className="muted">{s.bedCode}</span>}
                    <IsolationFlags kinds={isolations.of.get(s.id)} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      }
    >
      {selected ? (
        <StayPanel key={selected} id={selected} me={me} onChanged={live.reload} />
      ) : (
        <Empty icon="hosp" big>
          {t("hosp.pickStay")}
        </Empty>
      )}
    </Split>
  );
}

const STATUS_CLASS: Record<string, string> = {
  awaiting_payment: "badge unpaid",
  admitted: "badge go",
};

/** Plan des lits par service, étage et chambre. Un lit occupé ouvre le séjour de son patient. */
function Beds({ onOpen }: { onOpen: (stayId: string) => void }): ReactNode {
  const live = useLive(
    useCallback(
      async () =>
        (await api<{ beds: Bed[] }>("/api/beds")).beds
          .filter((b) => b.active || b.occupied)
          .map((bed) => ({
            bed,
            ward: bed.ward,
            floor: bed.floor,
            room: bed.room,
            total: bed.active ? 1 : 0,
            occupied: bed.occupied ? 1 : 0,
          })),
      [],
    ),
    5000,
  );
  const isolations = useIsolations();
  return (
    <div className="card">
      <h2 className="visually-hidden">{t("beds.title")}</h2>
      <ErrorBox error={live.error ?? isolations.error} />
      {!live.data && !live.error && <Skeleton />}
      {live.data?.length === 0 && <Empty icon="hosp">{t("hosp.noBeds")}</Empty>}
      {live.data && live.data.length > 0 && (
        <BedTree
          name="hosp"
          places={live.data}
          room={(rows) => (
            <ul className="spots">
              {rows.map(({ bed }) => (
                <li
                  key={bed.code}
                  className={bed.occupied ? "spot taken" : "spot"}
                  data-bed={bed.code}
                  data-occupied={bed.occupied}
                >
                  {bed.stay ? (
                    <button type="button" onClick={() => onOpen(bed.stay?.id ?? "")}>
                      <Spot name={bed.label} taken>
                        <strong>{bed.stay.patient?.name}</strong>
                        <span className="code">{bed.stay.number}</span>
                        <LevelFlag level={bed.level} />
                        <IsolationFlags kinds={isolations.of.get(bed.stay.id)} />
                      </Spot>
                    </button>
                  ) : (
                    <Spot name={bed.label} taken={bed.occupied}>
                      {bed.level !== "ward" ? (
                        <>
                          <span className="muted">
                            {t(bed.occupied ? "beds.taken" : "hosp.free")}
                          </span>
                          <LevelFlag level={bed.level} />
                        </>
                      ) : undefined}
                    </Spot>
                  )}
                </li>
              ))}
            </ul>
          )}
        />
      )}
    </div>
  );
}

function StayPanel({
  id,
  me,
  onChanged,
}: {
  id: string;
  me: Me;
  onChanged: () => Promise<void>;
}): ReactNode {
  const can = (p: string): boolean => me.permissions.includes(p);
  const marks = usePaperMarks(id);
  const [acts, setActs] = useState<Act[]>([]);
  const [beds, setBeds] = useState<Bed[]>([]);
  const [view, setView] = useState<StayTab>("file");
  const [bed, setBed] = useState("");
  const [charge, setCharge] = useState({ act: "", qty: "1" });
  const [orderAct, setOrderAct] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");

  /** L'échec de la mise à jour automatique reste à part, pour ne pas effacer l'erreur d'une action. */
  const {
    data: d,
    error: stale,
    reload: load,
  } = useLive(
    useCallback(() => api<StayDetail>(`/api/stays/${id}`), [id]),
    5000,
  );
  useEffect(() => {
    return untilLoaded(() => api<Act[]>("/api/catalog/acts").then(setActs));
  }, []);
  // Relu quand le patient change de lit : son ancien lit redevient libre.
  useEffect(() => {
    let stale = false;
    const stop = untilLoaded(() =>
      api<{ beds: Bed[] }>("/api/beds").then((r) => {
        if (!stale) setBeds(r.beds);
      }),
    );
    return () => {
      stale = true;
      stop();
    };
  }, [d?.bedCode]);

  const run = async (fn: () => Promise<string | void>): Promise<boolean> => {
    setError(null);
    setNotice("");
    try {
      const message = await fn();
      if (message) setNotice(message);
      await load();
      await onChanged();
      return true;
    } catch (e) {
      setError(e);
      return false;
    }
  };

  if (!d) return stale ? <ErrorBox error={stale} /> : <Skeleton />;
  const free = beds.filter((b) => b.active && !b.occupied);
  const freeWards = [...new Set(free.map((b) => b.ward))];
  const own = beds.find((b) => b.code === d.bedCode);
  const inBed = d.status === "admitted" || d.status === "discharge_pending";
  const careActs = acts.filter((a) => a.category === "hospitalization" && a.code !== NIGHT_ACT);
  const heavyActs = acts.filter((a) => a.category !== "consultation" && a.code !== NIGHT_ACT);
  return (
    <div className="form" data-stay-panel={d.number}>
      <PatientBand
        name={d.patient?.name}
        id={d.patient?.identifier}
        deceasedAt={d.patient?.deceasedAt}
        meta={[d.number, own ? `${own.ward} · ${placeName(own)}` : d.bedCode]
          .filter(Boolean)
          .join(" · ")}
      >
        <span className={STATUS_CLASS[d.status] ?? "badge"}>{t(`hosp.status.${d.status}`)}</span>
        {inBed && <LevelFlag level={own?.level} />}
        <PaperMark mark={marks.get(d.id)} />
        <Allergies list={d.allergies} />
      </PatientBand>
      <ErrorBox error={error ?? stale} />
      <Notice keep>{notice}</Notice>
      {d.admittedAt && (
        <Tabs
          all
          name={t("stay.tabs")}
          tabs={STAY_TABS}
          current={view}
          onPick={setView}
          label={(x) => t(`stay.tab.${x}`)}
        />
      )}
      {view === "nursing" && <Nursing stayId={id} open={inBed} />}
      {view === "icu" && (
        <Icu stayId={id} open={inBed} me={me.id} onVitals={() => setView("nursing")} />
      )}
      {view === "notes" && <Notes stayId={id} open={inBed} />}
      {view === "treatments" && <Treatments stayId={id} open={inBed} />}
      {view === "meals" && <StayMeals stayId={id} />}
      {view === "operations" && <Operations patientId={d.patientId} />}
      {view === "transfusion" && <PatientBlood patientId={d.patientId} stayId={id} />}
      {view === "rehab" && <Rehab stayId={id} open={d.status === "admitted"} />}
      {view === "results" && (
        <>
          <p className="muted">{t("stay.results.hint")}</p>
          <Results patientId={d.patientId} />
          <ImagingReports patientId={d.patientId} />
        </>
      )}
      {view === "summary" && <Summary stayId={id} />}
      {view === "file" && (
        <>
          <h3>{t("hosp.detail.orders")}</h3>
          <ul className="plain" data-orders>
            {d.orders.map((o) => (
              <li key={o.id} className="item" data-order-status={o.status}>
                <span className="code">{o.number}</span>
                <span className="grow">{t(`hosp.order.kind.${o.kind}`)}</span>
                <span className="badge">{t(`hosp.order.status.${o.status}`)}</span>
              </li>
            ))}
          </ul>

          {d.status !== "awaiting_payment" && can("infection:write") && (
            <StayInfections stayId={id} />
          )}

          {d.status === "awaiting_payment" && can("stay:admit") && (
            <div>
              <p className="muted">{t("hosp.admit.hint")}</p>
              <div className="inline">
                <select
                  aria-label={t("hosp.bed")}
                  value={bed}
                  onChange={(e) => setBed(e.target.value)}
                >
                  <option value="">{t("hosp.bed.choose")}</option>
                  {freeWards.map((ward) => (
                    <optgroup key={ward} label={ward}>
                      {free
                        .filter((b) => b.ward === ward)
                        .map((b) => (
                          <option key={b.code} value={b.code}>
                            {placeName(b)}
                          </option>
                        ))}
                    </optgroup>
                  ))}
                </select>
                <Btn
                  className="primary"
                  why={!bed ? t("why.bed") : null}
                  onClick={() =>
                    void run(async () => {
                      await api(`/api/stays/${id}/admit`, {
                        method: "POST",
                        body: { bedCode: bed },
                      });
                    })
                  }
                >
                  {t("hosp.admit")}
                </Btn>
              </div>
            </div>
          )}

          {d.status === "admitted" && (
            <>
              {d.projected && (
                <p className="callout info" data-projected>
                  {t("hosp.detail.projected", {
                    nights: d.projected.nights,
                    extra: d.projected.extraNights,
                    total: d.projected.total,
                  })}
                </p>
              )}
              {d.moves.length > 0 && (
                <ul className="plain" data-moves>
                  {d.moves.map((m) => (
                    <li key={m.at} className="item muted">
                      {t("stay.move.line", {
                        from: m.from,
                        to: m.to,
                        reason: m.reason,
                        by: m.by ?? "",
                      })}
                      {m.fromLevel !== m.toLevel && (
                        <>
                          {" "}
                          <span className="flag" data-level-change={m.toLevel}>
                            {t("icu.move.change", {
                              from: t(`icu.level.${m.fromLevel}`),
                              to: t(`icu.level.${m.toLevel}`),
                            })}
                          </span>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {can("stay:admit") && (
                <MoveBed
                  key={d.bedCode}
                  beds={free}
                  level={own?.level}
                  onMove={(bedCode, why) =>
                    run(async () => {
                      await api(`/api/stays/${id}/move`, {
                        method: "POST",
                        body: { bedCode, reason: why },
                      });
                      return t("stay.move.done", { bed: bedCode });
                    })
                  }
                />
              )}
              <h3>{t("hosp.detail.charges")}</h3>
              <ul className="plain" data-charges>
                {d.charges.map((c) => (
                  <li key={c.id} className="item">
                    <span className="grow">
                      <span className="code">{c.actCode}</span> × {c.quantity}
                    </span>
                    <strong>{fdj(c.unitPrice * c.quantity)}</strong>
                    {c.invoiced && <span className="flag ok">{t("hosp.charge.invoiced")}</span>}
                  </li>
                ))}
              </ul>
              {can("stay:manage") && (
                <>
                  <div className="inline">
                    <select
                      aria-label={t("hosp.charge.act")}
                      value={charge.act}
                      onChange={(e) => setCharge({ ...charge, act: e.target.value })}
                    >
                      <option value="">{t("hosp.charge.act")}</option>
                      {careActs.map((a) => (
                        <option key={a.code} value={a.code}>
                          {label(a.labelFr, a.labelAr)} · {fdj(a.tariff)}
                        </option>
                      ))}
                    </select>
                    <input
                      aria-label={t("stock.quantity")}
                      inputMode="numeric"
                      value={charge.qty}
                      onChange={(e) => setCharge({ ...charge, qty: e.target.value })}
                    />
                    <Btn
                      why={!charge.act ? t("why.careAct") : null}
                      onClick={() =>
                        void run(async () => {
                          await api(`/api/stays/${id}/charges`, {
                            method: "POST",
                            body: { actCode: charge.act, quantity: Number(charge.qty) },
                          });
                        })
                      }
                    >
                      {t("hosp.charge.add")}
                    </Btn>
                  </div>
                  <div className="inline">
                    <select
                      aria-label={t("hosp.order.add")}
                      value={orderAct}
                      onChange={(e) => setOrderAct(e.target.value)}
                    >
                      <option value="">{t("hosp.order.add")}</option>
                      {heavyActs.map((a) => (
                        <option key={a.code} value={a.code}>
                          {label(a.labelFr, a.labelAr)} · {fdj(a.tariff)}
                        </option>
                      ))}
                    </select>
                    <Btn
                      why={!orderAct ? t("why.heavyAct") : null}
                      onClick={() =>
                        void run(async () => {
                          const o = await api<{ number: string }>(`/api/stays/${id}/orders`, {
                            method: "POST",
                            body: { items: [{ actCode: orderAct, quantity: 1 }] },
                          });
                          return t("hosp.order.sent", { number: o.number });
                        })
                      }
                    >
                      {t("hosp.order.add")}
                    </Btn>
                  </div>
                </>
              )}
              {can("stay:discharge") && (
                <button
                  className="primary end-action"
                  onClick={() =>
                    void run(async () => {
                      if (!(await confirmAction(t("confirm.discharge"), t("hosp.discharge"))))
                        return undefined;
                      const r = await api<{ finalInvoiceId: string | null }>(
                        `/api/stays/${id}/discharge`,
                        { method: "POST" },
                      );
                      return r.finalInvoiceId ? undefined : t("hosp.discharge.noInvoice");
                    })
                  }
                >
                  {t("hosp.discharge")}
                </button>
              )}
            </>
          )}

          {d.status === "discharge_pending" && (
            <>
              <UnsignedSummary stayId={id} />
              {d.finalInvoice ? (
                <p
                  data-final-invoice
                  className={d.finalInvoice.status === "paid" ? "callout info" : "warn"}
                >
                  {t("hosp.invoice", {
                    number: d.finalInvoice.number,
                    due: d.finalInvoice.amountDue,
                    status: t(`hosp.invoice.status.${d.finalInvoice.status}`),
                  })}
                </p>
              ) : (
                <p className="muted">{t("hosp.discharge.noInvoice")}</p>
              )}
              {(can("stay:admit") || can("stay:discharge") || can("stay:exit-unpaid")) && (
                <div className="inline">
                  {can("stay:exit-unpaid") && (
                    <input
                      aria-label={t("hosp.exit.unpaidReason")}
                      placeholder={t("hosp.exit.unpaidReason")}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                    />
                  )}
                  <button
                    className="primary"
                    onClick={() =>
                      void run(async () => {
                        if (!(await confirmAction(t("confirm.exit"), t("hosp.exit"))))
                          return undefined;
                        await api(`/api/stays/${id}/exit`, {
                          method: "POST",
                          body: reason.trim() ? { unpaidReason: reason.trim() } : {},
                        });
                        return t("hosp.exit.done");
                      })
                    }
                  >
                    {t("hosp.exit")}
                  </button>
                </div>
              )}
            </>
          )}
          {d.endedByDeath && <Callout>{t("deaths.stayEnded")}</Callout>}
          {can("stay:discharge") && inBed && !d.patient?.deceasedAt && (
            <DeclareButton
              subject={{
                patientId: d.patientId,
                name: `${d.patient?.name ?? ""} (${d.patient?.identifier ?? ""})`,
              }}
              place="ward"
              onDone={async (message) => {
                setNotice(message);
                await Promise.all([load(), onChanged()]);
              }}
            />
          )}
        </>
      )}
    </div>
  );
}

/** Rappel avant la sortie : le compte rendu d'hospitalisation n'est pas signé. N'empêche pas la sortie. */
function UnsignedSummary({ stayId }: { stayId: string }): ReactNode {
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    api<{ summary: { status: string } | null }>(`/api/stays/${stayId}/summary`)
      .then((r) => setMissing(r.summary?.status !== "signed"))
      .catch(() => setMissing(false));
  }, [stayId]);
  return missing && <Callout tone="warn">{t("stay.summary.missing")}</Callout>;
}

function MoveBed({
  beds,
  level,
  onMove,
}: {
  beds: Bed[];
  /** Niveau de soins du lit actuel : l'écran prévient si le patient entre en réanimation ou en sort. */
  level: Level | undefined;
  onMove: (bedCode: string, reason: string) => Promise<boolean>;
}): ReactNode {
  const [to, setTo] = useState("");
  const next = beds.find((b) => b.code === to)?.level;
  return (
    <div className="inline" data-move-bed>
      <select aria-label={t("stay.move.to")} value={to} onChange={(e) => setTo(e.target.value)}>
        <option value="">{t("stay.move.to")}</option>
        {[...new Set(beds.map((b) => b.ward))].map((ward) => (
          <optgroup key={ward} label={ward}>
            {beds
              .filter((b) => b.ward === ward)
              .map((b) => (
                <option key={b.code} value={b.code}>
                  {placeName(b)}
                  {b.level !== "ward" ? ` · ${t(`icu.level.${b.level}`)}` : ""}
                </option>
              ))}
          </optgroup>
        ))}
      </select>
      {next && level && next !== level && (
        <p className="muted" data-level-warning>
          {t("icu.move.warning", {
            from: t(`icu.level.${level}`),
            to: t(`icu.level.${next}`),
          })}
        </p>
      )}
      {to && <WithReason action={t("stay.move")} onConfirm={(reason) => onMove(to, reason)} />}
    </div>
  );
}

function NewStay({ onCreated }: { onCreated: (id: string, number: string) => void }): ReactNode {
  const [queue, setQueue] = useState<QueueEntry[]>([]);
  const [recent, setRecent] = useState<RecentConsultation[]>([]);
  const [acts, setActs] = useState<Act[]>([]);
  const [entry, setEntry] = useState("");
  const [initial, setInitial] = useState<Set<string>>(new Set());
  const [emergency, setEmergency] = useState(false);
  const [why, setWhy] = useState("");
  const department = useDepartment("consultation", "CONS");
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let stale = false;
    setEntry("");
    setQueue([]);
    const stop = untilLoaded(
      () =>
        api<{ queue: QueueEntry[] }>(
          `/api/queue?department=${encodeURIComponent(department.code)}`,
        ).then((r) => {
          if (!stale) setQueue(r.queue.filter((e) => e.encounterId));
        }),
      setError,
    );
    return () => {
      stale = true;
      stop();
    };
  }, [department.code]);
  useEffect(() => {
    return untilLoaded(() => api<Act[]>("/api/catalog/acts").then(setActs));
  }, []);
  useEffect(() => {
    if (!can("clinical:write")) return;
    return untilLoaded(
      () =>
        api<{ consultations: RecentConsultation[] }>("/api/consultations/recent").then((r) =>
          setRecent(r.consultations),
        ),
      setError,
    );
  }, []);
  // Patients vus récemment, déjà sortis de la file, dont l'admission est encore ouverte : chaque admission une seule fois.
  // Les deux listes ont l'admission pour valeur : le choix reste le même quelle que soit celle qui arrive la première.
  const seen = recent.filter(
    (c, i) =>
      c.encounterOpen &&
      !queue.some((q) => q.encounterId === c.encounterId) &&
      recent.findIndex((x) => x.encounterId === c.encounterId) === i,
  );
  const [filter, setFilter] = useState("");
  const night = acts.find((a) => a.code === NIGHT_ACT);
  const others = acts.filter(
    (a) => (a.category === "other" || a.category === "hospitalization") && a.code !== NIGHT_ACT,
  );
  const create = async (): Promise<void> => {
    const e = [...queue, ...seen].find((x) => x.encounterId === entry);
    if (!e) return;
    setError(null);
    try {
      const r = await api<{ id: string; number: string }>("/api/stays", {
        method: "POST",
        body: {
          patientId: e.patientId,
          encounterId: e.encounterId,
          items: [
            { actCode: NIGHT_ACT, quantity: 1 },
            ...[...initial].map((actCode) => ({ actCode, quantity: 1 })),
          ],
          ...(emergency ? { emergency: { justification: why.trim() } } : {}),
        },
      });
      onCreated(r.id, r.number);
    } catch (err) {
      setError(err);
    }
  };
  return (
    <div className="card form narrow-form">
      <DepartmentPicker
        value={department.code}
        list={department.list}
        onChange={department.choose}
      />
      <label>
        {t("hosp.new.patient")}
        <select
          aria-label={t("hosp.new.patient")}
          value={entry}
          onChange={(e) => setEntry(e.target.value)}
        >
          <option value="">{t("hosp.new.choose")}</option>
          {queue.map((q) => (
            <option key={q.id} value={q.encounterId ?? ""}>
              {q.ticket} · {q.patient?.name}
            </option>
          ))}
          {seen.length > 0 && (
            <optgroup label={t("record.recent")}>
              {seen.map((c) => (
                <option key={c.id} value={c.encounterId}>
                  {c.patient?.identifier} · {c.patient?.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </label>
      <div className="checks">
        <label>
          <input type="checkbox" checked disabled />{" "}
          <span className="grow">{t("hosp.new.firstNight")}</span>
          {night && <span className="muted price">{fdj(night.tariff)}</span>}
        </label>
      </div>
      <h2>{t("hosp.new.initialActs")}</h2>
      {others.length > 8 && (
        <SearchBox
          type="search"
          aria-label={t("doctor.orderFilter")}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      )}
      <div className="order-scroll">
        <ul className="checks two">
          {others
            .filter(
              (a) =>
                initial.has(a.code) ||
                `${a.labelFr} ${a.labelAr} ${a.code}`
                  .toLowerCase()
                  .includes(filter.trim().toLowerCase()),
            )
            .map((a) => (
              <li key={a.code}>
                <label>
                  <input
                    type="checkbox"
                    checked={initial.has(a.code)}
                    onChange={(ev) => {
                      const next = new Set(initial);
                      if (ev.target.checked) next.add(a.code);
                      else next.delete(a.code);
                      setInitial(next);
                    }}
                  />
                  <span className="grow">{label(a.labelFr, a.labelAr)}</span>
                  <span className="muted price">{fdj(a.tariff)}</span>
                </label>
              </li>
            ))}
        </ul>
      </div>
      {can("order:emergency") && (
        <div className={emergency ? "emergency on" : "emergency"}>
          <label className="checks">
            <input
              type="checkbox"
              checked={emergency}
              onChange={(e) => setEmergency(e.target.checked)}
              data-emergency
            />
            {t("hosp.new.emergency")}
          </label>
          {emergency && (
            <label>
              {t("doctor.emergency.why")}
              <textarea rows={2} value={why} onChange={(e) => setWhy(e.target.value)} />
            </label>
          )}
        </div>
      )}
      <ErrorBox error={error ?? department.error} />
      <Btn
        className="primary"
        why={
          !entry
            ? t("why.stayPatient")
            : emergency && why.trim().length < 10
              ? t("why.emergencyWhy")
              : null
        }
        onClick={() => void create()}
      >
        {t("hosp.new.send")}
      </Btn>
    </div>
  );
}
