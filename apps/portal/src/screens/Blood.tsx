import { useCallback, useState, type ReactNode } from "react";
import { api, can, invalidFields } from "../api.ts";
import {
  BloodError,
  CrossmatchLine,
  Events,
  GroupState,
  GroupTag,
  OffNotice,
  TransfusionLine,
  expiryText,
  productName,
  useAsk,
  useBloodSettings,
  whyText,
  type BloodRequest,
  type BloodSettings,
  type Crossmatch,
  type EventRow,
  type PatientGroup,
  type Transfusion,
  type Unit,
  type Why,
} from "../blood.tsx";
import {
  Fields,
  PatientSearch,
  nowLocal,
  sendValues,
  showTime,
  type FieldSpec,
  type Values,
} from "../care.tsx";
import { t } from "../i18n.ts";
import { useRun } from "../inpatient.tsx";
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
  confirmAction,
  useLive,
  useLiveFor,
} from "../ui.tsx";
import { BloodBedside } from "./BloodBedside.tsx";
import { BloodRecalls, BloodTrace, BloodUnits } from "./BloodUnits.tsx";
import { PatientBlood, RequestLine, UrgencyFlag } from "./PatientBlood.tsx";

type Tab = "bedside" | "requests" | "units" | "patient" | "trace" | "recalls";

/** Banque du sang : demandes, poches, vérification au lit, patients et traçabilité (P4-05). */
export function Blood(): ReactNode {
  const settings = useBloodSettings();
  const tabs: Tab[] = [
    ...(can("blood:transfuse") ? (["bedside"] as Tab[]) : []),
    "requests",
    ...(can("blood:work") ? (["units"] as Tab[]) : []),
    "patient",
    "trace",
    ...(can("blood:work") ? (["recalls"] as Tab[]) : []),
  ];
  const [tab, setTab] = useState<Tab>(tabs[0] ?? "requests");
  const [patient, setPatient] = useState<{ id: string; name: string } | null>(null);
  const s = settings.data;
  return (
    <section>
      <PageHead title={t("blood.title")} sub={t("blood.intro")} />
      <ErrorBox error={settings.error} />
      {s && !s.enabled && tab !== "patient" && <OffNotice settings={s} />}
      <Tabs
        name={t("blood.title")}
        tabs={tabs}
        current={tab}
        onPick={setTab}
        label={(x) => t(`blood.tab.${x}`)}
      />
      {!s && !settings.error && <Skeleton />}
      {s && tab === "bedside" && <BloodBedside settings={s} />}
      {s && tab === "requests" && (
        <Requests
          settings={s}
          onPatient={(p) => {
            setPatient(p);
            setTab("patient");
          }}
        />
      )}
      {s && tab === "units" && <BloodUnits settings={s} />}
      {tab === "patient" && (
        <div className="card">
          <PatientSearch
            label={t("blood.patient.search")}
            onPick={(id, name) => setPatient({ id, name })}
          />
          {patient ? (
            <>
              <h2 data-blood-patient>{patient.name}</h2>
              <PatientBlood key={patient.id} patientId={patient.id} />
            </>
          ) : (
            <Empty icon="blood">{t("blood.patient.pick")}</Empty>
          )}
        </div>
      )}
      {s && tab === "trace" && <BloodTrace settings={s} />}
      {s && tab === "recalls" && <BloodRecalls settings={s} />}
    </section>
  );
}

