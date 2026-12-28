import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, can } from "../api.ts";
import {
  FORMS,
  momentIso,
  MomentFields,
  momentOf,
  outageName,
  useOutages,
  type Form,
  type Moment,
  type Outage,
  type OutageDetail,
} from "../downtime.tsx";
import { t } from "../i18n.ts";
import { localStamp, today, useRun, WithReason } from "../inpatient.tsx";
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
  useLive,
  useLiveFor,
} from "../ui.tsx";
import { CatchUp, Pending } from "./DowntimeEntry.tsx";

/** P6-08 : préparer les fiches papier avant une panne, ressaisir après, suivre jusqu'à la clôture. */
const TABS = ["prepare", "catchup", "follow"] as const;

export function Downtime(): ReactNode {
  const [tab, setTab] = useState<(typeof TABS)[number]>("prepare");
  return (
    <section>
      <PageHead title={t("nav.downtime")} sub={t("down.sub")} />
      <Tabs
        name={t("nav.downtime")}
        tabs={TABS}
        current={tab}
        onPick={setTab}
        label={(x) => t(`down.tab.${x}`)}
      />
      {tab === "prepare" && <Prepare />}
      {tab === "catchup" && <CatchUp onDeclare={() => setTab("follow")} />}
      {tab === "follow" && <Follow />}
    </section>
  );
}

/* ------------------------------------------------------------------ préparer */

const FORM_PERMISSION: Record<Form, string> = {
  admission: "billing:admit",
  record: "inpatient:administer",
  order: "order:place",
  receipt: "billing:pay",
};
const FILES: Record<Form, string> = {
  admission: "admission.html",
  record: "releve.html",
  order: "demande.html",
  receipt: "recu.html",
};
interface Print {
  title: string;
  html: string;
}

function Prepare(): ReactNode {
  const [print, setPrint] = useState<Print | null>(null);
  return (
    <div className="stack">
      {can("stay:read") && <WardPrint onPrint={setPrint} />}
      <Blanks onPrint={setPrint} />
      <Files />
      {print && (
        <PrintDialog title={print.title} html={print.html} onClose={() => setPrint(null)} />
      )}
    </div>
  );
}

