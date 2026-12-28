import { useCallback, useState, type ReactNode } from "react";
import { api, invalidFields, isMe } from "../api.ts";
import {
  BloodError,
  CrossmatchLine,
  GroupTag,
  ScanForm,
  TransfusionLine,
  expiryText,
  productName,
  useAsk,
  whyText,
  type BloodSettings,
  type Transfusion,
  type Who,
  type Why,
} from "../blood.tsx";
import { Fields, nowLocal, sendValues, showTime, type FieldSpec, type Values } from "../care.tsx";
import { t } from "../i18n.ts";
import { useRun } from "../inpatient.tsx";
import { Btn, Callout, Empty, ErrorBox, Notice, Skeleton, useLive } from "../ui.tsx";

/** Au lit du patient : deux personnes, chacune avec son compte, lisent la carte puis la poche. */

type Cross = { result: string; performedAt: string; by: string | null } | null;
interface Waiting {
  id: string;
  number: string;
  productCode: string;
  bloodGroup: string;
  expiresOn: string;
  requestNumber: string;
  issuedAt: string | null;
  issuedTo: string | null;
  withoutCrossmatch: boolean;
  crossmatch: Cross;
  patient: Who | null;
  why: Why | null;
}
type Live = Transfusion & { patient: Who | null; crossmatch: Cross; recalled: boolean };
type Ask = (path: string, key: string) => void;

