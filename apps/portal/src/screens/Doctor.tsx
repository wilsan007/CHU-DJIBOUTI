import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, can, untilLoaded } from "../api.ts";
import { AllergyTools, type Allergy } from "../AllergyTools.tsx";
import { duration, showAge, showTime } from "../care.tsx";
import { DepartmentPicker, useDepartment } from "../department.tsx";
import { label, t } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import { Outline } from "../outline.tsx";
import { PatientSessions } from "../sessions.tsx";
import { SpecialtyHistory } from "../SpecialtyForms.tsx";
import {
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
  fdj,
  useDraft,
  useLive,
  useLiveFor,
  Deceased,
} from "../ui.tsx";
import { useChoice } from "../shell/windows.tsx";
import { FindDocuments } from "../Documents.tsx";
import { ConsultationPanel } from "./Consultation.tsx";
import { DicomStudies, openImage, type Study } from "./Imaging.tsx";

import { ReportButton } from "./LabReports.tsx";

interface Entry {
  id: string;
  ticket: string;
  status: string;
  priority: number;
  waitingMinutes: number;
  patientId: string;
  encounterId: string | null;
  /** Admission payée à la caisse ; faux : le patient doit passer à la caisse avant la consultation. */
  settled?: boolean;
  patient?: { name: string; identifier: string; deceasedAt?: string | null };
}
interface Act {
  code: string;
  labelFr: string;
  labelAr: string;
  tariff: number;
  category: string;
}
export interface Banner {
  name: string;
  identifier: string;
  age: number | null;
  ageEstimated?: boolean;
  deceasedAt?: string | null;
  allergies: Allergy[];
}
interface LabResult {
  id: number;
  labelFr: string;
  labelAr: string;
  value: number | string | null;
  unit: string | null;
  flag: string;
  requestId: string;
  requestNumber: string;
}
interface Notification {
  id: number;
  kind: string;
  message: string;
  createdAt: string;
}

const ACTIVE = ["waiting", "called", "in_consultation"];

