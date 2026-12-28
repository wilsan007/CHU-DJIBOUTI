import { useCallback, useState, type ReactNode } from "react";
import { api, can, invalidFields } from "../api.ts";
import { Fields, showDate, showTime, sendValues, type FieldSpec, type Values } from "../care.tsx";
import {
  BloodError,
  GroupState,
  GroupTag,
  OffNotice,
  TransfusionLine,
  groupField,
  productName,
  useAsk,
  useBloodSettings,
  type BloodRequest,
  type BloodSettings,
  type PatientGroup,
  type Transfusion,
  type Who,
} from "../blood.tsx";
import { label, t } from "../i18n.ts";
import { useRun } from "../inpatient.tsx";
import { Btn, Callout, ErrorBox, Notice, Skeleton, useLiveFor } from "../ui.tsx";

/** Du patient à ses poches : groupe, demandes et transfusions. Dans un séjour comme à la banque du sang. */

interface Determination {
  id: string;
  bloodGroup: string | null;
  sampleRef: string;
  by: string | null;
  at: string;
  voidReason: string | null;
}
interface PatientFile {
  patient: Who;
  group: PatientGroup;
  determinations: Determination[];
  requests: BloodRequest[];
  transfusions: Transfusion[];
}

export function PatientBlood({
  patientId,
  stayId,
  department,
}: {
  patientId: string;
  stayId?: string;
  department?: string;
}): ReactNode {
  const settings = useBloodSettings();
  const live = useLiveFor(
    useCallback(() => api<PatientFile>(`/api/blood/patients/${patientId}`), [patientId]),
    60_000,
  );
  const { box, ask } = useAsk(live.reload);
  const d = live.data;
  const s = settings.data;
  if (!d || !s)
    return live.error || settings.error ? (
      <ErrorBox error={live.error ?? settings.error} />
    ) : (
      <Skeleton />
    );
  const off = s.enabled ? null : t("blood.off.why");
  const reactions = d.transfusions.flatMap((x) => x.reactions);
  return (
    <div className="stack" data-patient-blood={d.patient.identifier}>
      <ErrorBox error={live.error} />
      {!s.enabled && <OffNotice settings={s} />}
      <h3>{t("blood.group")}</h3>
      <GroupState group={d.group} />
      {reactions.length > 0 && (
        <Callout tone="warn">{t("blood.patient.reactions", { n: reactions.length })}</Callout>
      )}
      <ul className="plain">
        {d.determinations.map((x) => (
          <li
            key={x.id}
            className={x.voidReason ? "item voided" : "item"}
            data-determination={x.sampleRef}
          >
            <span className="grow">
              {x.bloodGroup ? <GroupTag group={x.bloodGroup} /> : t("blood.group.hidden")}{" "}
              <span className="muted">
                {t("blood.sample", { ref: x.sampleRef })} · {showTime(x.at)} · {x.by}
              </span>
              {x.voidReason && (
                <span className="void-reason">{t("care.voided", { why: x.voidReason })}</span>
              )}
            </span>
            {!x.voidReason && can("blood:release") && (
              <button
                className="ghost"
                onClick={() => ask(`/groups/${x.id}/void`, "voidGroup")}
                data-void-group
              >
                {t("care.void")}
              </button>
            )}
          </li>
        ))}
      </ul>
      {can("blood:work") && (
        <AddGroup key={d.patient.id} patientId={d.patient.id} off={off} onDone={live.reload} />
      )}

      <h3>{t("blood.requests")}</h3>
      {d.requests.length === 0 && <p className="muted">{t("blood.requests.none")}</p>}
      <ul className="plain">
        {d.requests.map((r) => (
          <li key={r.id} data-blood-request={r.number}>
            <RequestLine r={r} settings={s} />
            {can("blood:prescribe") && r.status !== "cancelled" && (
              <RequestActions r={r} off={off} onDone={live.reload} ask={ask} />
            )}
          </li>
        ))}
      </ul>
      {can("blood:prescribe") && (
        <NewRequest
          key={`r${d.patient.id}`}
          patientId={d.patient.id}
          settings={s}
          off={off}
          onDone={live.reload}
          {...(stayId ? { stayId } : {})}
          {...(department ? { department } : {})}
        />
      )}

      <h3>{t("blood.transfusions")}</h3>
      {d.transfusions.length === 0 && <p className="muted">{t("blood.transfusions.none")}</p>}
      <ul className="plain">
        {d.transfusions.map((x) => (
          <li key={x.id} data-transfusion={x.unitNumber}>
            <TransfusionLine x={x} settings={s} />
          </li>
        ))}
      </ul>
      {box}
    </div>
  );
}

