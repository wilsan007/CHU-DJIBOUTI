import { useCallback, useState, type ReactNode } from "react";
import { api } from "./api.ts";
import {
  RecordForm,
  VoidDialog,
  showDate,
  showValue,
  todayLocal,
  warningsOf,
  type FieldSpec,
  type Person,
  type Values,
} from "./care.tsx";
import { label, t } from "./i18n.ts";
import {
  Btn,
  Callout,
  ErrorBox,
  Notice,
  ScrollTable,
  Skeleton,
  confirmAction,
  useLive,
} from "./ui.tsx";

export interface Vaccine {
  code: string;
  labelFr: string;
  labelAr: string;
  itemCode: string | null;
  active: boolean;
}
interface Dose {
  id: string;
  vaccineCode: string;
  doseNo: number;
  givenOn: string;
  source: "here" | "declared";
  lotNumber: string | null;
  site: string | null;
  recordedByName: string | null;
  voidedAt: string | null;
  voidReason: string | null;
}
interface Reaction {
  id: string;
  doseId: string;
  startedOn: string;
  kinds: string[];
  severity: "mild" | "moderate" | "severe";
  description: string | null;
  outcome: string;
  reportedOn: string | null;
  voidedAt: string | null;
  voidReason: string | null;
}
interface Card {
  patient: Person;
  vaccines: Vaccine[];
  scheduled: boolean;
  due: {
    vaccineCode: string;
    doseNo: number;
    from: string;
    until: string | null;
    status: "due" | "upcoming" | "waiting" | "late";
  }[];
  doses: Dose[];
  reactions: Reaction[];
}
interface Lots {
  tracked: boolean;
  lots: {
    lotId: string;
    lotNumber: string;
    expiresOn: string;
    depot: string;
    depotName: string;
    quantity: number;
  }[];
}

const OUTCOMES = ["ongoing", "recovered", "sequelae", "hospitalised", "deceased"];
const REACTION: FieldSpec[] = [
  { key: "startedOn", type: "date", required: true },
  { key: "severity", type: "choice", options: ["mild", "moderate", "severe"], required: true },
  {
    key: "kinds",
    type: "multi",
    required: true,
    options: [
      "fever",
      "local",
      "crying",
      "rash",
      "vomiting",
      "lethargy",
      "seizure",
      "breathing",
      "anaphylaxis",
      "abscess",
      "other",
    ],
  },
  { key: "description", type: "text" },
  { key: "care", type: "text" },
];
const KINDS = REACTION[2] as FieldSpec;

