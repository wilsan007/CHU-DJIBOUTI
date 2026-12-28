import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, ApiError, can, isMe } from "../api.ts";
import {
  momentIso,
  MomentFields,
  outageName,
  useOutages,
  type Entry,
  type Kind,
  type Moment,
  type Outage,
  type OutageDetail,
} from "../downtime.tsx";
import { t } from "../i18n.ts";
import { localDay, localStamp, localTime, useRun, WithReason } from "../inpatient.tsx";
import { openScreen } from "../nav.ts";
import { Btn, Callout, Empty, ErrorBox, Notice, Skeleton, useDraft, useLiveFor } from "../ui.tsx";
import { Prescribe, type PrescribeDraft } from "./stay/Treatments.tsx";

/** Ressaisie d'une fiche papier : une ligne à la fois, à l'heure réelle, avec les mêmes contrôles qu'en temps normal. */

interface StayRef {
  id: string;
  number: string;
  status?: string;
  bedCode: string | null;
  patient: { name: string; identifier: string } | null;
}
interface Sheet {
  number: string;
  form: string | null;
  kinds: Kind[];
  printedAt: string | null;
  stay: StayRef | null;
  lines: { line: number; kind: Kind; status: string; by: string | null; at: string }[];
}
const ON_STAY: readonly string[] = ["record", "administration", "prescription", "note", "bed"];
/** Écran habituel où se fait une admission, une demande ou un paiement. */
const SCREEN: Partial<Record<Kind, string>> = {
  admission: "reception",
  order: "doctor",
  payment: "cashier",
};
const stayName = (s: StayRef): string =>
  [s.bedCode, s.patient?.name, s.patient?.identifier, s.number].filter(Boolean).join(" · ");

export function CatchUp({ onDeclare }: { onDeclare: () => void }): ReactNode {
  const live = useOutages();
  const [picked, setPicked] = useState<string | null>(null);
  const open = live.data?.filter((o) => !o.closedAt) ?? [];
  const outage = open.find((o) => o.id === picked) ?? open[0];
  if (!live.data) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={4} />;
  if (!outage)
    return (
      <Empty
        icon="downtime"
        big
        action={
          <button className="primary" onClick={onDeclare}>
            {t("down.declare")}
          </button>
        }
      >
        {t("down.catch.none")}
      </Empty>
    );
  return (
    <div className="stack" data-catchup>
      <label>
        {t("down.outage")}
        <select value={outage.id} onChange={(e) => setPicked(e.target.value)}>
          {open.map((o) => (
            <option key={o.id} value={o.id}>
              {outageName(o)}
            </option>
          ))}
        </select>
      </label>
      <Work key={outage.id} outage={outage} />
    </div>
  );
}

