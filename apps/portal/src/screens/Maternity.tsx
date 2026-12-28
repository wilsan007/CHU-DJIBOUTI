import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, can, invalidFields } from "../api.ts";
import {
  Fields,
  MeasureChart,
  PatientSearch,
  RecordForm,
  RecordTable,
  VoidDialog,
  inputs,
  nowLocal,
  sendValues,
  showDate,
  showTime,
  showValue,
  todayLocal,
  type CareRow,
  type FieldSpec,
  type Person,
  type Values,
  showAge,
} from "../care.tsx";
import { DeclareButton } from "../deaths.tsx";
import { t } from "../i18n.ts";
import { clearRequest, openPatient, requestedPatient } from "../nav.ts";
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
  Skeleton,
  Split,
  Tabs,
  confirmAction,
  useDraft,
  useLive,
  Deceased,
} from "../ui.tsx";
import { VaccinationCard } from "../Vaccination.tsx";

interface Newborn extends CareRow {
  rank: number;
  vitalStatus: string;
  patient: Person | null;
}
interface Delivery extends CareRow {
  deliveredAt: string;
  newborns: Newborn[];
  amendments: { id: string; note: string; recordedAt: string; recordedByName: string | null }[];
}
interface Pregnancy extends Values {
  id: string;
  status: "ongoing" | "delivered" | "ended";
  version: number;
  openedAt: string;
  endedOn: string | null;
  endReason: string | null;
  visits: CareRow[];
  labour: CareRow[];
  postnatal: CareRow[];
  delivery: Delivery | null;
}
interface Listed {
  id: string;
  patient: Person | null;
  risks?: boolean;
  dueOn?: string | null;
  nextVisitOn?: string | null;
  labourAt?: string | null;
  deliveredAt?: string;
}
interface Work {
  ongoing: Listed[];
  delivered: Listed[];
}

const PRESSURE: FieldSpec[] = [
  { key: "systolic", type: "number", unit: "mmHg" },
  { key: "diastolic", type: "number", unit: "mmHg" },
];
const OBSERVATIONS: FieldSpec = { key: "observations", type: "text" };
const NEXT: FieldSpec = { key: "nextVisitOn", type: "date" };
const URINE = ["negative", "trace", "positive"];

