import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, ApiError, can, isMe } from "./api.ts";
import { VoidDialog, showTime } from "./care.tsx";
import { label, t } from "./i18n.ts";
import {
  Btn,
  Empty,
  ErrorBox,
  Modal,
  Notice,
  ScrollTable,
  SearchBox,
  Skeleton,
  useDraft,
  useLive,
  useLiveFor,
} from "./ui.tsx";

/** Ordonnances : saisie et signature, puis renouvellement, révision et annulation. */

interface Drug {
  code: string;
  dci: string;
  form: string;
  strength: string;
}
interface RxLine {
  drug: Drug;
  dose: string;
  perDay: string;
  days: string;
  /** Vide tant que le médecin n'a pas choisi : une voie supposée finirait imprimée sur l'ordonnance. */
  route: string;
}
interface Alert {
  key: string;
  kind: string;
  drugCode: string;
  messageFr: string;
  messageAr: string;
}
interface SentLine {
  drugCode: string;
  dose: number;
  perDay: number;
  days: number;
  route: string;
}
interface Override {
  key: string;
  justification: string;
}
interface Prescription {
  id: string;
  number: string;
  prescriber: { id: string; name: string | null };
  status: "pending" | "partially_dispensed" | "dispensed" | "superseded" | "cancelled";
  revisionReason: string | null;
  cancelReason: string | null;
  signedAt: string;
  lines: (SentLine & { dci: string; form: string; strength: string })[];
}

const ROUTES = ["oral", "injectable", "cutaneous", "other"];
/** « 0,5 » comme « 0.5 ». */
const num = (s: string): number => Number(s.trim().replace(",", "."));
const whole = (s: string): boolean => Number.isInteger(num(s)) && num(s) >= 1;

const sent = (lines: RxLine[]): SentLine[] =>
  lines.map((l) => ({
    drugCode: l.drug.code,
    dose: num(l.dose),
    perDay: num(l.perDay),
    days: num(l.days),
    route: l.route,
  }));
const editable = (p: Prescription): RxLine[] =>
  p.lines.map((l) => ({
    drug: { code: l.drugCode, dci: l.dci, form: l.form, strength: l.strength },
    dose: String(l.dose),
    perDay: String(l.perDay),
    days: String(l.days),
    route: l.route,
  }));

export async function printPrescription(id: string): Promise<void> {
  const printed = await api<{ html: string }>(`/api/prescriptions/${id}/print`);
  window.open(URL.createObjectURL(new Blob([printed.html], { type: "text/html" })), "_blank");
}

/* ------------------------------------------------------------------ stock de la pharmacie */

/** Quantités que la pharmacie peut délivrer. C'est une information : elle ne bloque jamais la prescription. */
function useAvailability(codes: string[]): (code: string) => ReactNode {
  const key = [...new Set(codes)].sort().join(",");
  const live = useLive(
    useCallback(
      async () =>
        key
          ? (
              await api<{ available: Record<string, number> }>(
                `/api/pharmacy/availability?codes=${encodeURIComponent(key)}`,
              )
            ).available
          : {},
      [key],
    ),
  );
  return (code) => {
    const n = live.data?.[code];
    // Lecture impossible : le dire, plutôt que laisser croire à une rupture ou montrer un ancien chiffre.
    const state = live.error ? "unknown" : n === undefined ? null : n > 0 ? "some" : "none";
    if (!state) return null;
    return (
      <span className="rx-stock" data-available={state === "unknown" ? "" : n}>
        {t(`rx.stock.${state}`, { n: n ?? 0 })}
      </span>
    );
  };
}

/* ------------------------------------------------------------------ alertes */

/**
 * Alertes bloquantes et leurs justifications, communes à la signature, à la révision et au renouvellement. Les alertes sont
 * toujours relues au moment de signer : une allergie ajoutée ou retirée entre-temps est prise en compte.
 */