export function BloodBedside({ settings }: { settings: BloodSettings }): ReactNode {
  const live = useLive(
    useCallback(() => api<{ waiting: Waiting[]; transfusions: Live[] }>("/api/blood/bedside"), []),
    10_000,
  );
  const { error, notice, run } = useRun(live.reload);
  const { box, ask } = useAsk(live.reload);
  const d = live.data;
  const pending = d?.transfusions.filter((x) => !x.startedAt) ?? [];
  const started = d?.transfusions.filter((x) => x.startedAt) ?? [];
  return (
    <div className="stack" data-bedside>
      <div className="card">
        <h2>{t("blood.bedside.first")}</h2>
        <p>{t("blood.bedside.help")}</p>
        <BloodError error={error} />
        <Notice keep>{notice}</Notice>
        <ScanForm
          submit={t("blood.bedside.check")}
          why={settings.enabled ? null : t("blood.off.why")}
          onScan={(body) =>
            run(async () => {
              await api("/api/blood/bedside/check", { method: "POST", body });
              return t("blood.bedside.firstDone");
            })
          }
        />
      </div>
      <ErrorBox error={live.error} />
      {!d && !live.error && <Skeleton />}
      {pending.length > 0 && (
        <div className="card">
          <h2>{t("blood.bedside.second")}</h2>
          <ul className="plain">
            {pending.map((x) => (
              <li key={x.id} className="block" data-pending={x.unitNumber}>
                <Pending x={x} settings={settings} onDone={live.reload} ask={ask} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {started.length > 0 && (
        <div className="card">
          <h2>{t("blood.bedside.running")}</h2>
          <ul className="plain">
            {started.map((x) => (
              <li key={x.id} className="block" data-running={x.unitNumber}>
                <Running x={x} settings={settings} onDone={live.reload} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {d && (
        <div className="card">
          <h2>{t("blood.bedside.waiting")}</h2>
          {d.waiting.length === 0 && <Empty icon="blood">{t("blood.bedside.empty")}</Empty>}
          <ul className="plain">
            {d.waiting.map((u) => (
              <li key={u.id} className="block" data-waiting={u.number}>
                <div className="row-top">
                  <strong>
                    {u.patient?.name ?? "—"} <span className="code">{u.patient?.identifier}</span>
                  </strong>
                  <span className="code">{u.number}</span>
                </div>
                <p className="muted">
                  {productName(settings, u.productCode)} <GroupTag group={u.bloodGroup} /> ·{" "}
                  {expiryText(u.expiresOn)}
                  {u.issuedAt &&
                    ` · ${t("blood.issuedTo", { to: u.issuedTo ?? "—", at: showTime(u.issuedAt) })}`}
                </p>
                <CrossmatchLine x={u.crossmatch} />
                {u.why && <p className="error">{whyText(u.why)}</p>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {box}
    </div>
  );
}

function Head({ x }: { x: Live }): ReactNode {
  return (
    <p>
      <strong>{x.patient?.name ?? "—"}</strong>{" "}
      <span className="code">{x.patient?.identifier}</span> <CrossmatchLine x={x.crossmatch} />
    </p>
  );
}

function Pending({
  x,
  settings,
  onDone,
  ask,
}: {
  x: Live;
  settings: BloodSettings;
  onDone: () => Promise<void>;
  ask: Ask;
}): ReactNode {
  const { error, notice, run } = useRun(onDone);
  return (
    <>
      <Head x={x} />
      <TransfusionLine x={x} settings={settings} />
      <p>{t("blood.bedside.secondHelp")}</p>
      <BloodError error={error} />
      <Notice>{notice}</Notice>
      <ScanForm
        submit={t("blood.bedside.confirm")}
        why={
          !settings.enabled
            ? t("blood.off.why")
            : isMe(x.verifiedById)
              ? t("blood.why.same_person")
              : null
        }
        onScan={(body) =>
          run(async () => {
            await api(`/api/blood/transfusions/${x.id}/confirm`, { method: "POST", body });
            return t("blood.bedside.started");
          })
        }
      />
      <div className="actions">
        <button
          className="ghost"
          onClick={() => ask(`/transfusions/${x.id}/cancel`, "cancelCheck")}
        >
          {t("blood.ask.cancelCheck")}
        </button>
      </div>
    </>
  );
}

const SIGNS = [
  "fever",
  "chills",
  "rash",
  "breathing",
  "pressure",
  "pain",
  "vomiting",
  "dark_urine",
  "bleeding",
  "other",
] as const;

function Running({
  x,
  settings,
  onDone,
}: {
  x: Live;
  settings: BloodSettings;
  onDone: () => Promise<void>;
}): ReactNode {
  const { error, notice, run } = useRun(onDone);
  const [open, setOpen] = useState<"note" | "end" | "reaction" | null>(null);
  const [values, setValues] = useState<Values>({});
  const show = (what: "note" | "end" | "reaction"): void => {
    setValues(what === "reaction" ? { noticedAt: nowLocal(), signs: [] } : {});
    setOpen(what);
  };
  const live = !x.endedAt;
  const other = ((values["signs"] as string[] | undefined) ?? []).includes("other");
  const fields: FieldSpec[] =
    open === "note"
      ? [{ key: "note", label: "blood.note", type: "text", required: true }]
      : open === "end"
        ? [
            {
              key: "outcome",
              label: "blood.end.outcome",
              type: "choice",
              options: ["complete", "stopped"],
              optionPrefix: "blood.tx.",
              required: true,
            },
            { key: "observations", label: "blood.observations", type: "text" },
          ]
        : [
            {
              key: "signs",
              label: "blood.reaction.signs",
              type: "multi",
              options: SIGNS,
              optionPrefix: "blood.sign.",
              required: true,
            },
            {
              key: "severity",
              label: "qual.severity",
              type: "choice",
              options: ["minor", "serious", "critical"],
              optionPrefix: "qual.severity.",
              required: true,
            },
            {
              key: "noticedAt",
              label: "blood.reaction.at",
              type: "datetime",
              required: true,
            },
            {
              key: "description",
              label: "blood.reaction.what",
              type: "text",
              required: other,
            },
            { key: "immediateAction", label: "blood.reaction.done", type: "text" },
            ...(live
              ? [
                  {
                    key: "stopped",
                    label: "blood.reaction.stopped",
                    type: "bool",
                    required: true,
                  } satisfies FieldSpec,
                ]
              : []),
          ];
  const body = sendValues(fields, values);
  const missing = fields.some((f) => {
    const v = body[f.key];
    return f.required && (v === undefined || (Array.isArray(v) && v.length === 0));
  });
  const path = { note: "notes", end: "end", reaction: "reactions" };
  const send = (): Promise<boolean> =>
    run(async () => {
      if (!open) return;
      const r = await api<{ incidentNumber?: string }>(
        `/api/blood/transfusions/${x.id}/${path[open]}`,
        { method: "POST", body: open === "reaction" ? { stopped: false, ...body } : body },
      );
      setOpen(null);
      return open === "reaction"
        ? t("blood.reaction.sent", { number: r.incidentNumber ?? "" })
        : t("blood.saved");
    });
  return (
    <>
      <Head x={x} />
      {x.recalled && (
        <Callout tone="warn">
          <strong>{t("blood.recalled.running")}</strong>
        </Callout>
      )}
      <TransfusionLine x={x} settings={settings} />
      <Notice keep>{notice}</Notice>
      {open === null ? (
        <div className="actions">
          <button className="danger" onClick={() => show("reaction")} data-open-reaction>
            {t("blood.reaction.report")}
          </button>
          <button onClick={() => show("note")} data-open-note>
            {t("blood.note.add")}
          </button>
          {live && (
            <button onClick={() => show("end")} data-open-end>
              {t("blood.end")}
            </button>
          )}
        </div>
      ) : (
        <div className="reason-box" data-blood-form={open}>
          {open === "reaction" && <Callout tone="warn">{t("blood.reaction.help")}</Callout>}
          <Fields
            fields={fields}
            values={values}
            onChange={setValues}
            wrong={invalidFields(error)}
          />
          <BloodError error={error} />
          <div className="actions">
            <Btn
              className={open === "reaction" ? "primary danger" : "primary"}
              why={missing ? t("why.fields") : null}
              onClick={() => void send()}
            >
              {t(open === "reaction" ? "blood.reaction.send" : "common.save")}
            </Btn>
            <button className="ghost" onClick={() => setOpen(null)}>
              {t("common.cancel")}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