export function Doctor(): ReactNode {
  const [selected, setSelected] = useChoice<Entry>("doctor");
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const department = useDepartment("consultation", "CONS");
  const live = useLive(
    useCallback(
      async () =>
        (
          await api<{ queue: Entry[] }>(
            `/api/queue?department=${encodeURIComponent(department.code)}`,
          )
        ).queue.filter((e) => ACTIVE.includes(e.status)),
      [department.code],
    ),
    5000,
  );
  const queue = live.data;
  // L'entrée à jour : dès que la caisse encaisse, la consultation peut commencer sans recliquer.
  const current = queue?.find((e) => e.id === selected?.id) ?? selected;

  const call = async (e: Entry): Promise<void> => {
    setError(null);
    try {
      if (e.status === "waiting") await api(`/api/queue/${e.id}/call`, { method: "POST" });
      setSelected(e);
      await live.reload();
    } catch (err) {
      setError(err);
    }
  };

  return (
    <section>
      <PageHead title={t("doctor.title")} />
      <div className="stack">
        <ErrorBox error={error ?? live.error ?? department.error} />
        <Notice>{notice}</Notice>
        <DepartmentPicker
          value={department.code}
          list={department.list}
          onChange={(code) => {
            department.choose(code);
            // Le dossier ouvert appartient à l'autre file : on le referme.
            setSelected(null);
          }}
        />
        {can("lab:read") && <Notifications />}
        <Split
          picked={current?.id ?? null}
          list={
            <>
              <h2>
                {t("doctor.queue")}{" "}
                {queue && queue.length > 0 && <span className="badge">{queue.length}</span>}
              </h2>
              {!queue && !live.error && <Skeleton />}
              {queue?.length === 0 && <Empty icon="doctor">{t("doctor.emptyQueue")}</Empty>}
              <ul className="list">
                {queue?.map((e) => (
                  <li key={e.id}>
                    <button
                      className={current?.id === e.id ? "row active" : "row"}
                      aria-current={current?.id === e.id ? "true" : undefined}
                      onClick={() => void call(e)}
                      data-ticket={e.ticket}
                    >
                      <span className="row-top">
                        <strong>{e.patient?.name}</strong>
                        <Deceased at={e.patient?.deceasedAt} />
                        <span className="code">{e.ticket}</span>
                      </span>
                      <span className="row-flags">
                        <span className="muted">
                          {t("doctor.waiting", { time: duration(e.waitingMinutes) })}
                        </span>
                        {e.priority === 0 && (
                          <span className="flag critical">{t("doctor.priority.urgent")}</span>
                        )}
                        {e.priority === 1 && (
                          <span className="badge go">{t("doctor.priority.appointment")}</span>
                        )}
                        {e.settled === false && (
                          <span className="badge unpaid" data-unpaid>
                            {t("doctor.unpaid")}
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              <FindDocuments />
            </>
          }
        >
          {current ? (
            <PatientPanel
              key={current.id}
              entry={current}
              departmentCode={department.code}
              onSent={setNotice}
            />
          ) : (
            <Empty icon="doctor" big>
              {t("doctor.pickPatient")}
            </Empty>
          )}
        </Split>
      </div>
    </section>
  );
}

/** Messages du laboratoire au prescripteur : valeurs critiques (avec accusé de réception) et rejets d'échantillon. */
export function Notifications(): ReactNode {
  const [failure, setError] = useState<unknown>(null);
  const live = useLive(
    useCallback(
      async () =>
        (await api<{ notifications: Notification[] }>("/api/lab/notifications?open=true"))
          .notifications,
      [],
    ),
    5000,
  );
  const list = live.data ?? [];
  const load = live.reload;
  const error = failure ?? live.error;
  const ack = async (id: number): Promise<void> => {
    setError(null);
    try {
      await api(`/api/lab/notifications/${id}/acknowledge`, { method: "POST" });
      await load();
    } catch (e) {
      setError(e);
    }
  };
  if (list.length === 0 && !error) return null;
  return (
    <div className="stack" data-notifications>
      <h2 className="visually-hidden">{t("doctor.notifications")}</h2>
      <ErrorBox error={error} />
      {list.map((n) => (
        <div
          key={n.id}
          role="alert"
          className={
            n.kind === "critical" || n.kind === "escalation"
              ? "warn item critical-box"
              : "warn item"
          }
          data-notification={n.kind}
        >
          <span
            className={
              n.kind === "critical" || n.kind === "escalation" ? "flag critical" : "flag abnormal"
            }
          >
            {t(`doctor.notifications.kind.${n.kind}`)}
          </span>
          <span className="grow">{n.message}</span>
          <button onClick={() => void ack(n.id)}>{t("doctor.notifications.ack")}</button>
        </div>
      ))}
    </div>
  );
}

function PatientPanel({
  entry,
  departmentCode,
  onSent,
}: {
  entry: Entry;
  departmentCode: string;
  onSent: (m: string) => void;
}): ReactNode {
  const [banner, setBanner] = useState<Banner | null>(null);
  const [action, setAction] = useState<HTMLElement | null>(null);
  const [error, setError] = useState<unknown>(null);

  const loadBanner = useCallback(async () => {
    try {
      setBanner(await api<Banner>(`/api/patients/${entry.patientId}/banner`));
    } catch (e) {
      setError(e);
    }
  }, [entry.patientId]);
  useEffect(() => {
    void loadBanner();
  }, [loadBanner]);

  return (
    <div className="form">
      <PatientBand
        name={banner?.name ?? entry.patient?.name}
        id={banner?.identifier ?? entry.patient?.identifier}
        deceasedAt={banner?.deceasedAt ?? entry.patient?.deceasedAt}
        meta={showAge(banner)}
      >
        <Allergies list={banner?.allergies} />
        <div className="band-action" ref={setAction} />
        <Outline />
      </PatientBand>
      <ErrorBox error={error} />
      <div className="quick">
        <AllergyTools patientId={entry.patientId} list={banner?.allergies} onChanged={loadBanner} />
      </div>
      {can("lab:read") && <Results patientId={entry.patientId} />}
      {can("imaging:read") && <ImagingReports patientId={entry.patientId} />}
      {can("clinical:read") && <SpecialtyHistory patientId={entry.patientId} />}
      {can("session:read") && <PatientSessions patientId={entry.patientId} />}
      {entry.encounterId && (
        <ConsultationPanel
          patientId={entry.patientId}
          encounterId={entry.encounterId}
          departmentCode={departmentCode}
          settled={entry.settled !== false}
          startIn={action}
        />
      )}
      {can("order:place") && <OrderForm entry={entry} onSent={onSent} />}
    </div>
  );
}

interface VisibleResults {
  results: LabResult[];
  /** Résultats existants que cette personne ne peut pas lire. */
  hidden: number;
  access: { basis: string; until: string | null };
}

/** Résultats validés par le biologiste, pour le prescripteur et l'équipe en charge ; les autres peuvent ouvrir un accès d'urgence. */
export function Results({
  patientId,
  empty,
}: {
  patientId: string;
  /** Affiché quand la liste, bien lue, est vide. */
  empty?: ReactNode;
}): ReactNode {
  const live = useLiveFor(
    useCallback(() => api<VisibleResults>(`/api/lab/patients/${patientId}/results`), [patientId]),
    5000,
  );
  const { results = [], hidden = 0, access } = live.data ?? {};
  if (results.length === 0 && hidden === 0)
    return live.data && !live.error ? empty : <ErrorBox error={live.error} />;
  const requests = new Map(results.map((r) => [r.requestId, r.requestNumber]));
  return (
    <div className="block" data-results>
      <h3>{t("doctor.results")}</h3>
      <ErrorBox error={live.error} />
      {access?.until && (
        <Callout tone="warn">
          {t("doctor.results.emergencyUntil", { until: showTime(access.until) })}
        </Callout>
      )}
      <ul className="plain results">
        {results.map((r) => (
          <li key={r.id} className="item">
            <span className="grow">{label(r.labelFr, r.labelAr)}</span>
            <span>
              <strong className="reading">{r.value}</strong> <span className="muted">{r.unit}</span>
            </span>
            <span
              className={
                r.flag.startsWith("critical")
                  ? "flag critical"
                  : r.flag === "normal"
                    ? "flag ok"
                    : "flag abnormal"
              }
            >
              {t(`lab.flag.${r.flag}`)}
            </span>
            <span className="muted code">{r.requestNumber}</span>
          </li>
        ))}
      </ul>
      {requests.size > 0 && (
        <div className="actions">
          {[...requests].map(([id, number]) => (
            <ReportButton key={id} requestId={id} number={number} />
          ))}
        </div>
      )}
      {hidden > 0 && (
        <EmergencyAccess
          key={patientId}
          patientId={patientId}
          hidden={hidden}
          onOpened={live.reload}
        />
      )}
    </div>
  );
}

/** Jamais de blocage sec : le soignant écrit son motif, l'accès s'ouvre aussitôt et reste tracé à son nom. */
function EmergencyAccess({
  patientId,
  hidden,
  onOpened,
}: {
  patientId: string;
  hidden: number;
  onOpened: () => Promise<void>;
}): ReactNode {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const open = async (): Promise<void> => {
    setError(null);
    setBusy(true);
    try {
      await api(`/api/lab/patients/${patientId}/emergency-access`, {
        method: "POST",
        body: { reason: reason.trim() },
      });
      await onOpened();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="stack" data-hidden-results>
      <Callout>{t("doctor.results.hidden", { n: hidden })}</Callout>
      {asking ? (
        <>
          <label>
            {t("doctor.results.emergencyWhy")}
            <textarea value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          </label>
          <Btn
            why={
              reason.trim().length < 10
                ? t("why.reason", { n: 10 })
                : busy
                  ? t("common.loading")
                  : null
            }
            onClick={() => void open()}
          >
            {t("doctor.results.emergencyOpen")}
          </Btn>
        </>
      ) : (
        <button onClick={() => setAsking(true)}>{t("doctor.results.emergency")}</button>
      )}
      <ErrorBox error={error} />
    </div>
  );
}

interface OrderDraft {
  picked: string[];
  emergency: boolean;
  why: string;
}
const NO_ORDER: OrderDraft = { picked: [], emergency: false, why: "" };
const ORDER_GROUPS = ["laboratory", "imaging", "hospitalization", "other"] as const;

export function OrderForm({
  entry,
  onSent,
}: {
  entry: Pick<Entry, "id" | "patientId" | "encounterId">;
  onSent: (m: string) => void;
}): ReactNode {
  const [acts, setActs] = useState<Act[] | null>(null);
  const [filter, setFilter] = useState("");
  const [draft, setDraft] = useDraft<OrderDraft>(`order:${entry.id}`);
  const { picked, emergency, why } = draft ?? NO_ORDER;
  const [error, setError] = useState<unknown>(null);
  const set = (patch: Partial<OrderDraft>): void => {
    const next = { ...(draft ?? NO_ORDER), ...patch };
    setDraft(next.picked.length > 0 || next.emergency || next.why ? next : null);
  };

  useEffect(() => {
    return untilLoaded(
      () =>
        Promise.all(ORDER_GROUPS.map((c) => api<Act[]>(`/api/catalog/acts?category=${c}`))).then(
          (lists) => setActs(lists.flat()),
        ),
      setError,
    );
  }, []);

  const send = async (): Promise<void> => {
    setError(null);
    try {
      const order = await api<{ number: string }>("/api/service-orders", {
        method: "POST",
        body: {
          patientId: entry.patientId,
          encounterId: entry.encounterId,
          items: picked.map((actCode) => ({ actCode, quantity: 1 })),
          ...(emergency ? { emergency: { justification: why.trim() } } : {}),
        },
      });
      setDraft(null);
      setFilter("");
      onSent(t(emergency ? "doctor.emergencySent" : "doctor.orderSent", { number: order.number }));
    } catch (e) {
      setError(e);
    }
  };

  const needle = filter.trim().toLowerCase();
  const chosen = (acts ?? []).filter((a) => picked.includes(a.code));
  const total = chosen.reduce((sum, a) => sum + a.tariff, 0);
  return (
    <div className="block form" id="demandes">
      <h3>{t("doctor.order")}</h3>
      {!acts && !error && <Skeleton rows={3} />}
      {acts && acts.length > 8 && (
        <SearchBox
          type="search"
          aria-label={t("doctor.orderFilter")}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      )}
      {acts && (
        <div className="order-scroll">
          {ORDER_GROUPS.map((group) => {
            // Une prestation cochée reste visible, même si le filtre ne la retient pas.
            const shown = (acts ?? []).filter(
              (a) =>
                a.category === group &&
                (picked.includes(a.code) ||
                  `${a.labelFr} ${a.labelAr} ${a.code}`.toLowerCase().includes(needle)),
            );
            if (shown.length === 0) return null;
            return (
              <fieldset key={group} className="order-group">
                <legend>{t(`act.category.${group}`)}</legend>
                <ul className="checks two">
                  {shown.map((a) => (
                    <li key={a.code}>
                      <label>
                        <input
                          type="checkbox"
                          checked={picked.includes(a.code)}
                          onChange={(e) =>
                            set({
                              picked: e.target.checked
                                ? [...picked, a.code]
                                : picked.filter((c) => c !== a.code),
                            })
                          }
                        />
                        <span className="grow">{label(a.labelFr, a.labelAr)}</span>
                        <span className="muted price">{fdj(a.tariff)}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </fieldset>
            );
          })}
        </div>
      )}
      <div className={emergency ? "emergency on" : "emergency"}>
        <label className="checks">
          <input
            type="checkbox"
            checked={emergency}
            onChange={(e) => set({ emergency: e.target.checked })}
            data-emergency
          />
          {t("doctor.emergency")}
        </label>
        {emergency && (
          <label>
            {t("doctor.emergency.why")}
            <textarea rows={2} value={why} onChange={(e) => set({ why: e.target.value })} />
          </label>
        )}
      </div>
      <ErrorBox error={error} />
      {/* Dès qu'une prestation est cochée, le panier et l'envoi restent sous la main pendant qu'on parcourt la liste. */}
      <div className={picked.length > 0 ? "sticky-actions order-tray" : "actions"}>
        {chosen.length > 0 && (
          <ul className="chips" data-order-tray>
            {chosen.map((a) => (
              <li key={a.code}>
                <button
                  className="chip"
                  aria-label={t("doctor.order.remove", { name: label(a.labelFr, a.labelAr) })}
                  onClick={() => set({ picked: picked.filter((c) => c !== a.code) })}
                >
                  {label(a.labelFr, a.labelAr)}
                  <Icon name="close" size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {picked.length > 0 && (
          <strong className="grow">
            {t("doctor.orderTotal", { n: picked.length, total: fdj(total) })}
          </strong>
        )}
        <Btn
          className="primary"
          why={
            picked.length === 0
              ? t("why.picks")
              : !entry.encounterId
                ? t("why.noEncounter")
                : emergency && why.trim().length < 10
                  ? t("why.emergencyWhy")
                  : null
          }
          onClick={() => void send()}
        >
          {t("doctor.send")}
        </Btn>
      </div>
    </div>
  );
}

interface ImagingItem {
  id: string;
  number: string;
  labelFr: string;
  labelAr: string;
  status: string;
}
interface ImagingDetail {
  studies: Study[];
  images: { id: string; filename: string }[];
  reports: { version: number; findings: string; conclusion: string }[];
}

/** Comptes rendus d'imagerie signés : lecture seule pour le médecin. */
export function ImagingReports({
  patientId,
  empty,
}: {
  patientId: string;
  empty?: ReactNode;
}): ReactNode {
  const live = useLive(
    useCallback(async () => {
      const list = (
        await api<{ requests: ImagingItem[] }>(`/api/imaging/requests?patientId=${patientId}`)
      ).requests.filter((r) => r.status === "reported");
      return Promise.all(
        list.map(async (r) => ({
          ...r,
          detail: await api<ImagingDetail>(`/api/imaging/requests/${r.id}`),
        })),
      );
    }, [patientId]),
    10_000,
  );
  const [failure, setFailure] = useState<unknown>(null);
  const items = live.data ?? [];
  if (items.length === 0) return live.data && !live.error ? empty : <ErrorBox error={live.error} />;
  return (
    <div className="block" data-imaging-reports>
      <h3>{t("doctor.imaging")}</h3>
      <ErrorBox error={failure ?? live.error} />
      <ul className="plain">
        {items.map((r) => (
          <li key={r.id} data-imaging-report={r.number} className="stack">
            <p className="row-top">
              <strong>{label(r.labelFr, r.labelAr)}</strong>
              <span className="muted code">{r.number}</span>
            </p>
            <p>{r.detail.reports[0]?.findings}</p>
            <p>
              {t("doctor.imaging.conclusion")} : <strong>{r.detail.reports[0]?.conclusion}</strong>
            </p>
            <DicomStudies studies={r.detail.studies} />
            <div className="actions">
              {r.detail.images.map((i) => (
                <button key={i.id} onClick={() => void openImage(i.id).catch(setFailure)}>
                  <Icon name="imaging" size={18} />
                  {t("doctor.imaging.open", { name: i.filename })}
                </button>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