function useAlerts(patientId: string): {
  view: ReactNode;
  reset: () => void;
  check: (lines: SentLine[]) => Promise<void>;
  justified: (lines: SentLine[]) => Promise<Override[]>;
} {
  const [alerts, setAlerts] = useState<Alert[] | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const read = async (lines: SentLine[]): Promise<Alert[]> => {
    const r = await api<{ alerts: Alert[] }>("/api/prescriptions/check", {
      method: "POST",
      body: { patientId, lines },
    });
    setAlerts(r.alerts);
    return r.alerts;
  };
  return {
    reset: () => setAlerts(null),
    check: async (lines) => void (await read(lines)),
    justified: async (lines) => {
      const overrides = (await read(lines)).map((a) => ({
        key: a.key,
        justification: (reasons[a.key] ?? "").trim(),
      }));
      if (overrides.some((o) => o.justification.length < 5))
        throw new ApiError(409, "alerts_require_justification", t("rx.alertNeedsReason"), null);
      return overrides;
    },
    view: (
      <>
        {alerts?.length === 0 && <p className="muted">{t("rx.noAlerts")}</p>}
        {alerts?.map((a) => (
          <div key={a.key} role="alert" className="warn" data-alert={a.kind}>
            <p>
              <strong>{label(a.messageFr, a.messageAr)}</strong>
            </p>
            <label>
              {t("rx.justification")}
              <textarea
                rows={2}
                value={reasons[a.key] ?? ""}
                onChange={(e) => setReasons({ ...reasons, [a.key]: e.target.value })}
              />
            </label>
          </div>
        ))}
      </>
    ),
  };
}

/* ------------------------------------------------------------------ saisie */