function Work({ outage }: { outage: Outage }): ReactNode {
  const live = useLiveFor(
    useCallback(() => api<OutageDetail>(`/api/downtime/outages/${outage.id}`), [outage.id]),
    15_000,
  );
  const [text, setText] = useState("");
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const { error, notice, run } = useRun();
  const [said, setSaid] = useState("");
  const read = async (number: string): Promise<void> => {
    setSheet(
      await api<Sheet>(`/api/downtime/sheets/${encodeURIComponent(number.trim().toUpperCase())}`),
    );
  };
  const mine = live.data?.entries.filter((e) => e.status === "started" && isMe(e.recordedBy.id));
  const voided = sheet?.lines.some((l) => l.kind === "void");
  return (
    <>
      <Pending entries={mine ?? []} onDone={live.reload} />
      <form
        className="block form"
        data-open-sheet
        onSubmit={(e) => {
          e.preventDefault();
          setSaid("");
          setSheet(null);
          void run(() => read(text));
        }}
      >
        <label>
          {t("down.sheet")}
          <input
            value={text}
            dir="ltr"
            autoComplete="off"
            data-sheet-number
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <p className="muted">{t("down.sheet.hint")}</p>
        <div className="actions">
          <Btn
            type="submit"
            className="primary"
            why={text.trim().length < 3 ? t("down.sheet.why") : null}
          >
            {t("down.sheet.open")}
          </Btn>
        </div>
      </form>
      <ErrorBox error={error} />
      <Notice>{notice || said}</Notice>
      {sheet && (
        <div className="block form" data-sheet-card={sheet.number}>
          <h3>
            {t(sheet.form ? `down.form.${sheet.form}` : "down.form.hand")}{" "}
            <span className="code">{sheet.number}</span>
          </h3>
          {sheet.stay && (
            <p>
              <strong dir="auto">{stayName(sheet.stay)}</strong>
            </p>
          )}
          {sheet.lines.length > 0 && (
            <>
              <p>{t("down.lines.done")}</p>
              <ul className="plain" data-lines-done>
                {sheet.lines.map((l) => (
                  <li key={l.line}>
                    {l.kind === "void"
                      ? t("down.lines.void", { name: l.by ?? "—", at: localStamp(l.at) })
                      : t("down.lines.one", {
                          n: l.line,
                          what: t(`down.kind.${l.kind}`),
                          name: l.by ?? "—",
                          at: localStamp(l.at),
                        })}
                  </li>
                ))}
              </ul>
            </>
          )}
          {!voided && sheet.kinds.length === 0 && (
            <Callout tone="warn">{t("down.kinds.none")}</Callout>
          )}
          {!voided && sheet.kinds.length > 0 && (
            <Line
              key={sheet.number}
              outage={outage}
              sheet={sheet}
              onSaved={async (message) => {
                setSaid(message);
                await Promise.all([read(sheet.number), live.reload()]);
              }}
            />
          )}
          {sheet.lines.length === 0 && (
            <WithReason
              danger
              action={t("down.void")}
              label={t("down.void.why")}
              onConfirm={(reason) =>
                run(async () => {
                  await api("/api/downtime/entries", {
                    method: "POST",
                    body: { kind: "void", outageId: outage.id, sheet: sheet.number, reason },
                  });
                  await Promise.all([read(sheet.number), live.reload()]);
                  return t("down.void.done");
                })
              }
            />
          )}
        </div>
      )}
    </>
  );
}