const DETAILS: FieldSpec[] = [
  { key: "lastPeriodOn", type: "date" },
  { key: "dueOn", type: "date" },
  { key: "gravidity", type: "number" },
  { key: "parity", type: "number" },
  {
    key: "bloodGroup",
    type: "choice",
    options: ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"],
    optionPrefix: "",
  },
  { key: "history", type: "text" },
  { key: "risks", type: "text" },
];
const VISIT: FieldSpec[] = [
  { key: "visitedOn", type: "date", required: true },
  { key: "weeks", type: "number" },
  { key: "weightG", type: "number", unit: "kg", scale: 1000 },
  ...PRESSURE,
  { key: "fundalHeightCm", type: "number", unit: "cm" },
  { key: "fetalHeartRate", type: "number", unit: "/min" },
  { key: "fetalMovements", type: "bool" },
  {
    key: "presentation",
    type: "choice",
    options: ["cephalic", "breech", "transverse", "unknown"],
  },
  { key: "oedema", type: "bool" },
  { key: "urineProtein", type: "choice", options: URINE },
  { key: "urineSugar", type: "choice", options: URINE },
  OBSERVATIONS,
  NEXT,
];
const LABOUR: FieldSpec[] = [
  { key: "observedAt", type: "datetime", required: true },
  { key: "dilatationCm", type: "number", unit: "cm" },
  { key: "contractions", type: "number" },
  { key: "fetalHeartRate", type: "number", unit: "/min" },
  ...PRESSURE,
  { key: "pulse", type: "number", unit: "/min" },
  { key: "temperature", type: "number", unit: "°C" },
  { key: "waters", type: "choice", options: ["intact", "clear", "stained", "bloody"] },
  OBSERVATIONS,
];
const DELIVERY: FieldSpec[] = [
  { key: "labourStartedAt", type: "datetime" },
  { key: "deliveredAt", type: "datetime", required: true },
  {
    key: "mode",
    type: "choice",
    options: ["vaginal", "assisted", "caesarean"],
    required: true,
  },
  {
    key: "motherOutcome",
    type: "choice",
    options: ["well", "complication", "transferred", "deceased"],
    required: true,
  },
  { key: "practitioner", type: "line", required: true },
  { key: "bloodLossMl", type: "number", unit: "ml" },
  { key: "placentaComplete", type: "bool" },
  { key: "perineum", type: "line" },
  OBSERVATIONS,
];
const NEWBORN: FieldSpec[] = [
  { key: "vitalStatus", type: "choice", options: ["alive", "stillborn"], required: true },
  { key: "sex", type: "choice", options: ["female", "male", "undetermined"], required: true },
  { key: "weightG", type: "number", unit: "g" },
  { key: "lengthCm", type: "number", unit: "cm" },
  { key: "headCm", type: "number", unit: "cm" },
  { key: "apgar1", type: "number" },
  { key: "apgar5", type: "number" },
  { key: "apgar10", type: "number" },
  { key: "resuscitated", type: "bool" },
  OBSERVATIONS,
];
const POSTNATAL: FieldSpec[] = [
  { key: "visitedOn", type: "date", required: true },
  { key: "temperature", type: "number", unit: "°C" },
  ...PRESSURE,
  { key: "pulse", type: "number", unit: "/min" },
  { key: "uterus", type: "choice", options: ["firm", "soft"] },
  { key: "bleeding", type: "choice", options: ["normal", "heavy"], optionPrefix: "care.bleed." },
  {
    key: "wound",
    type: "choice",
    options: ["none", "clean", "infected"],
    optionPrefix: "care.wnd.",
  },
  {
    key: "breastfeeding",
    type: "choice",
    options: ["exclusive", "mixed", "none", "difficult"],
    optionPrefix: "care.bf.",
  },
  { key: "mood", type: "choice", options: ["good", "sad", "worrying"] },
  OBSERVATIONS,
  NEXT,
];
const END: FieldSpec[] = [
  { key: "endedOn", type: "date", required: true },
  {
    key: "reason",
    label: "common.reason",
    type: "choice",
    options: ["miscarriage", "ectopic", "termination", "transferred", "error"],
    optionPrefix: "care.end.",
    required: true,
  },
  { key: "note", type: "text" },
];

export function Maternity(): ReactNode {
  const [picked, setPicked] = useState<string | null>(() => requestedPatient("maternity"));
  useEffect(clearRequest, []);
  const live = useLive(
    useCallback(() => api<Work>("/api/maternity/worklist"), []),
    30_000,
  );
  const today = todayLocal();
  const line = (r: Listed, note: ReactNode): ReactNode => (
    <li key={r.id}>
      <button
        className={r.patient?.id === picked ? "row active" : "row"}
        disabled={!r.patient}
        onClick={() => setPicked(r.patient?.id ?? null)}
        data-mother={r.patient?.id}
      >
        <strong>{r.patient?.name ?? "—"}</strong> <span className="muted">{note}</span>{" "}
        <Deceased at={r.patient?.deceasedAt} />
        {r.risks && <span className="flag abnormal">{t("mat.risk")}</span>}
      </button>
    </li>
  );
  return (
    <section>
      <PageHead title={t("mat.title")} sub={t("mat.intro")} />
      <Split
        picked={picked}
        list={
          <>
            <h2>{t("mat.find")}</h2>
            <PatientSearch label={t("mat.search")} onPick={setPicked} />
            <h2>
              {t("mat.ongoing")}{" "}
              {live.data && live.data.ongoing.length > 0 && (
                <span className="badge">{live.data.ongoing.length}</span>
              )}
            </h2>
            <ErrorBox error={live.error} />
            <Capped list="pregnancies" count={live.data?.ongoing.length} />
            {!live.data && !live.error && <Skeleton />}
            {live.data?.ongoing.length === 0 && <p className="muted">{t("mat.ongoing.empty")}</p>}
            <ul className="list">
              {live.data?.ongoing.map((r) =>
                line(
                  r,
                  r.labourAt
                    ? t("mat.inLabour", { at: showTime(r.labourAt) })
                    : r.nextVisitOn
                      ? t(r.nextVisitOn < today ? "mat.visit.late" : "mat.visit.next", {
                          date: showDate(r.nextVisitOn),
                        })
                      : t("mat.visit.none"),
                ),
              )}
            </ul>
            {live.data && live.data.delivered.length > 0 && (
              <>
                <h2>{t("mat.delivered")}</h2>
                <ul className="list">
                  {live.data.delivered.map((r) => line(r, showTime(r.deliveredAt ?? "")))}
                </ul>
              </>
            )}
          </>
        }
      >
        {picked ? (
          <Dossier key={picked} patientId={picked} onChanged={live.reload} />
        ) : (
          <Empty icon="maternity">{t("mat.pick")}</Empty>
        )}
      </Split>
    </section>
  );
}

