import { useCallback, useState, type ReactNode } from "react";
import { api, can, invalidFields } from "../api.ts";
import {
  BloodError,
  CrossmatchLine,
  Events,
  GroupTag,
  TransfusionLine,
  expiryText,
  groupField,
  productName,
  useAsk,
  whyText,
  type BloodSettings,
  type Crossmatch,
  type EventRow,
  type Transfusion,
  type Unit,
  type Who,
  type Why,
} from "../blood.tsx";
import { Fields, sendValues, showTime, type FieldSpec, type Values } from "../care.tsx";
import { label, t } from "../i18n.ts";
import { useRun } from "../inpatient.tsx";
import {
  Capped,
  Btn,
  Empty,
  ErrorBox,
  Notice,
  Skeleton,
  Tabs,
  useLive,
  useLiveFor,
} from "../ui.tsx";

/** Poches de la banque du sang : réception, examens, stock ; traçabilité et rappel d'un don. */

const STATES = ["quarantine", "stock", "out", "closed"] as const;
type State = (typeof STATES)[number];
interface TestRow {
  id: string;
  testCode: string;
  result: "compliant" | "non_compliant";
  by: string | null;
}
type ListedUnit = Unit & {
  expired: boolean;
  recalled: boolean;
  why: Why | null;
  tests: TestRow[];
  requestNumber: string | null;
};
const testName = (s: BloodSettings, code: string): string => {
  const x = s.screening.find((y) => y.code === code);
  return x ? label(x.labelFr, x.labelAr) : code;
};
const unitFields = (s: BloodSettings): FieldSpec[] => [
  { key: "number", label: "blood.unit.number", type: "line", required: true },
  { key: "donationNumber", label: "blood.unit.donation", type: "line", required: true },
  {
    key: "productCode",
    label: "blood.product",
    type: "choice",
    options: s.products.filter((p) => p.active).map((p) => p.code),
    optionLabel: (c) => productName(s, c),
    required: true,
  },
  groupField(),
  { key: "collectedOn", label: "blood.unit.collected", type: "date", required: true },
  { key: "expiresOn", label: "blood.unit.expires", type: "date", required: true },
  { key: "source", label: "blood.unit.source", type: "line", required: true },
  { key: "volumeMl", label: "blood.unit.volume", type: "number", unit: "mL" },
];

export function BloodUnits({ settings }: { settings: BloodSettings }): ReactNode {
  const [state, setState] = useState<State>("quarantine");
  const live = useLiveFor(
    useCallback(
      async () => (await api<{ units: ListedUnit[] }>(`/api/blood/units?state=${state}`)).units,
      [state],
    ),
    15_000,
  );
  const { box, ask } = useAsk(live.reload);
  return (
    <div className="stack">
      <div className="card">
        <details data-receive>
          <summary>{t("blood.receive")}</summary>
          <p className="muted">{t("blood.receive.help")}</p>
          <UnitForm
            settings={settings}
            onDone={async () => {
              setState("quarantine");
              await live.reload();
            }}
          />
        </details>
      </div>
      <div className="card">
        <Tabs
          name={t("blood.tab.units")}
          tabs={STATES}
          current={state}
          onPick={setState}
          label={(x) => t(`blood.state.${x}`)}
        />
        <ErrorBox error={live.error} />
        <Capped list="bloodUnits" count={live.data?.length} />
        {!live.data && !live.error && <Skeleton />}
        {live.data?.length === 0 && <Empty icon="blood">{t("blood.units.empty")}</Empty>}
        <ul className="plain">
          {live.data?.map((u) => (
            <li key={u.id} className="block" data-unit={u.number}>
              <UnitRow u={u} settings={settings} onDone={live.reload} ask={ask} />
            </li>
          ))}
        </ul>
      </div>
      {box}
    </div>
  );
}