/** Carnet de vaccination d'un patient (enfant, femme enceinte ou tout autre). */
export function VaccinationCard({ patientId }: { patientId: string }): ReactNode {
  const live = useLive(
    useCallback(() => api<Card>(`/api/patients/${patientId}/vaccinations`), [patientId]),
  );
  const [adding, setAdding] = useState(false);
  const [reacting, setReacting] = useState<string | null>(null);
  const [voiding, setVoiding] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const card = live.data;
  if (!card) return live.error ? <ErrorBox error={live.error} /> : <Skeleton />;
  const names = new Map(card.vaccines.map((v) => [v.code, label(v.labelFr, v.labelAr)]));
  const name = (code: string): string => names.get(code) ?? code;
  const doseOf = new Map(card.doses.map((d) => [d.id, d]));
  const valid = card.doses.filter((d) => !d.voidedAt);
  const follow = async (r: Reaction, body: Values): Promise<void> => {
    setError(null);
    try {
      await api(`/api/vaccination/reactions/${r.id}`, {
        method: "PUT",
        body: { outcome: r.outcome, ...body },
      });
      setNotice(t("care.saved"));
      await live.reload();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="stack" data-vaccination>
      <ErrorBox error={error ?? live.error} />
      <Notice>{notice}</Notice>
      <div className="card">
        <h3>{t("vacc.due")}</h3>
        {!card.scheduled && <Callout tone="warn">{t("vacc.noSchedule")}</Callout>}
        {card.scheduled && card.due.length === 0 && <p className="muted">{t("vacc.upToDate")}</p>}
        <ul className="list">
          {card.due.map((d) => (
            <li key={`${d.vaccineCode}/${d.doseNo}`} className="due" data-due={d.status}>
              <span className={d.status === "due" || d.status === "late" ? "badge go" : "badge"}>
                {t(`vacc.status.${d.status}`)}
              </span>
              <span className="grow">
                <strong>{name(d.vaccineCode)}</strong> · {t("vacc.dose", { n: d.doseNo })}
              </span>
              <span className="muted">
                {t(d.status === "late" ? "vacc.until" : "vacc.from", {
                  date: showDate(d.status === "late" ? d.until : d.from),
                })}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div className="card">
        <h3>{t("vacc.given")}</h3>
        {card.doses.length === 0 ? (
          <p className="muted">{t("vacc.none")}</p>
        ) : (
          <ScrollTable>
            <table className="table">
              <thead>
                <tr>
                  {[
                    "vacc.vaccine",
                    "vacc.doseNo",
                    "care.givenOn",
                    "vacc.lot",
                    "care.by",
                    "care.action",
                  ].map((h) => (
                    <th key={h}>{t(h)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {card.doses.map((d) => (
                  <tr
                    key={d.id}
                    className={d.voidedAt ? "voided" : undefined}
                    data-dose={d.vaccineCode}
                  >
                    <td>{name(d.vaccineCode)}</td>
                    <td className="num">{d.doseNo}</td>
                    <td>{showDate(d.givenOn)}</td>
                    <td className="code">{d.lotNumber ?? "—"}</td>
                    <td>
                      {d.source === "here" ? (d.recordedByName ?? "—") : t("vacc.source.declared")}
                      {d.voidedAt && (
                        <span className="void-reason">
                          {t("care.voided", { why: d.voidReason ?? "" })}
                        </span>
                      )}
                    </td>
                    <td>
                      {!d.voidedAt && (
                        <span className="row-actions">
                          <button className="ghost" data-react onClick={() => setReacting(d.id)}>
                            {t("vacc.reaction.add")}
                          </button>
                          <button
                            className="ghost"
                            onClick={() => setVoiding(`/api/vaccination/doses/${d.id}/void`)}
                          >
                            {t("care.void")}
                          </button>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
        )}
        {adding ? (
          <DoseForm
            card={card}
            next={(code) =>
              Math.max(0, ...valid.filter((d) => d.vaccineCode === code).map((d) => d.doseNo)) + 1
            }
            onClose={() => setAdding(false)}
            onSaved={async () => {
              setAdding(false);
              setNotice(t("vacc.saved"));
              await live.reload();
            }}
          />
        ) : (
          <div className="actions">
            <button className="primary" data-add-dose onClick={() => setAdding(true)}>
              {t("vacc.add")}
            </button>
          </div>
        )}
      </div>
      {reacting && (
        <div className="card" data-reaction-form>
          <h3>
            {t("vacc.reaction.title")} : {name(doseOf.get(reacting)?.vaccineCode ?? "")}
          </h3>
          <RecordForm
            key={reacting}
            draftKey={`reaction:${reacting}`}
            fields={REACTION}
            initial={() => ({ startedOn: doseOf.get(reacting)?.givenOn ?? todayLocal() })}
            submit={t("vacc.reaction.save")}
            onSubmit={async (body) => {
              await api(`/api/vaccination/doses/${reacting}/reactions`, { method: "POST", body });
              setReacting(null);
              setNotice(t("care.saved"));
              await live.reload();
              return "";
            }}
          />
          <button className="ghost" onClick={() => setReacting(null)}>
            {t("common.close")}
          </button>
        </div>
      )}
      {card.reactions.length > 0 && (
        <div className="card">
          <h3>{t("vacc.reactions")}</h3>
          {card.reactions.map((r) => (
            <div
              key={r.id}
              className={r.voidedAt ? "reaction voided" : `reaction ${r.severity}`}
              data-reaction={r.severity}
            >
              <p>
                <span className={r.severity === "severe" ? "flag abnormal" : "badge"}>
                  {t(`care.opt.${r.severity}`)}
                </span>{" "}
                <strong>{name(doseOf.get(r.doseId)?.vaccineCode ?? "")}</strong> ·{" "}
                {showDate(r.startedOn)} · {showValue(KINDS, r.kinds)}
              </p>
              {r.description && <p>{r.description}</p>}
              {r.voidedAt ? (
                <span className="void-reason">{t("care.voided", { why: r.voidReason ?? "" })}</span>
              ) : (
                <div className="reaction-follow">
                  <label>
                    {t("vacc.outcome")}
                    <select
                      value={r.outcome}
                      onChange={(e) => void follow(r, { outcome: e.target.value })}
                    >
                      {OUTCOMES.map((o) => (
                        <option key={o} value={o}>
                          {t(`care.opt.${o}`)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {r.reportedOn ? (
                    <span className="muted">
                      {t("vacc.reported", { date: showDate(r.reportedOn) })}
                    </span>
                  ) : (
                    <button onClick={() => void follow(r, { reportedOn: todayLocal() })}>
                      {t("vacc.report")}
                    </button>
                  )}
                  <button
                    className="ghost"
                    onClick={() => setVoiding(`/api/vaccination/reactions/${r.id}/void`)}
                  >
                    {t("care.void")}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <VoidDialog path={voiding} onClose={() => setVoiding(null)} onDone={live.reload} />
    </div>
  );
}

const DOSE: FieldSpec[] = [
  {
    key: "route",
    type: "choice",
    options: ["oral", "intramuscular", "subcutaneous", "intradermal"],
  },
  {
    key: "site",
    type: "choice",
    options: ["left_arm", "right_arm", "left_thigh", "right_thigh", "mouth"],
  },
  { key: "observations", type: "text" },
];
const LOT: FieldSpec[] = [
  { key: "lotNumber", type: "line", required: true },
  { key: "lotExpiresOn", type: "date", required: true },
];

function DoseForm({
  card,
  next,
  onClose,
  onSaved,
}: {
  card: Card;
  next: (code: string) => number;
  onClose: () => void;
  onSaved: () => Promise<void>;
}): ReactNode {
  const [code, setCode] = useState("");
  const [source, setSource] = useState<"here" | "declared">("here");
  const [doseNo, setDoseNo] = useState("1");
  const [lot, setLot] = useState("");
  const lots = useLive(
    useCallback(
      () =>
        code
          ? api<Lots>(`/api/vaccination/vaccines/${code}/lots`)
          : Promise.resolve<Lots>({ tracked: false, lots: [] }),
      [code],
    ),
  );
  const tracked = source === "here" && lots.data?.tracked === true;
  const picked = lots.data?.lots.find((l) => `${l.lotId}/${l.depot}` === lot);
  const fields: FieldSpec[] = [
    { key: "givenOn", type: "date", required: true },
    ...(source === "here" && !tracked ? LOT : []),
    ...DOSE,
  ];
  const send = async (values: Values): Promise<string | null> => {
    const body = {
      ...values,
      vaccineCode: code,
      doseNo: Number(doseNo),
      source,
      ...(tracked && picked ? { stockLot: { lotId: picked.lotId, depot: picked.depot } } : {}),
    };
    const path = `/api/patients/${card.patient.id}/vaccinations`;
    try {
      await api(path, { method: "POST", body });
    } catch (e) {
      const warnings = warningsOf(e, "dose_needs_confirmation", "warnings");
      if (!warnings) throw e;
      const text = warnings.map((w) => t(`vacc.warning.${w}`)).join(" ");
      if (!(await confirmAction(text, t("vacc.confirm")))) return null;
      await api(path, { method: "POST", body: { ...body, confirm: warnings } });
    }
    await onSaved();
    return "";
  };
  return (
    <div className="form dose-form" data-dose-form>
      <h3>{t("vacc.add")}</h3>
      <div className="care-fields">
        <label>
          {t("vacc.vaccine")} *
          <select
            data-field="vaccine"
            value={code}
            onChange={(e) => {
              setCode(e.target.value);
              setDoseNo(String(next(e.target.value)));
              setLot("");
            }}
          >
            <option value="">{t("vacc.choose")}</option>
            {card.vaccines
              .filter((v) => v.active)
              .map((v) => (
                <option key={v.code} value={v.code}>
                  {label(v.labelFr, v.labelAr)}
                </option>
              ))}
          </select>
        </label>
        <label>
          {t("vacc.doseNo")} *
          <input
            data-field="doseNo"
            inputMode="numeric"
            value={doseNo}
            onChange={(e) => setDoseNo(e.target.value)}
          />
        </label>
        <label>
          {t("vacc.source")} *
          <select
            data-field="source"
            value={source}
            onChange={(e) => setSource(e.target.value as "here" | "declared")}
          >
            <option value="here">{t("vacc.source.here")}</option>
            <option value="declared">{t("vacc.source.declared")}</option>
          </select>
        </label>
        {tracked && (
          <label>
            {t("vacc.lot")} *
            <select data-field="stockLot" value={lot} onChange={(e) => setLot(e.target.value)}>
              <option value="">
                {t(lots.data?.lots.length ? "vacc.chooseLot" : "vacc.noLot")}
              </option>
              {lots.data?.lots.map((l) => (
                <option key={`${l.lotId}/${l.depot}`} value={`${l.lotId}/${l.depot}`}>
                  {l.lotNumber} · {showDate(l.expiresOn)} · {l.depotName} ({l.quantity})
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <ErrorBox error={lots.error} />
      {code && lots.data && !(tracked && !picked) ? (
        <RecordForm
          key={`${source}/${String(tracked)}`}
          draftKey={`dose:${card.patient.id}`}
          fields={fields}
          initial={() => ({ givenOn: todayLocal() })}
          submit={t("vacc.save")}
          always
          onSubmit={send}
        />
      ) : (
        <Btn className="primary" why={t(code ? "vacc.why.lot" : "vacc.why.vaccine")}>
          {t("vacc.save")}
        </Btn>
      )}
      <button className="ghost" onClick={onClose}>
        {t("common.close")}
      </button>
    </div>
  );
}