export function RequestLine({
  r,
  settings,
}: {
  r: BloodRequest;
  settings: BloodSettings | null;
}): ReactNode {
  return (
    <>
      <div className="row-top">
        <strong>
          {r.quantity} × {productName(settings, r.productCode)}
        </strong>
        <span className="row-flags">
          <UrgencyFlag r={r} />
          <span className="code">{r.number}</span>
        </span>
      </div>
      <p className="muted">
        {[
          t("blood.request.by", { by: r.requestedBy ?? "—", at: showTime(r.requestedAt) }),
          r.neededOn && t("blood.request.neededOn", { day: showDate(r.neededOn) }),
          t("blood.request.count", {
            reserved: r.reserved,
            issued: r.issued,
            transfused: r.transfused,
          }),
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <p>{r.indication}</p>
      {r.vitalReason && (
        <p className="callout warn">
          {t("blood.vital.line", { by: r.vitalBy ?? "—", why: r.vitalReason })}
        </p>
      )}
      {r.status === "blocked" && (
        <p className="error" data-blocked>
          {t(`blood.blocked.${r.blockedWhy ?? "reaction"}`)}
        </p>
      )}
      {r.cancelReason && (
        <span className="void-reason">{t("care.voided", { why: r.cancelReason })}</span>
      )}
    </>
  );
}

export function UrgencyFlag({ r }: { r: BloodRequest }): ReactNode {
  if (r.status !== "open")
    return (
      <span className={r.status === "blocked" ? "badge unpaid" : "badge"}>
        {t(`blood.status.${r.status}`)}
      </span>
    );
  return (
    <span className={r.urgency === "vital" ? "badge unpaid" : "badge"} data-urgency={r.urgency}>
      {t(`blood.urgency.${r.urgency}`)}
    </span>
  );
}

function RequestActions({
  r,
  off,
  onDone,
  ask,
}: {
  r: BloodRequest;
  off: string | null;
  onDone: () => Promise<void>;
  ask: (path: string, key: string) => void;
}): ReactNode {
  const { error, notice, run } = useRun(onDone);
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState("");
  return (
    <>
      <BloodError error={error} />
      <Notice>{notice}</Notice>
      <div className="actions">
        {r.status === "open" && r.urgency !== "vital" && !open && (
          <Btn why={off} onClick={() => setOpen(true)} data-vital>
            {t("blood.vital.decide")}
          </Btn>
        )}
        {r.issued === 0 && (
          <button
            className="ghost"
            onClick={() => ask(`/requests/${r.id}/cancel`, "cancelRequest")}
          >
            {t("blood.ask.cancelRequest")}
          </button>
        )}
      </div>
      {open && (
        <div className="reason-box">
          <p>{t("blood.vital.help")}</p>
          <label>
            {t("blood.vital.why")}
            <textarea rows={2} value={why} onChange={(e) => setWhy(e.target.value)} />
          </label>
          <div className="actions">
            <Btn
              className="primary danger"
              why={why.trim().length < 10 ? t("why.reason", { n: 10 }) : null}
              onClick={() =>
                void run(async () => {
                  await api(`/api/blood/requests/${r.id}/vital`, {
                    method: "POST",
                    body: { vitalReason: why.trim() },
                  });
                  setOpen(false);
                })
              }
            >
              {t("blood.vital.confirm")}
            </Btn>
            <button className="ghost" onClick={() => setOpen(false)}>
              {t("common.cancel")}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

const GROUP_FIELDS: FieldSpec[] = [
  groupField("bloodGroup", "blood.group.read"),
  { key: "sampleRef", label: "blood.sampleRef", type: "line", required: true },
];
function AddGroup({
  patientId,
  off,
  onDone,
}: {
  patientId: string;
  off: string | null;
  onDone: () => Promise<void>;
}): ReactNode {
  const [values, setValues] = useState<Values>({});
  const { error, notice, run } = useRun(onDone);
  return (
    <details data-add-group>
      <summary>{t("blood.group.add")}</summary>
      <div className="form">
        <p className="muted">{t("blood.group.addHelp")}</p>
        <Fields
          fields={GROUP_FIELDS}
          values={values}
          onChange={setValues}
          wrong={invalidFields(error)}
        />
        <BloodError error={error} />
        <Notice>{notice}</Notice>
        <div className="actions">
          <Btn
            className="primary"
            why={
              off ??
              (values["bloodGroup"] && String(values["sampleRef"] ?? "").trim()
                ? null
                : t("why.fields"))
            }
            onClick={() =>
              void run(async () => {
                await api(`/api/blood/patients/${patientId}/groups`, {
                  method: "POST",
                  body: sendValues(GROUP_FIELDS, values),
                });
                setValues({});
                return t("blood.group.saved");
              })
            }
          >
            {t("blood.group.save")}
          </Btn>
        </div>
      </div>
    </details>
  );
}

interface Department {
  code: string;
  nameFr: string;
  nameAr: string;
  active: boolean;
}
function NewRequest({
  patientId,
  stayId,
  department,
  settings,
  off,
  onDone,
}: {
  patientId: string;
  stayId?: string;
  department?: string;
  settings: BloodSettings;
  off: string | null;
  onDone: () => Promise<void>;
}): ReactNode {
  const departments = useLiveFor(
    useCallback(() => api<Department[]>("/api/catalog/departments"), []),
  );
  const start = (): Values => ({ urgency: "planned", departmentCode: department });
  const [values, setValues] = useState<Values>(start);
  const { error, notice, run } = useRun(onDone);
  const list = departments.data ?? [];
  const vital = values["urgency"] === "vital";
  const fields: FieldSpec[] = [
    {
      key: "productCode",
      label: "blood.product",
      type: "choice",
      options: settings.products.filter((p) => p.active).map((p) => p.code),
      optionLabel: (c) => productName(settings, c),
      required: true,
    },
    { key: "quantity", label: "blood.quantity", type: "number", required: true },
    {
      key: "urgency",
      label: "blood.urgency",
      type: "choice",
      options: ["planned", "urgent", "vital"],
      optionPrefix: "blood.urgency.",
      required: true,
    },
    { key: "neededOn", label: "blood.neededOn", type: "date" },
    {
      key: "departmentCode",
      label: "qual.department",
      type: "choice",
      options: list.filter((d) => d.active).map((d) => d.code),
      optionLabel: (c) => {
        const d = list.find((x) => x.code === c);
        return d ? label(d.nameFr, d.nameAr) : c;
      },
      required: true,
    },
    { key: "indication", label: "blood.indication", type: "text", required: true },
    ...(vital
      ? [
          {
            key: "vitalReason",
            label: "blood.vital.why",
            type: "text",
            required: true,
          } satisfies FieldSpec,
        ]
      : []),
  ];
  const body = sendValues(fields, values);
  const missing = fields.some((f) => f.required && body[f.key] === undefined);
  const why =
    off ??
    (missing
      ? t("why.fields")
      : vital && String(body["vitalReason"]).length < 10
        ? t("why.reason", { n: 10 })
        : null);
  return (
    <details data-new-blood-request>
      <summary>{t("blood.request.new")}</summary>
      <div className="form">
        <ErrorBox error={departments.error} />
        <Fields fields={fields} values={values} onChange={setValues} wrong={invalidFields(error)} />
        {vital && <Callout tone="warn">{t("blood.vital.help")}</Callout>}
        <BloodError error={error} />
        <Notice>{notice}</Notice>
        <div className="actions">
          <Btn
            className="primary"
            why={why}
            onClick={() =>
              void run(async () => {
                const r = await api<{ number: string }>(
                  `/api/blood/patients/${patientId}/requests`,
                  { method: "POST", body: { ...body, ...(stayId ? { stayId } : {}) } },
                );
                setValues(start());
                return t("blood.request.sent", { number: r.number });
              })
            }
          >
            {t("blood.request.send")}
          </Btn>
        </div>
      </div>
    </details>
  );
}