const TABS = ["pregnancy", "labour", "delivery", "postnatal", "vaccines"] as const;
type Tab = (typeof TABS)[number];

function Dossier({
  patientId,
  onChanged,
}: {
  patientId: string;
  onChanged: () => Promise<void>;
}): ReactNode {
  const live = useLive(
    useCallback(async () => {
      const [file, banner] = await Promise.all([
        api<{ patient: Person; pregnancies: Pregnancy[] }>(
          `/api/patients/${patientId}/pregnancies`,
        ),
        api<{ allergies: { substanceClass: string; label: string }[]; age: number | null }>(
          `/api/patients/${patientId}/banner`,
        ),
      ]);
      return { ...file, banner };
    }, [patientId]),
  );
  const [chosen, setChosen] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab | null>(null);
  const [notice, setNotice] = useState("");
  const [voiding, setVoiding] = useState<string | null>(null);
  if (!live.data) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={6} />;
  const { patient, pregnancies, banner } = live.data;
  const p = pregnancies.find((x) => x.id === chosen) ?? pregnancies[0];
  const current: Tab =
    tab ?? (p?.status === "delivered" ? "postnatal" : p?.labour.length ? "labour" : "pregnancy");
  const reload = async (): Promise<void> => {
    await Promise.all([live.reload(), onChanged()]);
  };
  const post =
    (path: string, message = "care.saved") =>
    async (body: Values): Promise<string> => {
      await api(path, { method: "POST", body });
      await reload();
      return t(message);
    };
  const ongoing = p?.status === "ongoing";
  return (
    <div className="stack" data-pregnancy={p?.status ?? "none"}>
      <PatientBand
        name={patient.name}
        id={patient.identifier}
        meta={showAge(banner)}
        deceasedAt={patient.deceasedAt}
      >
        <Allergies list={banner.allergies} />
      </PatientBand>
      <ErrorBox error={live.error} />
      <Notice>{notice}</Notice>
      {pregnancies.length > 1 && (
        <label>
          {t("mat.choose")}
          <select value={p?.id} onChange={(e) => setChosen(e.target.value)}>
            {pregnancies.map((x) => (
              <option key={x.id} value={x.id}>
                {showDate(x.openedAt)} · {t(`mat.status.${x.status}`)}
              </option>
            ))}
          </select>
        </label>
      )}
      {!pregnancies.some((x) => x.status === "ongoing") && (
        <details className="card" open={pregnancies.length === 0} data-open-pregnancy>
          <summary>{t("mat.open")}</summary>
          <RecordForm
            draftKey={`pregnancy:${patientId}`}
            fields={DETAILS}
            initial={() => ({})}
            submit={t("mat.open")}
            always
            onSubmit={async (body) => {
              await api(`/api/patients/${patientId}/pregnancies`, { method: "POST", body });
              setChosen(null);
              setTab("pregnancy");
              setNotice(t("mat.opened"));
              await reload();
              return "";
            }}
          />
        </details>
      )}
      {p && (
        <>
          <Tabs
            name={t("mat.title")}
            tabs={TABS}
            current={current}
            onPick={(x) => {
              setNotice("");
              setTab(x);
            }}
            label={(x) => t(`mat.tab.${x}`)}
          />
          {current === "pregnancy" && (
            <>
              <Details key={`${p.id}/${p.version}`} pregnancy={p} onSaved={reload} />
              <div className="card">
                <h3>{t("mat.visits")}</h3>
                <RecordTable
                  rows={p.visits}
                  fields={VISIT}
                  {...(ongoing
                    ? { onVoid: (id) => setVoiding(`/api/maternity/visits/${id}/void`) }
                    : {})}
                />
              </div>
              {ongoing && (
                <div className="card">
                  <h3>{t("mat.visit.add")}</h3>
                  <RecordForm
                    draftKey={`antenatal:${p.id}`}
                    fields={VISIT}
                    initial={() => ({ visitedOn: todayLocal() })}
                    submit={t("mat.visit.save")}
                    onSubmit={post(`/api/pregnancies/${p.id}/visits`)}
                  />
                </div>
              )}
              {ongoing && (
                <details className="card" data-end-pregnancy>
                  <summary>{t("mat.end")}</summary>
                  <p className="muted">{t("mat.end.help")}</p>
                  <RecordForm
                    draftKey={`end:${p.id}`}
                    fields={END}
                    initial={() => ({ endedOn: todayLocal() })}
                    submit={t("mat.end.go")}
                    onSubmit={async (body) =>
                      (await confirmAction(t("mat.end.confirm"), t("mat.end.go")))
                        ? post(`/api/pregnancies/${p.id}/end`)(body)
                        : null
                    }
                  />
                </details>
              )}
              {p.status === "ended" && (
                <Callout>
                  {t("mat.endedOn", {
                    date: showDate(p.endedOn),
                    why: p.endReason ? t(`care.end.${p.endReason}`) : "—",
                  })}
                </Callout>
              )}
            </>
          )}
          {current === "labour" && (
            <Labour
              pregnancy={p}
              onVoid={(id) => setVoiding(`/api/maternity/labour/${id}/void`)}
              save={post(`/api/pregnancies/${p.id}/labour`)}
            />
          )}
          {current === "delivery" &&
            (p.delivery ? (
              <DeliveryCard delivery={p.delivery} mother={patient} onSaved={reload} />
            ) : ongoing ? (
              <DeliveryForm
                pregnancyId={p.id}
                onSaved={async () => {
                  setNotice(t("mat.delivery.saved"));
                  await reload();
                }}
              />
            ) : (
              <p className="muted">{t("mat.notDelivered")}</p>
            ))}
          {current === "postnatal" &&
            (p.delivery ? (
              <>
                <div className="card">
                  <h3>{t("mat.postnatal")}</h3>
                  <RecordTable
                    rows={p.postnatal}
                    fields={POSTNATAL}
                    onVoid={(id) => setVoiding(`/api/maternity/postnatal/${id}/void`)}
                  />
                </div>
                <div className="card">
                  <h3>{t("mat.postnatal.add")}</h3>
                  <RecordForm
                    draftKey={`postnatal:${p.id}`}
                    fields={POSTNATAL}
                    initial={() => ({ visitedOn: todayLocal() })}
                    submit={t("mat.postnatal.save")}
                    onSubmit={post(`/api/pregnancies/${p.id}/postnatal`)}
                  />
                </div>
              </>
            ) : (
              <p className="muted">{t("mat.postnatal.wait")}</p>
            ))}
          {current === "vaccines" && <VaccinationCard patientId={patientId} />}
        </>
      )}
      <VoidDialog path={voiding} onClose={() => setVoiding(null)} onDone={reload} />
    </div>
  );
}