function RxForm({
  patientId,
  lines,
  setLines,
  why = null,
  signLabel,
  onSign,
  children,
}: {
  patientId: string;
  lines: RxLine[];
  setLines: (next: RxLine[]) => void;
  /** Autre raison de ne pas pouvoir signer. */
  why?: string | null;
  signLabel: string;
  onSign: (lines: SentLine[], overrides: Override[]) => Promise<void>;
  children?: ReactNode;
}): ReactNode {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Drug[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const alerts = useAlerts(patientId);
  const stock = useAvailability([...lines.map((l) => l.drug.code), ...hits.map((d) => d.code)]);

  useEffect(() => {
    if (q.trim().length < 2) {
      setHits([]);
      return undefined;
    }
    let stale = false;
    const timer = setTimeout(() => {
      api<{ drugs: Drug[] }>(`/api/catalog/drugs?q=${encodeURIComponent(q.trim())}`)
        .then((r) => !stale && setHits(r.drugs))
        .catch((e: unknown) => !stale && setError(e));
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [q]);

  const valid =
    lines.length > 0 && lines.every((l) => num(l.dose) > 0 && whole(l.perDay) && whole(l.days));
  const change = (next: RxLine[]): void => {
    setLines(next);
    alerts.reset();
  };
  const update = (i: number, patch: Partial<RxLine>): void =>
    change(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const run = async (action: () => Promise<void>): Promise<void> => {
    setError(null);
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  // Le serveur garde deux décimales : une dose plus fine serait refusée, autant le dire tout de suite.
  const tooFine = lines.some(
    (l) => Math.abs(num(l.dose) * 100 - Math.round(num(l.dose) * 100)) >= 1e-6,
  );
  const blocked = !valid
    ? t("why.rx")
    : tooFine
      ? t("why.rxDose")
      : lines.some((l) => !l.route)
        ? t("why.rxRoute")
        : null;

  return (
    <>
      <SearchBox
        aria-label={t("rx.drug.search")}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <ul className="list">
        {hits.map((d) => (
          <li key={d.code}>
            <button
              className="row"
              onClick={() => {
                change([...lines, { drug: d, dose: "1", perDay: "3", days: "5", route: "" }]);
                setQ("");
              }}
            >
              {d.dci} {d.strength} <span className="muted">{d.form}</span> · {t("rx.add")}
              {stock(d.code)}
            </button>
          </li>
        ))}
      </ul>
      {lines.length > 0 && (
        <ScrollTable>
          <table className="table">
            <thead>
              <tr>
                <th>{t("rx.drug")}</th>
                <th>{t("rx.dose")}</th>
                <th>{t("rx.perDay")}</th>
                <th>{t("rx.days")}</th>
                <th>{t("rx.route")}</th>
                <td />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={`${l.drug.code}-${i}`} data-rx-line={l.drug.code}>
                  <td>
                    {l.drug.dci} {l.drug.strength}
                    {stock(l.drug.code)}
                  </td>
                  <td>
                    <input
                      aria-label={`${t("rx.dose")} ${l.drug.code}`}
                      inputMode="decimal"
                      value={l.dose}
                      onChange={(e) => update(i, { dose: e.target.value })}
                    />
                  </td>
                  <td>
                    <input
                      aria-label={`${t("rx.perDay")} ${l.drug.code}`}
                      inputMode="numeric"
                      value={l.perDay}
                      onChange={(e) => update(i, { perDay: e.target.value })}
                    />
                  </td>
                  <td>
                    <input
                      aria-label={`${t("rx.days")} ${l.drug.code}`}
                      inputMode="numeric"
                      value={l.days}
                      onChange={(e) => update(i, { days: e.target.value })}
                    />
                  </td>
                  <td>
                    <select
                      aria-label={`${t("rx.route")} ${l.drug.code}`}
                      value={l.route}
                      onChange={(e) => update(i, { route: e.target.value })}
                    >
                      <option value="">{t("rx.route.choose")}</option>
                      {ROUTES.map((r) => (
                        <option key={r} value={r}>
                          {t(`rx.route.${r}`)}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <button
                      className="ghost"
                      onClick={() => change(lines.filter((_, j) => j !== i))}
                      aria-label={`${t("rx.remove")} ${l.drug.code}`}
                    >
                      {t("rx.remove")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      )}
      {alerts.view}
      {children}
      <ErrorBox error={error} />
      <div className="actions">
        <Btn why={blocked} onClick={() => void run(() => alerts.check(sent(lines)))}>
          {t("rx.check")}
        </Btn>
        <Btn
          className="primary"
          why={blocked ?? why ?? (busy ? t("common.loading") : null)}
          onClick={() =>
            void run(async () => {
              const ready = sent(lines);
              await onSign(ready, await alerts.justified(ready));
              alerts.reset();
            })
          }
          data-sign-rx
        >
          {signLabel}
        </Btn>
      </div>
    </>
  );
}

/** Nouvelle ordonnance, dans la consultation ouverte. */
export function NewPrescription({
  patientId,
  consultationId,
  onSigned,
  onUnsigned,
}: {
  patientId: string;
  consultationId: string;
  onSigned: () => void;
  /** Médicaments saisis mais pas signés : la clôture les perdrait. */
  onUnsigned: (unsigned: boolean) => void;
}): ReactNode {
  const [draft, setDraft] = useDraft<RxLine[]>(`rx:${consultationId}`);
  const [notice, setNotice] = useState("");
  const unsigned = draft !== null;
  useEffect(() => {
    onUnsigned(unsigned);
  }, [unsigned, onUnsigned]);
  return (
    <div className="stack" data-prescription>
      <h4>{t("rx.title")}</h4>
      <Notice keep>{notice}</Notice>
      <RxForm
        patientId={patientId}
        lines={draft ?? []}
        setLines={(next) => setDraft(next.length > 0 ? next : null)}
        signLabel={t("rx.sign")}
        onSign={async (lines, overrides) => {
          const rx = await api<{ id: string; number: string }>("/api/prescriptions", {
            method: "POST",
            body: { patientId, consultationId, lines, overrides },
          });
          setNotice(t("rx.signed", { number: rx.number }));
          setDraft(null);
          onSigned();
          await printPrescription(rx.id);
        }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ révision et renouvellement */

function Revise({
  rx,
  patientId,
  onClose,
  onDone,
}: {
  rx: Prescription;
  patientId: string;
  onClose: () => void;
  onDone: (number: string) => Promise<void>;
}): ReactNode {
  const [draft, setDraft] = useDraft<RxLine[]>(`rx-revise:${rx.id}`);
  const [reason, setReason] = useState("");
  return (
    <Modal
      title={t("rx.revise.title", { number: rx.number })}
      describe={t("rx.revise.help")}
      className="wide"
      onClose={onClose}
    >
      <div className="form" data-revise={rx.number}>
        <RxForm
          patientId={patientId}
          lines={draft ?? editable(rx)}
          setLines={setDraft}
          why={reason.trim().length < 5 ? t("why.reason", { n: 5 }) : null}
          signLabel={t("rx.revise.sign")}
          onSign={async (lines, overrides) => {
            const r = await api<{ prescription: { id: string; number: string } }>(
              `/api/prescriptions/${rx.id}/revise`,
              { method: "POST", body: { lines, overrides, reason: reason.trim() } },
            );
            setDraft(null);
            onClose();
            await onDone(r.prescription.number);
            await printPrescription(r.prescription.id);
          }}
        >
          <label>
            {t("rx.revise.reason")}
            <input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
          </label>
        </RxForm>
        <div className="actions end">
          <button
            onClick={() => {
              setDraft(null);
              onClose();
            }}
          >
            {t("common.cancel")}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function Renew({
  rx,
  patientId,
  consultationId,
  onClose,
  onDone,
}: {
  rx: Prescription;
  patientId: string;
  consultationId: string;
  onClose: () => void;
  onDone: (number: string) => Promise<void>;
}): ReactNode {
  const alerts = useAlerts(patientId);
  const stock = useAvailability(rx.lines.map((l) => l.drugCode));
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const sign = async (): Promise<void> => {
    setError(null);
    setBusy(true);
    try {
      const overrides = await alerts.justified(sent(editable(rx)));
      const r = await api<{ id: string; number: string }>(`/api/prescriptions/${rx.id}/renew`, {
        method: "POST",
        body: { consultationId, overrides },
      });
      onClose();
      await onDone(r.number);
      await printPrescription(r.id);
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={t("rx.renew.title", { number: rx.number })}
      describe={t("rx.renew.help")}
      onClose={onClose}
    >
      <div className="form" data-renew={rx.number}>
        <Lines rx={rx} stock={stock} />
        {alerts.view}
        <ErrorBox error={error} />
        <div className="actions end">
          <button onClick={onClose}>{t("common.cancel")}</button>
          <Btn
            className="primary"
            why={busy ? t("common.loading") : null}
            onClick={() => void sign()}
            data-sign-rx
          >
            {t("rx.renew.sign")}
          </Btn>
        </div>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ ordonnances du patient */

function Lines({
  rx,
  stock,
}: {
  rx: Prescription;
  stock?: (code: string) => ReactNode;
}): ReactNode {
  return (
    <ul className="plain">
      {rx.lines.map((l) => (
        <li key={l.drugCode}>
          <bdi>
            {l.dci} {l.strength}
          </bdi>{" "}
          :{" "}
          {t("rx.line", {
            dose: l.dose,
            perDay: l.perDay,
            days: l.days,
            route: t(`rx.route.${l.route}`),
          })}
          {stock?.(l.drugCode)}
        </li>
      ))}
    </ul>
  );
}

/** Toutes les ordonnances du patient. Lues seulement quand on ouvre la liste : l'accès est tracé. */
export function PatientPrescriptions({
  patientId,
  consultationId = null,
  version = 0,
}: {
  patientId: string;
  /** Consultation ouverte du médecin : sans elle, on ne renouvelle pas. */
  consultationId?: string | null;
  /** Change après une signature : la liste ouverte se relit. */
  version?: number;
}): ReactNode {
  const [open, setOpen] = useState(false);
  if (!can("prescription:read")) return null;
  return (
    <details data-patient-rx onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{t("rx.patient")}</summary>
      {open && <List key={version} patientId={patientId} consultationId={consultationId} />}
    </details>
  );
}

function List({
  patientId,
  consultationId,
}: {
  patientId: string;
  consultationId: string | null;
}): ReactNode {
  const live = useLiveFor(
    useCallback(
      async () =>
        (await api<{ prescriptions: Prescription[] }>(`/api/patients/${patientId}/prescriptions`))
          .prescriptions,
      [patientId],
    ),
  );
  const [notice, setNotice] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [doing, setDoing] = useState<{ what: "renew" | "revise"; rx: Prescription } | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);
  if (!live.data) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={3} />;
  const close = (): void => setDoing(null);
  const done = async (number: string): Promise<void> => {
    setNotice(t("rx.signed", { number }));
    await live.reload();
  };
  return (
    <div className="stack">
      <Notice>{notice}</Notice>
      <ErrorBox error={error ?? live.error} />
      {live.data.length === 0 && <Empty icon="doctor">{t("rx.none")}</Empty>}
      <ul className="plain">
        {live.data.map((rx) => {
          const valid = rx.status !== "cancelled" && rx.status !== "superseded";
          const why = !isMe(rx.prescriber.id)
            ? t("rx.why.prescriber")
            : rx.status !== "pending"
              ? t("rx.why.dispensed")
              : null;
          return (
            <li key={rx.id} className="stack" data-rx={rx.number} data-status={rx.status}>
              <div>
                <strong className={valid ? undefined : "voided"}>{rx.number}</strong>{" "}
                <span className="badge">{t(`pharmacy.status.${rx.status}`)}</span>
                <br />
                <span className="muted">
                  {showTime(rx.signedAt)} · <bdi>{rx.prescriber.name ?? rx.prescriber.id}</bdi>
                </span>
              </div>
              <Lines rx={rx} />
              {rx.revisionReason && (
                <p className="muted">{t("rx.revised", { why: rx.revisionReason })}</p>
              )}
              {rx.cancelReason && (
                <p className="muted">{t("care.voided", { why: rx.cancelReason })}</p>
              )}
              {valid && (
                <div className="actions">
                  <button
                    onClick={() => {
                      setError(null);
                      printPrescription(rx.id).catch(setError);
                    }}
                    aria-label={`${t("rx.print")} ${rx.number}`}
                  >
                    {t("rx.print")}
                  </button>
                  {can("prescription:write") && (
                    <>
                      <Btn
                        why={consultationId ? null : t("rx.why.consultation")}
                        onClick={() => setDoing({ what: "renew", rx })}
                        aria-label={`${t("rx.renew")} ${rx.number}`}
                      >
                        {t("rx.renew")}
                      </Btn>
                      <Btn
                        why={why}
                        onClick={() => setDoing({ what: "revise", rx })}
                        aria-label={`${t("rx.revise")} ${rx.number}`}
                      >
                        {t("rx.revise")}
                      </Btn>
                      <Btn
                        className="quiet-danger"
                        why={why}
                        onClick={() => setCancelling(`/api/prescriptions/${rx.id}/cancel`)}
                        aria-label={`${t("rx.cancel")} ${rx.number}`}
                      >
                        {t("rx.cancel")}
                      </Btn>
                    </>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {doing?.what === "revise" && (
        <Revise rx={doing.rx} patientId={patientId} onClose={close} onDone={done} />
      )}
      {doing?.what === "renew" && consultationId && (
        <Renew
          rx={doing.rx}
          patientId={patientId}
          consultationId={consultationId}
          onClose={close}
          onDone={done}
        />
      )}
      <VoidDialog
        path={cancelling}
        title={t("rx.cancel.title")}
        help={t("rx.cancel.help")}
        action={t("rx.cancel")}
        onClose={() => setCancelling(null)}
        onDone={live.reload}
      />
    </div>
  );
}