/** Ligne de la fiche : ce que c'est, son numéro, son heure réelle, puis le contenu. */
function Line({
  outage,
  sheet,
  onSaved,
}: {
  outage: Outage;
  sheet: Sheet;
  onSaved: (message: string) => Promise<void>;
}): ReactNode {
  const single = sheet.form === "order" || sheet.form === "receipt";
  const [kind, setKind] = useState<Kind>(sheet.kinds[0] as Kind);
  const [line, setLine] = useState("");
  const [moment, setMoment] = useState<Moment>({ date: localDay(outage.startedAt), time: "" });
  const [stay, setStay] = useState<string>(sheet.stay?.id ?? "");
  // Sur la fiche d'admission, la ligne 1 est l'admission et la ligne 2 l'entrée au lit : rien à recopier.
  const fixed =
    single || kind === "admission" ? 1 : sheet.form === "admission" && kind === "bed" ? 2 : null;
  const n = fixed ?? Number(line);
  const at = momentIso(moment);
  const used = sheet.lines.find((l) => l.line === n);
  const why = !(Number.isInteger(n) && n >= 1 && n <= 999)
    ? t("down.why.line")
    : used
      ? t("down.why.used", { n, name: used.by ?? "—" })
      : !at
        ? t("down.why.time")
        : Date.parse(at) < Date.parse(outage.startedAt) ||
            Date.parse(at) > Date.parse(outage.endedAt)
          ? t("down.why.outside")
          : ON_STAY.includes(kind) && !stay
            ? t("down.why.stay")
            : null;
  const send = async (body: object): Promise<void> => {
    await api("/api/downtime/entries", {
      method: "POST",
      body: {
        kind,
        outageId: outage.id,
        sheet: sheet.number,
        line: n,
        occurredAt: at,
        ...(ON_STAY.includes(kind) ? { stayId: stay } : {}),
        ...body,
      },
    });
  };
  const done = async (): Promise<void> => {
    setLine("");
    setMoment({ ...moment, time: "" });
    await onSaved(t(ON_STAY.includes(kind) ? "down.saved" : "down.taken"));
  };
  const common = { why, send, onDone: done };
  return (
    <div className="form" data-line-form>
      <label>
        {t("down.what")}
        <select
          value={kind}
          data-kind
          onChange={(e) => {
            setKind(e.target.value as Kind);
            if (!sheet.stay) setStay("");
          }}
        >
          {sheet.kinds.map((k) => (
            <option key={k} value={k}>
              {t(`down.kind.${k}`)}
            </option>
          ))}
        </select>
      </label>
      {!sheet.stay && ON_STAY.includes(kind) && (
        <StaySelect waiting={kind === "bed"} value={stay} onChange={setStay} />
      )}
      <div className="care-grid">
        {fixed === null && (
          <label>
            {t("down.line")}
            <input
              inputMode="numeric"
              value={line}
              data-line
              onChange={(e) => setLine(e.target.value)}
            />
          </label>
        )}
        <MomentFields
          name="real"
          dateLabel={t("down.real.date")}
          timeLabel={t("down.real.time")}
          value={moment}
          onChange={setMoment}
        />
      </div>
      {kind === "record" && <RecordFields {...common} />}
      {kind === "administration" && (
        <DoseFields {...common} stayId={stay} date={moment.date} key={`${stay}${moment.date}`} />
      )}
      {kind === "prescription" && <PrescriptionFields {...common} sheet={sheet.number} />}
      {kind === "note" && <NoteFields {...common} />}
      {kind === "bed" && <BedFields {...common} />}
      {(kind === "admission" || kind === "order") && <TakeFields {...common} kind={kind} />}
      {kind === "payment" && <PaymentFields {...common} />}
    </div>
  );
}

interface Common {
  /** Pourquoi la ligne n'est pas prête (numéro, heure, patient) ; le contenu ajoute sa propre raison. */
  why: string | null;
  send: (body: object) => Promise<void>;
  onDone: () => Promise<void>;
}

function Save({
  why,
  onClick,
  children,
}: {
  why: string | null;
  onClick: () => void;
  children?: ReactNode;
}): ReactNode {
  return (
    <div className="actions">
      <Btn className="primary" why={why} data-save-line onClick={onClick}>
        {children ?? t("common.save")}
      </Btn>
    </div>
  );
}

function StaySelect({
  waiting,
  value,
  onChange,
}: {
  waiting: boolean;
  value: string;
  onChange: (id: string) => void;
}): ReactNode {
  const [stays, setStays] = useState<StayRef[]>([]);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    api<{ stays: StayRef[] }>("/api/stays")
      .then((r) => setStays(r.stays))
      .catch(setError);
  }, []);
  const list = stays.filter((s) =>
    waiting
      ? s.status === "awaiting_payment"
      : s.status === "admitted" || s.status === "discharge_pending",
  );
  return (
    <>
      <label>
        {t("down.stay")}
        <select value={value} data-stay-select onChange={(e) => onChange(e.target.value)}>
          <option value="">{t("plan.choose")}</option>
          {list.map((s) => (
            <option key={s.id} value={s.id}>
              {stayName(s)}
            </option>
          ))}
        </select>
      </label>
      <p className="muted">{t(waiting ? "down.stay.waiting" : "down.stay.hint")}</p>
      <ErrorBox error={error} />
    </>
  );
}

const VITALS = ["temperature", "pulse", "systolic", "diastolic", "spo2", "weight", "height"];
const num = (s: string): number => Number(s.replace(",", "."));