function Requests({
  settings,
  onPatient,
}: {
  settings: BloodSettings;
  onPatient: (p: { id: string; name: string }) => void;
}): ReactNode {
  const [all, setAll] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const live = useLiveFor(
    useCallback(
      async () =>
        (
          await api<{ requests: BloodRequest[] }>(
            `/api/blood/requests?state=${all ? "all" : "open"}`,
          )
        ).requests,
      [all],
    ),
    10_000,
  );
  return (
    <Split
      picked={picked}
      list={
        <>
          <label className="checks">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
            {t("blood.requests.all")}
          </label>
          <ErrorBox error={live.error} />
          <Capped list="bloodRequests" count={live.data?.length} />
          {!live.data && !live.error && <Skeleton />}
          {live.data?.length === 0 && <Empty icon="blood">{t("blood.requests.empty")}</Empty>}
          <ul className="list">
            {live.data?.map((r) => (
              <li key={r.id}>
                <button
                  className={picked === r.id ? "row active" : "row"}
                  onClick={() => setPicked(r.id)}
                  data-request={r.number}
                >
                  <span className="row-top">
                    <strong>{r.patient?.name ?? "—"}</strong>
                    <UrgencyFlag r={r} />
                  </span>
                  <span className="muted">
                    {[
                      `${r.quantity} × ${productName(settings, r.productCode)}`,
                      r.place ?? r.departmentCode,
                      showTime(r.requestedAt),
                    ].join(" · ")}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      }
    >
      {picked ? (
        <RequestCard key={picked} id={picked} settings={settings} onPatient={onPatient} />
      ) : (
        <Empty icon="blood">{t("blood.requests.pick")}</Empty>
      )}
    </Split>
  );
}

interface Detail extends BloodRequest {
  group: PatientGroup;
  units: (Unit & { why: Why | null })[];
  crossmatches: Crossmatch[];
  transfusions: Transfusion[];
  events: EventRow[];
}

function RequestCard({
  id,
  settings,
  onPatient,
}: {
  id: string;
  settings: BloodSettings;
  onPatient: (p: { id: string; name: string }) => void;
}): ReactNode {
  const live = useLive(
    useCallback(() => api<Detail>(`/api/blood/requests/${id}`), [id]),
    10_000,
  );
  const [version, setVersion] = useState(0);
  const reload = useCallback(async () => {
    setVersion((v) => v + 1);
    await live.reload();
  }, [live.reload]);
  const { box, ask } = useAsk(reload);
  const d = live.data;
  if (!d) return <div>{live.error ? <ErrorBox error={live.error} /> : <Skeleton />}</div>;
  const served = d.reserved + d.issued + d.transfused;
  return (
    <div className="stack" data-request-card={d.number} data-status={d.status}>
      <ErrorBox error={live.error} />
      <h2>{d.patient?.name ?? "—"}</h2>
      <p className="muted">
        <span className="code">{d.patient?.identifier}</span>
        {d.place && ` · ${d.place}`}
      </p>
      <GroupState group={d.group} />
      {d.patient && (
        <div className="actions">
          <button
            className="ghost"
            onClick={() => d.patient && onPatient({ id: d.patient.id, name: d.patient.name })}
          >
            {t("blood.patient.open")}
          </button>
        </div>
      )}
      <RequestLine r={d} settings={settings} />
      {d.status === "blocked" && can("blood:release") && (
        <div className="actions">
          <button onClick={() => ask(`/requests/${d.id}/unblock`, "unblock")} data-unblock>
            {t("blood.ask.unblock")}
          </button>
        </div>
      )}

      <h3>{t("blood.request.units")}</h3>
      {d.units.length === 0 && <p className="muted">{t("blood.request.noUnit")}</p>}
      <ul className="plain">
        {d.units.map((u) => (
          <li key={u.id} className="block" data-unit={u.number}>
            <RequestUnit d={d} u={u} settings={settings} onDone={reload} ask={ask} />
          </li>
        ))}
      </ul>
      {can("blood:work") && d.status === "open" && served < d.quantity && (
        <Candidates key={version} d={d} settings={settings} onDone={reload} />
      )}
      {d.transfusions.length > 0 && (
        <>
          <h3>{t("blood.transfusions")}</h3>
          <ul className="plain">
            {d.transfusions.map((x) => (
              <li key={x.id}>
                <TransfusionLine x={x} settings={settings} />
              </li>
            ))}
          </ul>
        </>
      )}
      <details>
        <summary>{t("blood.history")}</summary>
        <Events rows={d.events} />
      </details>
      {box}
    </div>
  );
}

const CROSS_FIELDS: FieldSpec[] = [
  {
    key: "result",
    label: "blood.cross.result",
    type: "choice",
    options: ["compatible", "incompatible"],
    optionPrefix: "blood.cross.",
    required: true,
  },
  { key: "sampleRef", label: "blood.sampleRef", type: "line", required: true },
  { key: "performedAt", label: "blood.cross.at", type: "datetime", required: true },
];

function RequestUnit({
  d,
  u,
  settings,
  onDone,
  ask,
}: {
  d: Detail;
  u: Detail["units"][number];
  settings: BloodSettings;
  onDone: () => Promise<void>;
  ask: (path: string, key: string) => void;
}): ReactNode {
  const { error, notice, run } = useRun(onDone);
  const [open, setOpen] = useState<"cross" | "issue" | null>(null);
  const [values, setValues] = useState<Values>({});
  const [to, setTo] = useState("");
  const work = can("blood:work");
  const off = settings.enabled ? null : t("blood.off.why");
  const tests = d.crossmatches.filter((x) => x.unitId === u.id);
  const last = tests.find((x) => !x.voidReason);
  const bare = d.urgency === "vital" && !last;
  const body = sendValues(CROSS_FIELDS, values);
  return (
    <>
      <div className="row-top">
        <strong>
          <span className="code">{u.number}</span> · {productName(settings, u.productCode)}{" "}
          <GroupTag group={u.bloodGroup} />
        </strong>
        <span className="badge" data-unit-status={u.status}>
          {t(`blood.unit.${u.status}`)}
        </span>
      </div>
      <p className="muted">
        {expiryText(u.expiresOn)}
        {u.issuedAt &&
          ` · ${t("blood.issuedTo", { to: u.issuedTo ?? "—", at: showTime(u.issuedAt) })}`}
      </p>
      <p>
        <CrossmatchLine x={last} />
        {last && can("blood:release") && (
          <button
            className="ghost"
            onClick={() => ask(`/crossmatches/${last.id}/void`, "voidCross")}
          >
            {t("blood.ask.voidCross")}
          </button>
        )}
      </p>
      {u.issuedWithoutCrossmatch && <p className="error">{t("blood.issued.bare")}</p>}
      <BloodError error={error} />
      <Notice>{notice}</Notice>
      {work && open === null && (
        <div className="actions">
          {(u.status === "reserved" || u.status === "issued") && (
            <Btn
              why={off}
              onClick={() => {
                setValues({ performedAt: nowLocal() });
                setOpen("cross");
              }}
              data-open-cross
            >
              {t("blood.cross.add")}
            </Btn>
          )}
          {u.status === "reserved" && (
            <>
              <Btn
                className="primary"
                why={off ?? whyText(u.why)}
                onClick={() => setOpen("issue")}
                data-open-issue
              >
                {t("blood.issue")}
              </Btn>
              <button
                className="ghost"
                onClick={() => ask(`/requests/${d.id}/units/${u.id}/release`, "releaseUnit")}
              >
                {t("blood.ask.releaseUnit")}
              </button>
            </>
          )}
          {u.status === "issued" && (
            <button onClick={() => ask(`/units/${u.id}/return`, "returnUnit")}>
              {t("blood.ask.returnUnit")}
            </button>
          )}
        </div>
      )}
      {open === "cross" && (
        <div className="reason-box" data-cross-form>
          <p>{t("blood.cross.help")}</p>
          <Fields
            fields={CROSS_FIELDS}
            values={values}
            onChange={setValues}
            wrong={invalidFields(error)}
          />
          <div className="actions">
            <Btn
              className="primary"
              why={CROSS_FIELDS.some((f) => body[f.key] === undefined) ? t("why.fields") : null}
              onClick={() =>
                void run(async () => {
                  await api(`/api/blood/requests/${d.id}/crossmatches`, {
                    method: "POST",
                    body: { ...body, unitId: u.id },
                  });
                  setOpen(null);
                  return t("blood.cross.saved");
                })
              }
            >
              {t("blood.cross.save")}
            </Btn>
            <button className="ghost" onClick={() => setOpen(null)}>
              {t("common.cancel")}
            </button>
          </div>
        </div>
      )}
      {open === "issue" && (
        <div className="reason-box" data-issue-form>
          {bare && <p className="error">{t("blood.issue.bareWarning")}</p>}
          <label>
            {t("blood.issue.to")}
            <input autoFocus value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          <div className="actions">
            <Btn
              className={bare ? "primary danger" : "primary"}
              why={to.trim() ? null : t("blood.issue.why")}
              onClick={() =>
                void (async () => {
                  if (bare && !(await confirmAction(t("blood.issue.bareConfirm")))) return;
                  await run(async () => {
                    await api(`/api/blood/requests/${d.id}/units/${u.id}/issue`, {
                      method: "POST",
                      body: { issuedTo: to.trim() },
                    });
                    setOpen(null);
                    return t("blood.issue.done", { number: u.number });
                  });
                })()
              }
            >
              {t("blood.issue.confirm")}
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

function Candidates({
  d,
  settings,
  onDone,
}: {
  d: Detail;
  settings: BloodSettings;
  onDone: () => Promise<void>;
}): ReactNode {
  const { error, notice, run } = useRun(onDone);
  const live = useLive(
    useCallback(
      () =>
        api<{ units: Unit[]; excluded: (Why & { count: number })[] }>(
          `/api/blood/requests/${d.id}/candidates`,
        ),
      [d.id],
    ),
    15_000,
  );
  const c = live.data;
  return (
    <div data-candidates>
      <h3>{t("blood.candidates")}</h3>
      <p className="muted">{t("blood.candidates.help")}</p>
      <ErrorBox error={live.error} />
      <BloodError error={error} />
      <Notice>{notice}</Notice>
      {!c && !live.error && <Skeleton rows={2} />}
      {c?.units.length === 0 && <p>{t("blood.candidates.none")}</p>}
      <ul className="plain">
        {c?.units.map((u) => (
          <li key={u.id} className="item" data-candidate={u.number}>
            <span className="grow">
              <span className="code">{u.number}</span> <GroupTag group={u.bloodGroup} />{" "}
              <span className="muted">{expiryText(u.expiresOn)}</span>
            </span>
            <Btn
              why={settings.enabled ? null : t("blood.off.why")}
              onClick={() =>
                void run(async () => {
                  await api(`/api/blood/requests/${d.id}/units`, {
                    method: "POST",
                    body: { unitId: u.id },
                  });
                  return t("blood.reserved", { number: u.number });
                })
              }
            >
              {t("blood.reserve")}
            </Btn>
          </li>
        ))}
      </ul>
      {c && c.excluded.length > 0 && (
        <>
          <p>{t("blood.candidates.excluded")}</p>
          <ul>
            {c.excluded.map((x) => (
              <li key={x.code} data-excluded={x.code}>
                {x.count} : {whyText(x)}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