/** Dossier de grossesse : chaque enregistrement crée une version, la précédente est gardée. */
function Details({
  pregnancy,
  onSaved,
}: {
  pregnancy: Pregnancy;
  onSaved: () => Promise<void>;
}): ReactNode {
  return (
    <div className="card" data-details>
      <h3>{t("mat.details")}</h3>
      {pregnancy.status === "ongoing" ? (
        <RecordForm
          draftKey={`details:${pregnancy.id}:${pregnancy.version}`}
          fields={DETAILS}
          initial={() => inputs(DETAILS, pregnancy)}
          submit={t("common.save")}
          onSubmit={async (details) => {
            await api(`/api/pregnancies/${pregnancy.id}`, {
              method: "PUT",
              body: { expectedVersion: pregnancy.version, details },
            });
            await onSaved();
            return t("care.saved");
          }}
        />
      ) : (
        <Answers fields={DETAILS} row={pregnancy} />
      )}
    </div>
  );
}

function Answers({ fields, row }: { fields: readonly FieldSpec[]; row: Values }): ReactNode {
  return (
    <dl className="answers">
      {fields
        .filter((f) => row[f.key] !== null && row[f.key] !== undefined)
        .map((f) => (
          <div key={f.key}>
            <dt>
              {t(f.label ?? `care.${f.key}`)}
              {f.unit ? ` (${f.unit})` : ""}
            </dt>
            <dd>{showValue(f, row[f.key])}</dd>
          </div>
        ))}
    </dl>
  );
}