function RecordFields({ why, send, onDone }: Common): ReactNode {
  const [values, setValues] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [unusual, setUnusual] = useState<string[]>([]);
  const { error, run } = useRun(onDone);
  const filled = VITALS.filter((k) => (values[k] ?? "").trim() !== "");
  const own =
    filled.length === 0 && !note.trim()
      ? t("stay.nursing.why")
      : filled.some((k) => !Number.isFinite(num(values[k] ?? "")))
        ? t("why.number")
        : null;
  const save = (confirm: boolean): Promise<boolean> =>
    run(async () => {
      try {
        await send({
          record: {
            vitals: filled.map((kind) => ({ kind, value: num(values[kind] ?? "") })),
            ...(note.trim() ? { note: note.trim() } : {}),
            confirm,
          },
        });
      } catch (e) {
        if (e instanceof ApiError && e.code === "value_needs_confirmation")
          setUnusual((e.details as { kinds: string[] }).kinds);
        throw e;
      }
      setValues({});
      setNote("");
      setUnusual([]);
    });
  return (
    <>
      <div className="care-grid">
        {VITALS.map((k) => (
          <label key={k}>
            {t(`consult.vital.${k}`)}
            <input
              inputMode="decimal"
              value={values[k] ?? ""}
              data-paper-vital={k}
              onChange={(e) => {
                setUnusual([]);
                setValues({ ...values, [k]: e.target.value });
              }}
            />
          </label>
        ))}
      </div>
      <label>
        {t("stay.nursing.note")}
        <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <ErrorBox error={error} />
      <Save why={why ?? own} onClick={() => void save(unusual.length > 0)}>
        {unusual.length > 0
          ? t("stay.nursing.confirm", {
              list: unusual.map((k) => t(`consult.vital.${k}`)).join(", "),
            })
          : undefined}
      </Save>
    </>
  );
}

interface CareDay {
  doses: {
    order: { id: string; label: string; dose: number | null };
    scheduledFor: string;
    administration: object | null;
  }[];
  asNeeded: { order: { id: string; label: string; dose: number | null } }[];
}
/** Prises prévues ce jour-là et pas encore enregistrées, puis les traitements « si besoin ». */
function DoseFields({
  why,
  send,
  onDone,
  stayId,
  date,
}: Common & { stayId: string; date: string }): ReactNode {
  const [day, setDay] = useState<CareDay | null>(null);
  const [stale, setStale] = useState<unknown>(null);
  const [pick, setPick] = useState("");
  const [outcome, setOutcome] = useState("given");
  const [dose, setDose] = useState("");
  const [reason, setReason] = useState("");
  const load = useCallback(async () => {
    if (!stayId || !date) return;
    setDay(await api<CareDay>(`/api/stays/${stayId}/care?date=${date}`));
  }, [stayId, date]);
  useEffect(() => {
    load().catch(setStale);
  }, [load]);
  const { error, run } = useRun(async () => {
    await onDone();
    await load();
  });
  const options = [
    ...(day?.doses ?? [])
      .filter((d) => !d.administration)
      .map((d) => ({
        key: `${d.order.id}|${d.scheduledFor}`,
        orderId: d.order.id,
        scheduledFor: d.scheduledFor,
        text: `${localTime(d.scheduledFor)} · ${d.order.label}`,
      })),
    ...(day?.asNeeded ?? []).map((d) => ({
      key: d.order.id,
      orderId: d.order.id,
      scheduledFor: undefined,
      text: `${t("stay.treat.asNeeded")} · ${d.order.label}`,
    })),
  ];
  const chosen = options.find((o) => o.key === pick);
  const needs = outcome !== "given" || dose.trim() !== "";
  const own = !chosen
    ? t("down.dose.why")
    : dose.trim() && !(num(dose) > 0)
      ? t("why.number")
      : needs && reason.trim().length < 3
        ? t("why.reason", { n: 3 })
        : null;
  return (
    <>
      <label>
        {t("down.dose")}
        <select value={pick} data-dose-select onChange={(e) => setPick(e.target.value)}>
          <option value="">{t("plan.choose")}</option>
          {options.map((o) => (
            <option key={o.key} value={o.key}>
              {o.text}
            </option>
          ))}
        </select>
      </label>
      {day && options.length === 0 && <p className="muted">{t("down.dose.none")}</p>}
      <div className="care-grid">
        <label>
          {t("down.dose.result")}
          <select value={outcome} onChange={(e) => setOutcome(e.target.value)}>
            {["given", "refused", "withheld"].map((o) => (
              <option key={o} value={o}>
                {t(`stay.dose.outcome.${o}`)}
              </option>
            ))}
          </select>
        </label>
        {outcome === "given" && (
          <label>
            {t("down.dose.other")}
            <input inputMode="decimal" value={dose} onChange={(e) => setDose(e.target.value)} />
          </label>
        )}
      </div>
      {needs && (
        <label>
          {t("common.reason")}
          <input value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
      )}
      <ErrorBox error={error ?? stale} />
      <Save
        why={why ?? own}
        onClick={() =>
          void run(async () => {
            await send({
              orderId: chosen?.orderId,
              outcome,
              ...(chosen?.scheduledFor ? { scheduledFor: chosen.scheduledFor } : {}),
              ...(outcome === "given" && dose.trim() ? { doseGiven: num(dose) } : {}),
              ...(needs ? { reason: reason.trim() } : {}),
            });
            setPick("");
            setDose("");
            setReason("");
            setOutcome("given");
          })
        }
      />
    </>
  );
}