function UnitForm({
  settings,
  unit,
  onDone,
}: {
  settings: BloodSettings;
  unit?: Unit;
  onDone: () => Promise<void>;
}): ReactNode {
  const fields = unitFields(settings);
  const start = (): Values =>
    unit
      ? Object.fromEntries(
          fields.map((f) => {
            const v = (unit as unknown as Values)[f.key];
            return [f.key, typeof v === "number" ? String(v) : (v ?? undefined)];
          }),
        )
      : {};
  const [values, setValues] = useState<Values>(start);
  const { error, notice, run } = useRun(onDone);
  const body = sendValues(fields, values);
  const missing = fields.some((f) => f.required && body[f.key] === undefined);
  return (
    <div className="form" data-unit-form>
      <Fields fields={fields} values={values} onChange={setValues} wrong={invalidFields(error)} />
      <BloodError error={error} />
      <Notice>{notice}</Notice>
      <div className="actions">
        <Btn
          className="primary"
          why={settings.enabled ? (missing ? t("why.fields") : null) : t("blood.off.why")}
          onClick={() =>
            void run(async () => {
              const u = await api<Unit>(`/api/blood/units${unit ? `/${unit.id}` : ""}`, {
                method: unit ? "PUT" : "POST",
                body,
              });
              // Plusieurs poches d'une même livraison : seules les lignes propres à chaque poche se vident.
              if (!unit) setValues({ ...values, number: "", donationNumber: "", bloodGroup: "" });
              return t("blood.receive.done", { number: u.number });
            })
          }
        >
          {t(unit ? "blood.unit.correct" : "blood.receive.save")}
        </Btn>
      </div>
    </div>
  );
}