function WardPrint({ onPrint }: { onPrint: (p: Print) => void }): ReactNode {
  const [wards, setWards] = useState<string[]>([]);
  const [ward, setWard] = useState("");
  const last = useLive(
    useCallback(
      async () =>
        (
          await api<{ prints: { ward: string; printedAt: string; by: string | null }[] }>(
            "/api/downtime/ward-prints",
          )
        ).prints,
      [],
    ),
    60_000,
  );
  const { error, run } = useRun(last.reload);
  const [failed, setFailed] = useState<unknown>(null);
  useEffect(() => {
    api<{ beds: { ward: string; active: boolean }[] }>("/api/beds")
      .then((r) => setWards([...new Set(r.beds.filter((b) => b.active).map((b) => b.ward))]))
      .catch(setFailed);
  }, []);
  const send = (): Promise<boolean> =>
    run(async () => {
      const r = await api<{ html: string }>("/api/downtime/ward-prints", {
        method: "POST",
        body: { ward },
      });
      onPrint({ title: t("down.ward.title"), html: r.html });
    });
  return (
    <div className="block form" data-ward-print>
      <h3>{t("down.ward.title")}</h3>
      <p>{t("down.ward.hint")}</p>
      <label>
        {t("down.ward")}
        <select value={ward} onChange={(e) => setWard(e.target.value)}>
          <option value="">{t("plan.choose")}</option>
          {wards.map((w) => (
            <option key={w}>{w}</option>
          ))}
        </select>
      </label>
      <ErrorBox error={error ?? failed ?? last.error} />
      <div className="actions">
        <Btn
          className="primary"
          data-print-ward
          why={ward ? null : t("down.ward.why")}
          onClick={() => void send()}
        >
          {t("down.ward.print")}
        </Btn>
      </div>
      <ul className="plain">
        {last.data?.map((p) => (
          <li key={p.ward} data-last-print={p.ward}>
            {t("down.ward.last", { ward: p.ward, at: localStamp(p.printedAt), name: p.by ?? "—" })}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Blanks({ onPrint }: { onPrint: (p: Print) => void }): ReactNode {
  const mine = FORMS.filter((f) => can("downtime:manage") || can(FORM_PERMISSION[f]));
  const [form, setForm] = useState<Form | "">(mine[0] ?? "");
  const [count, setCount] = useState("10");
  const { error, run } = useRun();
  const n = Number(count);
  const ok = Number.isInteger(n) && n >= 1 && n <= 50;
  const send = (): Promise<boolean> =>
    run(async () => {
      const r = await api<{ html: string }>("/api/downtime/blank-prints", {
        method: "POST",
        body: { form, count: n },
      });
      onPrint({ title: t(`down.form.${form}`), html: r.html });
    });
  return (
    <div className="block form" data-blank-print>
      <h3>{t("down.blank.title")}</h3>
      <p>{t("down.blank.hint")}</p>
      <div className="care-grid">
        <label>
          {t("down.form")}
          <select value={form} onChange={(e) => setForm(e.target.value as Form)}>
            {mine.map((f) => (
              <option key={f} value={f}>
                {t(`down.form.${f}`)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("down.blank.count")}
          <input inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} />
        </label>
      </div>
      <ErrorBox error={error} />
      <div className="actions">
        <Btn
          className="primary"
          data-print-blank
          why={!form ? t("down.blank.why.form") : ok ? null : t("down.blank.why.count")}
          onClick={() => void send()}
        >
          {t("down.blank.print")}
        </Btn>
      </div>
    </div>
  );
}

/** Fichiers sans numéro : ils s'ouvrent et s'impriment même quand le serveur ne répond plus, s'ils ont été copiés avant. */
function Files(): ReactNode {
  const { error, notice, run } = useRun();
  const save = (form: Form): Promise<boolean> =>
    run(async () => {
      const read = async (name: string): Promise<string> => {
        const r = await fetch(`/secours/${name}`);
        if (!r.ok) throw new Error(name);
        return r.text();
      };
      const [page, css] = await Promise.all([read(FILES[form]), read("secours.css")]);
      // La mise en page est placée dans le fichier : il reste entier une fois copié sur une clé.
      const whole = page.replace(/<link rel="stylesheet"[^>]*>/, () => `<style>${css}</style>`);
      const url = URL.createObjectURL(new Blob([whole], { type: "text/html" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `secours-${FILES[form]}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      return t("down.files.saved", { name: a.download });
    });
  return (
    <div className="block" data-files>
      <h3>{t("down.files.title")}</h3>
      <p>{t("down.files.hint")}</p>
      <ErrorBox error={error} />
      <Notice>{notice}</Notice>
      <ul className="plain">
        {FORMS.map((f) => (
          <li key={f} className="item" data-file={f}>
            <span className="grow">{t(`down.form.${f}`)}</span>
            <a href={`/secours/${FILES[f]}`} target="_blank" rel="noreferrer">
              {t("down.files.open")}
              <span className="visually-hidden"> {t(`down.form.${f}`)}</span>
            </a>
            <button onClick={() => void save(f)}>
              {t("down.files.save")}
              <span className="visually-hidden"> {t(`down.form.${f}`)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------ pannes */

function Follow(): ReactNode {
  const live = useOutages();
  const [picked, setPicked] = useState<string | null>(null);
  const id = picked ?? live.data?.[0]?.id ?? null;
  return (
    <div className="stack">
      <Declare
        onDone={async (o) => {
          await live.reload();
          setPicked(o.id);
        }}
      />
      <ErrorBox error={live.error} />
      {!live.data && !live.error && <Skeleton rows={3} />}
      {live.data?.length === 0 && <Empty icon="downtime">{t("down.outage.none")}</Empty>}
      {live.data && live.data.length > 0 && (
        <label>
          {t("down.outage")}
          <select value={id ?? ""} onChange={(e) => setPicked(e.target.value)} data-follow-outage>
            {live.data.map((o) => (
              <option key={o.id} value={o.id}>
                {outageName(o)} · {t(o.closedAt ? "down.outage.closed" : "down.outage.open")}
              </option>
            ))}
          </select>
        </label>
      )}
      {id && <OutageCard key={id} id={id} onChanged={live.reload} />}
    </div>
  );
}

const useTimes = (start: Moment, end: Moment) => {
  const [from, setFrom] = useState(start);
  const [to, setTo] = useState(end);
  const startedAt = momentIso(from);
  const endedAt = momentIso(to);
  const why =
    !startedAt || !endedAt
      ? t("down.why.time")
      : Date.parse(endedAt) <= Date.parse(startedAt)
        ? t("down.why.order")
        : Date.parse(endedAt) > Date.now()
          ? t("down.why.future")
          : null;
  const fields = (
    <>
      <MomentFields
        name="from"
        dateLabel={t("down.start.date")}
        timeLabel={t("down.start.time")}
        value={from}
        onChange={setFrom}
      />
      <MomentFields
        name="to"
        dateLabel={t("down.end.date")}
        timeLabel={t("down.end.time")}
        value={to}
        onChange={setTo}
      />
    </>
  );
  return { body: { startedAt, endedAt }, why, fields };
};

function Declare({ onDone }: { onDone: (o: Outage) => Promise<void> }): ReactNode {
  const [open, setOpen] = useState(false);
  return open ? (
    <DeclareForm
      onClose={() => setOpen(false)}
      onDone={async (o) => {
        await onDone(o);
        setOpen(false);
      }}
    />
  ) : (
    <div className="actions">
      <button className="primary" data-declare onClick={() => setOpen(true)}>
        {t("down.declare")}
      </button>
    </div>
  );
}
function DeclareForm({
  onDone,
  onClose,
}: {
  onDone: (o: Outage) => Promise<void>;
  onClose: () => void;
}): ReactNode {
  const day = today();
  const times = useTimes({ date: day, time: "" }, { date: day, time: "" });
  const [note, setNote] = useState("");
  const { error, run } = useRun();
  const short = note.trim().length > 0 && note.trim().length < 3;
  return (
    <div className="block form" data-declare-form>
      <h3>{t("down.declare")}</h3>
      <p>{t("down.declare.hint")}</p>
      {times.fields}
      <label>
        {t("down.outage.note")}
        <input value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <ErrorBox error={error} />
      <div className="actions">
        <Btn
          className="primary"
          data-send-declare
          why={times.why ?? (short ? t("why.text", { n: 3 }) : null)}
          onClick={() =>
            void run(async () => {
              await onDone(
                await api<Outage>("/api/downtime/outages", {
                  method: "POST",
                  body: { ...times.body, ...(note.trim() ? { note: note.trim() } : {}) },
                }),
              );
            })
          }
        >
          {t("down.declare.send")}
        </Btn>
        <button className="ghost" onClick={onClose}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}

function OutageCard({ id, onChanged }: { id: string; onChanged: () => Promise<void> }): ReactNode {
  const live = useLiveFor(
    useCallback(() => api<OutageDetail>(`/api/downtime/outages/${id}`), [id]),
    15_000,
  );
  const { error, notice, run } = useRun(async () => {
    await Promise.all([live.reload(), onChanged()]);
  });
  const [editing, setEditing] = useState(false);
  const d = live.data;
  if (!d) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={4} />;
  const started = d.entries.filter((e) => e.status === "started");
  const shown = d.entries.filter((e) => e.status !== "abandoned");
  const post = (path: string, body: object, message: string): Promise<boolean> =>
    run(async () => {
      await api(`/api/downtime/outages/${id}/${path}`, { method: "POST", body });
      return message;
    });
  return (
    <div className="block form" data-outage={d.closedAt ? "closed" : "open"}>
      <p className="row-top">
        <strong>{outageName(d)}</strong>
        <span className="badge">{t(d.closedAt ? "down.outage.closed" : "down.outage.open")}</span>
      </p>
      <p className="muted" dir="auto">
        {t("down.outage.by", { name: d.declaredBy ?? "—" })}
        {d.note && ` · ${d.note}`}
      </p>
      {d.closedAt && (
        <p className="muted" dir="auto">
          {t("down.outage.closedBy", { name: d.closedBy ?? "—", at: localStamp(d.closedAt) })}
          {d.closingNote && ` · ${d.closingNote}`}
        </p>
      )}
      {d.missingReceipts.length > 0 && (
        <Callout tone="warn">
          <p data-missing-receipts>{t("down.missing", { list: d.missingReceipts.join(", ") })}</p>
        </Callout>
      )}
      <Pending entries={started} onDone={live.reload} />
      <h3>{t("down.entries")}</h3>
      {shown.length === 0 && <Empty icon="downtime">{t("down.entries.none")}</Empty>}
      {shown.length > 0 && (
        <ScrollTable name={t("down.entries")}>
          <table className="table" data-entries>
            <thead>
              <tr>
                <th>{t("down.sheet")}</th>
                <th>{t("down.line")}</th>
                <th>{t("down.what")}</th>
                <th>{t("down.real")}</th>
                <th>{t("down.enteredAt")}</th>
                <th>{t("down.enteredBy")}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((e) => (
                <tr key={e.id} data-entry={e.status}>
                  <td className="nowrap">
                    <bdi dir="ltr">{e.sheet}</bdi>
                  </td>
                  <td>{e.kind === "void" ? "—" : e.line}</td>
                  <td>
                    {t(`down.kind.${e.kind}`)}
                    {e.patient && (
                      <>
                        <br />
                        <small className="muted" dir="auto">
                          {e.patient.name} · {e.patient.identifier}
                        </small>
                      </>
                    )}
                    {(e.reference || e.note) && (
                      <>
                        <br />
                        <small dir="auto">
                          {[e.reference, e.note].filter(Boolean).join(" · ")}
                        </small>
                      </>
                    )}
                    {e.status === "started" && (
                      <>
                        <br />
                        <span className="flag abnormal">{t("down.started")}</span>
                      </>
                    )}
                  </td>
                  <td className="nowrap">{e.kind === "void" ? "—" : localStamp(e.occurredAt)}</td>
                  <td className="nowrap">{localStamp(e.recordedAt)}</td>
                  <td>{e.recordedBy.name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      )}
      <ErrorBox error={error ?? live.error} />
      <Notice>{notice}</Notice>
      {can("downtime:manage") &&
        (d.closedAt ? (
          <WithReason
            action={t("down.reopen")}
            onConfirm={(reason) => post("reopen", { reason }, t("down.reopen.done"))}
          />
        ) : (
          <>
            {editing && (
              <EditTimes
                outage={d}
                onCancel={() => setEditing(false)}
                onSave={async (body) => {
                  const ok = await post("times", body, t("down.times.done"));
                  if (ok) setEditing(false);
                }}
              />
            )}
            <div className="actions">
              {!editing && (
                <button data-edit-times onClick={() => setEditing(true)}>
                  {t("down.times")}
                </button>
              )}
              {d.missingReceipts.length > 0 && started.length === 0 ? (
                <WithReason
                  primary
                  action={t("down.close")}
                  label={t("down.close.why")}
                  onConfirm={(note) => post("close", { note }, t("down.close.done"))}
                />
              ) : (
                <Btn
                  className="primary"
                  data-close-outage
                  why={started.length > 0 ? t("down.close.pending", { n: started.length }) : null}
                  onClick={() => void post("close", {}, t("down.close.done"))}
                >
                  {t("down.close")}
                </Btn>
              )}
            </div>
          </>
        ))}
    </div>
  );
}

function EditTimes({
  outage,
  onSave,
  onCancel,
}: {
  outage: Outage;
  onSave: (body: object) => Promise<void>;
  onCancel: () => void;
}): ReactNode {
  const times = useTimes(momentOf(outage.startedAt), momentOf(outage.endedAt));
  return (
    <div className="form" data-times-form>
      {times.fields}
      <div className="actions">
        <Btn className="primary" why={times.why} onClick={() => void onSave(times.body)}>
          {t("common.save")}
        </Btn>
        <button className="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}