function PrescriptionFields({ why, send, onDone, sheet }: Common & { sheet: string }): ReactNode {
  const [draft, setDraft] = useDraft<PrescribeDraft>(`panne-traitement:${sheet}`);
  return (
    <Prescribe
      draft={draft}
      setDraft={setDraft}
      blocked={why}
      post={(treatment) => send({ treatment })}
      onDone={() => void onDone()}
      onCancel={() => setDraft(null)}
    />
  );
}

function NoteFields({ why, send, onDone }: Common): ReactNode {
  const [text, setText] = useState("");
  const { error, run } = useRun(onDone);
  return (
    <>
      <label>
        {t("stay.notes.new")}
        <textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <ErrorBox error={error} />
      <Save
        why={why ?? (text.trim().length < 3 ? t("why.text", { n: 3 }) : null)}
        onClick={() =>
          void run(async () => {
            await send({ text: text.trim() });
            setText("");
          })
        }
      />
    </>
  );
}

function BedFields({ why, send, onDone }: Common): ReactNode {
  const [beds, setBeds] = useState<
    { code: string; ward: string; label: string; active: boolean; occupied: boolean }[]
  >([]);
  const [stale, setStale] = useState<unknown>(null);
  const [bed, setBed] = useState("");
  const { error, run } = useRun(onDone);
  useEffect(() => {
    api<{ beds: typeof beds }>("/api/beds")
      .then((r) => setBeds(r.beds.filter((b) => b.active && !b.occupied)))
      .catch(setStale);
  }, []);
  return (
    <>
      <label>
        {t("hosp.bed")}
        <select value={bed} data-bed-select onChange={(e) => setBed(e.target.value)}>
          <option value="">{t("hosp.bed.choose")}</option>
          {beds.map((b) => (
            <option key={b.code} value={b.code}>
              {b.ward} · {b.code}
            </option>
          ))}
        </select>
      </label>
      <ErrorBox error={error ?? stale} />
      <Save
        why={why ?? (bed ? null : t("down.why.bed"))}
        onClick={() => void run(() => send({ bedCode: bed }))}
      />
    </>
  );
}