function UnitRow({
  u,
  settings,
  onDone,
  ask,
}: {
  u: ListedUnit;
  settings: BloodSettings;
  onDone: () => Promise<void>;
  ask: (path: string, key: string) => void;
}): ReactNode {
  const { error, notice, run } = useRun(onDone);
  const off = settings.enabled ? null : t("blood.off.why");
  const todo = settings.screening.filter(
    (s) => s.active && !u.tests.some((x) => x.testCode === s.code),
  );
  const record = (testCode: string, result: string): Promise<boolean> =>
    run(async () => {
      await api("/api/blood/donation-tests", {
        method: "POST",
        body: { donationNumber: u.donationNumber, testCode, result },
      });
      return t("blood.saved");
    });
  return (
    <>
      <div className="row-top">
        <strong>
          <span className="code">{u.number}</span> · {productName(settings, u.productCode)}{" "}
          <GroupTag group={u.bloodGroup} />
        </strong>
        <span className="row-flags">
          {u.recalled && <span className="badge unpaid">{t("blood.recalled")}</span>}
          {u.expired && <span className="badge unpaid">{t("blood.expired")}</span>}
          <span className="badge" data-unit-status={u.status}>
            {t(`blood.unit.${u.status}`)}
          </span>
        </span>
      </div>
      <p className="muted">
        {[
          t("blood.donation", { number: u.donationNumber }),
          expiryText(u.expiresOn),
          u.source,
          u.requestNumber && t("blood.unit.for", { number: u.requestNumber }),
          u.issuedAt && t("blood.issuedTo", { to: u.issuedTo ?? "—", at: showTime(u.issuedAt) }),
          u.discardReason && t("blood.unit.why", { why: u.discardReason }),
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {u.tests.length > 0 && (
        <ul className="plain">
          {u.tests.map((x) => (
            <li key={x.id} className="item" data-test={x.testCode} data-result={x.result}>
              <span className="grow">
                {testName(settings, x.testCode)} :{" "}
                <span className={x.result === "compliant" ? "badge" : "badge unpaid"}>
                  {t(`blood.test.${x.result}`)}
                </span>{" "}
                <span className="muted">{x.by}</span>
              </span>
              {can("blood:release") && u.status !== "transfused" && (
                <button
                  className="ghost"
                  onClick={() => ask(`/donation-tests/${x.id}/void`, "voidTest")}
                >
                  {t("care.void")}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {u.status === "quarantine" &&
        todo.map((s) => (
          <div key={s.code} className="actions" data-todo={s.code}>
            <span>{label(s.labelFr, s.labelAr)}</span>
            {(["compliant", "non_compliant"] as const).map((r) => (
              <button
                key={r}
                disabled={Boolean(off)}
                title={off ?? undefined}
                onClick={() => void record(s.code, r)}
              >
                {t(`blood.test.${r}`)}
              </button>
            ))}
          </div>
        ))}
      {u.status === "quarantine" && off && <p className="why">{off}</p>}
      <BloodError error={error} />
      <Notice>{notice}</Notice>
      <div className="actions">
        {u.status === "quarantine" && can("blood:release") && (
          <Btn
            className="primary"
            why={off ?? whyText(u.why)}
            onClick={() =>
              void run(async () => {
                await api(`/api/blood/units/${u.id}/qualify`, { method: "POST" });
                return t("blood.qualified", { number: u.number });
              })
            }
            data-qualify
          >
            {t("blood.qualify")}
          </Btn>
        )}
        {u.status === "issued" && (
          <button onClick={() => ask(`/units/${u.id}/return`, "returnUnit")}>
            {t("blood.ask.returnUnit")}
          </button>
        )}
        {u.status !== "transfused" && u.status !== "discarded" && (
          <button
            className="ghost quiet-danger"
            onClick={() => ask(`/units/${u.id}/discard`, "discard")}
          >
            {t("blood.ask.discard")}
          </button>
        )}
      </div>
      {u.status === "quarantine" && !u.labelLocked && (
        <details>
          <summary>{t("blood.unit.correct")}</summary>
          <UnitForm settings={settings} unit={u} onDone={onDone} />
        </details>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ traçabilité */

interface Traced extends Unit {
  requestNumber: string | null;
  patient: Who | null;
  tests: (TestRow & { at: string; voidReason: string | null })[];
  crossmatches: Crossmatch[];
  transfusions: Transfusion[];
  events: EventRow[];
}

export function BloodTrace({ settings }: { settings: BloodSettings }): ReactNode {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Traced[] | null>(null);
  const { error, run } = useRun();
  return (
    <div className="card" data-trace>
      <h2>{t("blood.trace")}</h2>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim().length < 3) return;
          setFound(null);
          void run(async () => {
            const r = await api<{ units: Traced[] }>(
              `/api/blood/trace?q=${encodeURIComponent(q.trim())}`,
            );
            setFound(r.units);
          });
        }}
      >
        <label>
          {t("blood.trace.number")}
          <input value={q} onChange={(e) => setQ(e.target.value)} data-trace-input />
        </label>
        <div className="actions">
          <Btn
            className="primary"
            type="submit"
            why={q.trim().length < 3 ? t("blood.trace.why") : null}
          >
            {t("common.search")}
          </Btn>
        </div>
      </form>
      <BloodError error={error} />
      <ul className="plain">
        {found?.map((u) => (
          <li key={u.id} className="block" data-traced={u.number}>
            <div className="row-top">
              <strong>
                <span className="code">{u.number}</span> · {productName(settings, u.productCode)}{" "}
                <GroupTag group={u.bloodGroup} />
              </strong>
              <span className="badge">{t(`blood.unit.${u.status}`)}</span>
            </div>
            <p className="muted">
              {t("blood.donation", { number: u.donationNumber })} · {expiryText(u.expiresOn)} ·{" "}
              {u.source}
            </p>
            <p data-trace-patient>
              {u.patient ? (
                <>
                  {t("blood.trace.patient")} <strong>{u.patient.name}</strong>{" "}
                  <span className="code">{u.patient.identifier}</span> · {u.requestNumber}
                </>
              ) : (
                t("blood.trace.nobody")
              )}
            </p>
            {u.tests.map((x) => (
              <p key={x.id} className={x.voidReason ? "voided" : undefined}>
                {testName(settings, x.testCode)} : {t(`blood.test.${x.result}`)}{" "}
                <span className="muted">
                  {showTime(x.at)} · {x.by}
                </span>
                {x.voidReason && (
                  <span className="void-reason">{t("care.voided", { why: x.voidReason })}</span>
                )}
              </p>
            ))}
            {u.crossmatches.map((x) => (
              <p key={x.id} className={x.voidReason ? "voided" : undefined}>
                <CrossmatchLine x={x} /> <span className="code">{x.requestNumber}</span>
              </p>
            ))}
            {u.transfusions.map((x) => (
              <TransfusionLine key={x.id} x={x} settings={settings} />
            ))}
            <h3>{t("blood.history")}</h3>
            <Events rows={u.events} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------ rappels */

interface Recall {
  id: string;
  donationNumber: string;
  reason: string;
  openedBy: string | null;
  openedAt: string;
  outcome: "cleared" | "destroyed" | null;
  closeNote: string | null;
  closedBy: string | null;
  closedAt: string | null;
  units: (Unit & { patient: Who | null })[];
}
const RECALL_FIELDS: FieldSpec[] = [
  { key: "donationNumber", label: "blood.unit.donation", type: "line", required: true },
  { key: "reason", label: "common.reason", type: "text", required: true },
];
const CLOSE_FIELDS: FieldSpec[] = [
  {
    key: "outcome",
    label: "blood.recall.outcome",
    type: "choice",
    options: ["cleared", "destroyed"],
    optionPrefix: "blood.recall.",
    required: true,
  },
  { key: "note", label: "blood.recall.note", type: "text", required: true },
];
const recallWhy = (body: Values, key: string): string | null =>
  Object.keys(body).length < 2
    ? t("why.fields")
    : String(body[key]).length < 5
      ? t("why.reason", { n: 5 })
      : null;

export function BloodRecalls({ settings }: { settings: BloodSettings }): ReactNode {
  const live = useLive(
    useCallback(async () => (await api<{ recalls: Recall[] }>("/api/blood/recalls")).recalls, []),
    30_000,
  );
  const { error, notice, run } = useRun(live.reload);
  const [values, setValues] = useState<Values>({});
  const body = sendValues(RECALL_FIELDS, values);
  return (
    <div className="stack">
      <div className="card form" data-new-recall>
        <h2>{t("blood.recall.new")}</h2>
        <p>{t("blood.recall.help")}</p>
        <Fields
          fields={RECALL_FIELDS}
          values={values}
          onChange={setValues}
          wrong={invalidFields(error)}
        />
        <BloodError error={error} />
        <Notice>{notice}</Notice>
        <div className="actions">
          <Btn
            className="primary danger"
            why={recallWhy(body, "reason")}
            onClick={() =>
              void run(async () => {
                await api("/api/blood/recalls", { method: "POST", body });
                setValues({});
                return t("blood.recall.opened");
              })
            }
          >
            {t("blood.recall.open")}
          </Btn>
        </div>
      </div>
      <div className="card">
        <h2>{t("blood.tab.recalls")}</h2>
        <ErrorBox error={live.error} />
        {!live.data && !live.error && <Skeleton />}
        {live.data?.length === 0 && <Empty icon="blood">{t("blood.recall.none")}</Empty>}
        <ul className="plain">
          {live.data?.map((r) => (
            <li key={r.id} className="block" data-recall={r.donationNumber}>
              <div className="row-top">
                <strong>{t("blood.donation", { number: r.donationNumber })}</strong>
                <span className={r.outcome ? "badge" : "badge unpaid"}>
                  {t(r.outcome ? `blood.recall.${r.outcome}` : "blood.recall.running")}
                </span>
              </div>
              <p>
                {r.reason}{" "}
                <span className="muted">
                  {showTime(r.openedAt)} · {r.openedBy}
                </span>
              </p>
              {r.closeNote && (
                <p>
                  {r.closeNote}{" "}
                  <span className="muted">
                    {r.closedAt && showTime(r.closedAt)} · {r.closedBy}
                  </span>
                </p>
              )}
              <ul className="plain">
                {r.units.map((u) => (
                  <li key={u.id} data-recalled-unit={u.number}>
                    <span className="code">{u.number}</span> ·{" "}
                    {productName(settings, u.productCode)} · {t(`blood.unit.${u.status}`)}
                    {u.patient && (
                      <>
                        {" · "}
                        <strong>{u.patient.name}</strong>{" "}
                        <span className="code">{u.patient.identifier}</span>
                      </>
                    )}
                  </li>
                ))}
              </ul>
              {!r.outcome && can("blood:release") && <CloseRecall id={r.id} onDone={live.reload} />}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function CloseRecall({ id, onDone }: { id: string; onDone: () => Promise<void> }): ReactNode {
  const { error, notice, run } = useRun(onDone);
  const [values, setValues] = useState<Values>({});
  const body = sendValues(CLOSE_FIELDS, values);
  return (
    <details data-close-recall>
      <summary>{t("blood.recall.close")}</summary>
      <div className="form">
        <Fields
          fields={CLOSE_FIELDS}
          values={values}
          onChange={setValues}
          wrong={invalidFields(error)}
        />
        <BloodError error={error} />
        <Notice>{notice}</Notice>
        <div className="actions">
          <Btn
            className="primary"
            why={recallWhy(body, "note")}
            onClick={() =>
              void run(async () => {
                await api(`/api/blood/recalls/${id}/close`, { method: "POST", body });
              })
            }
          >
            {t("blood.recall.close")}
          </Btn>
        </div>
      </div>
    </details>
  );
}