/** Suivi du travail : les mesures dans le temps. Aucune ligne d'alerte : ses valeurs doivent venir du CHU. */
function Labour({
  pregnancy,
  onVoid,
  save,
}: {
  pregnancy: Pregnancy;
  onVoid: (id: string) => void;
  save: (body: Values) => Promise<string>;
}): ReactNode {
  const ongoing = pregnancy.status === "ongoing";
  const valid = pregnancy.labour.filter((r) => !r.voidedAt);
  const start = valid[0] ? Date.parse(String(valid[0].observedAt)) : 0;
  const points = (key: string): { x: number; y: number }[] =>
    valid
      .filter((r) => r[key] !== null)
      .map((r) => ({
        x: (Date.parse(String(r.observedAt)) - start) / 3_600_000,
        y: Number(r[key]),
      }));
  return (
    <>
      {valid.length > 1 && (
        <div className="card">
          <h3>{t("mat.labour.chart")}</h3>
          <div className="measures">
            {[
              ["dilatationCm", "cm"],
              ["fetalHeartRate", "/min"],
              ["contractions", ""],
            ].map(([key = "", unit = ""]) => (
              <MeasureChart
                key={key}
                title={t(`care.${key}`)}
                points={points(key)}
                xLabel={t("mat.labour.hours")}
                format={(v) => `${v} ${unit}`.trim()}
              />
            ))}
          </div>
        </div>
      )}
      <div className="card">
        <h3>{t("mat.labour")}</h3>
        <RecordTable rows={pregnancy.labour} fields={LABOUR} {...(ongoing ? { onVoid } : {})} />
      </div>
      {ongoing && (
        <div className="card">
          <h3>{t("mat.labour.add")}</h3>
          <RecordForm
            draftKey={`labour:${pregnancy.id}`}
            fields={LABOUR}
            initial={() => ({ observedAt: nowLocal() })}
            submit={t("mat.labour.save")}
            onSubmit={save}
          />
        </div>
      )}
    </>
  );
}

interface Birth {
  delivery: Values;
  newborns: Values[];
}