/** Admission et demande : la fiche est réservée, puis la saisie se fait dans l'écran habituel. */
function TakeFields({ why, send, onDone, kind }: Common & { kind: Kind }): ReactNode {
  const { error, run } = useRun(onDone);
  return (
    <>
      <p>{t(`down.take.${kind}`)}</p>
      <ErrorBox error={error} />
      <Save why={why} onClick={() => void run(() => send({}))}>
        {t("down.take")}
      </Save>
    </>
  );
}
function PaymentFields({ why, send, onDone }: Common): ReactNode {
  const [amount, setAmount] = useState("");
  const { error, run } = useRun(onDone);
  const ok = /^\d{1,9}$/.test(amount.replace(/\s/g, ""));
  return (
    <>
      <p>{t("down.take.payment")}</p>
      <label>
        {t("down.amount")}
        <input
          inputMode="numeric"
          value={amount}
          data-paper-amount
          onChange={(e) => setAmount(e.target.value)}
        />
      </label>
      <ErrorBox error={error} />
      <Save
        why={why ?? (ok ? null : t("why.number"))}
        onClick={() =>
          void run(async () => {
            await send({ amount: Number(amount.replace(/\s/g, "")) });
            setAmount("");
          })
        }
      >
        {t("down.take")}
      </Save>
    </>
  );
}

/* ------------------------------------------------------------------ fiches commencées */

/** Fiches prises et pas encore reliées : elles bloquent la clôture de la panne. */
export function Pending({
  entries,
  onDone,
}: {
  entries: Entry[];
  onDone: () => Promise<void>;
}): ReactNode {
  if (entries.length === 0) return null;
  return (
    <div className="stack" data-pending>
      <h3>
        {t("down.pending")} <span className="badge">{entries.length}</span>
      </h3>
      <ul className="plain">
        {entries.map((e) => (
          <PendingEntry key={e.id} entry={e} onDone={onDone} />
        ))}
      </ul>
    </div>
  );
}
function PendingEntry({
  entry: e,
  onDone,
}: {
  entry: Entry;
  onDone: () => Promise<void>;
}): ReactNode {
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [differs, setDiffers] = useState(false);
  const { error, run } = useRun(onDone);
  const mayAct = isMe(e.recordedBy.id) || can("downtime:manage");
  const screen = SCREEN[e.kind];
  const link = (): Promise<boolean> =>
    run(async () => {
      try {
        await api(`/api/downtime/entries/${e.id}/link`, {
          method: "POST",
          body: {
            reference: reference.trim(),
            ...(differs && note.trim() ? { note: note.trim() } : {}),
          },
        });
      } catch (x) {
        if (x instanceof ApiError && x.code === "amount_differs") setDiffers(true);
        throw x;
      }
    });
  return (
    <li className="block form" data-pending-entry={e.sheet}>
      <p className="row-top">
        <strong>
          {t(`down.kind.${e.kind}`)} <span className="code">{e.sheet}</span>
        </strong>
        <span className="muted">
          {localStamp(e.occurredAt)} · {e.recordedBy.name}
        </span>
      </p>
      {mayAct && (
        <>
          <p>{t(`down.link.${e.kind}`)}</p>
          {screen && isMe(e.recordedBy.id) && (
            <button onClick={() => openScreen(screen)}>
              {t("down.link.screen", { screen: t(`nav.${screen}`) })}
            </button>
          )}
          <label>
            {t(`down.reference.${e.kind}`)}
            <input
              dir="ltr"
              autoComplete="off"
              value={reference}
              data-reference
              onChange={(x) => setReference(x.target.value)}
            />
          </label>
          {differs && (
            <label>
              {t("down.differs")}
              <input value={note} data-differs onChange={(x) => setNote(x.target.value)} />
            </label>
          )}
          <ErrorBox error={error} />
          <div className="actions">
            <Btn
              className="primary"
              data-link
              why={
                reference.trim().length < 3
                  ? t("down.reference.why")
                  : differs && note.trim().length < 3
                    ? t("why.reason", { n: 3 })
                    : null
              }
              onClick={() => void link()}
            >
              {t("down.link")}
            </Btn>
            <WithReason
              action={t("down.release")}
              onConfirm={(reason) =>
                run(async () => {
                  await api(`/api/downtime/entries/${e.id}/release`, {
                    method: "POST",
                    body: { reason },
                  });
                })
              }
            />
          </div>
        </>
      )}
    </li>
  );
}