/** Accouchement et enfants : un seul enregistrement. Chaque enfant vivant reçoit son dossier, relié à sa mère. */
function DeliveryForm({
  pregnancyId,
  onSaved,
}: {
  pregnancyId: string;
  onSaved: () => Promise<void>;
}): ReactNode {
  const [draft, setDraft] = useDraft<Birth>(`delivery:${pregnancyId}`);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const form: Birth = draft ?? {
    delivery: { deliveredAt: nowLocal() },
    newborns: [{ vitalStatus: "alive" }],
  };
  const complete = (fields: readonly FieldSpec[], v: Values): boolean =>
    fields.every((f) => !f.required || Boolean(v[f.key]));
  const ready =
    complete(DELIVERY, form.delivery) && form.newborns.every((n) => complete(NEWBORN, n));
  const wrong = invalidFields(error);
  const save = async (): Promise<void> => {
    setError(null);
    if (
      !(await confirmAction(
        t("mat.delivery.confirm", { n: form.newborns.length }),
        t("mat.delivery.save"),
      ))
    )
      return;
    setBusy(true);
    try {
      await api(`/api/pregnancies/${pregnancyId}/delivery`, {
        method: "POST",
        body: {
          ...sendValues(DELIVERY, form.delivery),
          newborns: form.newborns.map((n) => sendValues(NEWBORN, n)),
        },
      });
      setDraft(null);
      await onSaved();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card form" data-delivery-form>
      <h3>{t("mat.delivery.add")}</h3>
      <Fields
        fields={DELIVERY}
        values={form.delivery}
        wrong={wrong}
        onChange={(delivery) => setDraft({ ...form, delivery })}
      />
      {form.newborns.map((n, i) => (
        <fieldset key={i} className="newborn" data-newborn={i + 1}>
          <legend>{t("mat.child", { n: i + 1 })}</legend>
          <Fields
            fields={NEWBORN}
            values={n}
            wrong={wrong}
            path={`newborns.${i}.`}
            onChange={(v) =>
              setDraft({ ...form, newborns: form.newborns.map((x, j) => (j === i ? v : x)) })
            }
          />
          {form.newborns.length > 1 && (
            <button
              className="ghost"
              onClick={() =>
                setDraft({ ...form, newborns: form.newborns.filter((_, j) => j !== i) })
              }
            >
              {t("common.remove")}
            </button>
          )}
        </fieldset>
      ))}
      {form.newborns.length < 9 && (
        <button
          data-add-child
          onClick={() =>
            setDraft({ ...form, newborns: [...form.newborns, { vitalStatus: "alive" }] })
          }
        >
          {t("mat.child.add")}
        </button>
      )}
      <ErrorBox error={error} />
      <div className="actions">
        <Btn
          className="primary"

          why={!ready ? t("why.fields") : busy ? t("common.loading") : null}
          onClick={() => void save()}
        >
          {t("mat.delivery.save")}
        </Btn>
      </div>
    </div>
  );
}

function DeliveryCard({
  delivery,
  mother,
  onSaved,
}: {
  delivery: Delivery;
  mother: Person;
  onSaved: () => Promise<void>;
}): ReactNode {
  const note: FieldSpec[] = [{ key: "note", type: "text", required: true }];
  return (
    <>
      <div className="card" data-delivery>
        <h3>{t("mat.delivery")}</h3>
        <Answers fields={DELIVERY} row={delivery} />
        {delivery["motherOutcome"] === "deceased" &&
          !mother.deceasedAt &&
          can("stay:discharge") && (
            <>
              <Callout tone="warn">{t("deaths.motherNotDeclared")}</Callout>
              <DeclareButton
                subject={{
                  patientId: mother.id,
                  name: `${mother.name} (${mother.identifier})`,
                }}
                place="ward"
                onDone={onSaved}
              />
            </>
          )}
        {delivery.amendments.map((a) => (
          <Callout key={a.id}>
            <strong>{t("mat.amendment")}</strong> · {showTime(a.recordedAt)} ·{" "}
            {a.recordedByName ?? "—"}
            <p>{a.note}</p>
          </Callout>
        ))}
        <details>
          <summary>{t("mat.amendment.add")}</summary>
          <p className="muted">{t("mat.amendment.help")}</p>
          <RecordForm
            draftKey={`amendment:${delivery.id}`}
            fields={note}
            initial={() => ({})}
            submit={t("mat.amendment.save")}
            onSubmit={async (body) => {
              await api(`/api/deliveries/${delivery.id}/amendments`, { method: "POST", body });
              await onSaved();
              return t("care.saved");
            }}
          />
        </details>
      </div>
      {delivery.newborns.map((n) => (
        <div className="card" key={n.id} data-born={n.vitalStatus}>
          <h3>
            {t("mat.child", { n: n.rank })}
            {n.patient && ` · ${n.patient.name} (${n.patient.identifier})`}
          </h3>
          <Answers fields={NEWBORN} row={n} />
          {n.patient && (
            <button
              className="primary"
              data-open-child
              onClick={() => n.patient && openPatient("child", n.patient.id)}
            >
              {t("mat.child.open")}
            </button>
          )}
          {n.vitalStatus === "stillborn" && can("stay:discharge") && (
            <DeclareButton
              subject={{
                newbornId: n.id,
                name: t("deaths.stillbornOf", { name: mother.name }),
              }}
              place="ward"
              onDone={onSaved}
            />
          )}
        </div>
      ))}
      <details className="card">
        <summary>{t("mat.child.late")}</summary>
        <RecordForm
          draftKey={`newborn:${delivery.id}`}
          fields={NEWBORN}
          initial={() => ({ vitalStatus: "alive" })}
          submit={t("mat.child.save")}
          onSubmit={async (body) => {
            if (!(await confirmAction(t("mat.child.confirm"), t("mat.child.save")))) return null;
            await api(`/api/deliveries/${delivery.id}/newborns`, { method: "POST", body });
            await onSaved();
            return t("care.saved");
          }}
        />
      </details>
    </>
  );
}
