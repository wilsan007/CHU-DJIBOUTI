import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, can } from "../api.ts";
import {
  MeasureChart,
  PatientSearch,
  RecordForm,
  RecordTable,
  VoidDialog,
  showBirth,
  showDate,
  showTime,
  todayLocal,
  warningsOf,
  type CareRow,
  type FieldSpec,
  type Person,
  type Values,
} from "../care.tsx";
import { label, t } from "../i18n.ts";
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

const CATEGORIES = ["birth", "screening", "physical", "development", "prevention"] as const;
type Category = (typeof CATEGORIES)[number];
const ANSWERS: Record<Category, readonly string[]> = {
  birth: ["normal", "abnormal", "recheck"],
  screening: ["normal", "abnormal", "recheck"],
  physical: ["normal", "abnormal", "recheck"],
  development: ["acquired", "not_yet", "recheck"],
  prevention: ["done", "refused"],
};
const TO_WATCH = ["abnormal", "recheck", "not_yet", "refused"];

interface Item {
  code: string;
  category: Category;
  labelFr: string;
  labelAr: string;
  active: boolean;
  fromDays: number | null;
  toDays: number | null;
}
interface Birth {
  bornAt: string;
  mode: string;
  weightG: number | null;
  lengthCm: number | null;
  headCm: number | null;
  apgar1: number | null;
  apgar5: number | null;
  apgar10: number | null;
}
interface Result extends CareRow {
  itemCode: string;
  doneOn: string;
  result: string;
  detail: string | null;
}
interface Visit extends CareRow {
  visitedOn: string;
  weightG: number | null;
  heightCm: number | null;
  headCm: number | null;
}
interface Curve {
  indicator: "weight" | "height" | "head";
  ageDays: number;
  low: number;
  median: number;
  high: number;
  source: string;
}
interface ChildFile {
  patient: Person;
  age: { days: number; months: number } | null;
  provisionalName: boolean;
  mother: Person | null;
  birth: Birth | null;
  items: Item[];
  visits: Visit[];
  results: Result[];
  curves: Curve[];
}
interface Work {
  visits: { nextVisitOn: string; patient: Person | null }[];
  births: { bornAt: string; patient: Person | null }[];
}
interface OpenReaction {
  id: string;
  startedOn: string;
  patient: Person | null;
}

const VISIT: FieldSpec[] = [
  { key: "visitedOn", type: "date", required: true },
  {
    key: "reason",
    label: "common.reason",
    type: "choice",
    options: ["routine", "illness", "control"],
    required: true,
  },
  { key: "weightG", type: "number", unit: "kg", scale: 1000 },
  { key: "heightCm", type: "number", unit: "cm" },
  { key: "headCm", type: "number", unit: "cm" },
  { key: "armMm", type: "number", unit: "mm" },
  { key: "temperature", type: "number", unit: "°C" },
  {
    key: "feeding",
    type: "choice",
    options: ["breast", "mixed", "formula", "complementary", "family"],
    optionPrefix: "care.feed.",
  },
  { key: "oedema", type: "bool" },
  { key: "observations", type: "text" },
  { key: "nextVisitOn", type: "date" },
];

const DAY = 86_400_000;
const MONTH = 30.4375;
const daysFrom = (birth: string, day: string): number =>
  Math.round((Date.parse(day.slice(0, 10)) - Date.parse(birth)) / DAY);
export function ageText(days: number): string {
  if (days < 31) return t("child.age.days", { n: days });
  const months = Math.floor(days / MONTH);
  return months < 24
    ? t("child.age.months", { n: months })
    : t("child.age.years", { y: Math.floor(months / 12), m: months % 12 });
}

export function Child(): ReactNode {
  const [picked, setPicked] = useState<string | null>(() => requestedPatient("child"));
  useEffect(clearRequest, []);
  const live = useLive(
    useCallback(async () => {
      const [work, open] = await Promise.all([
        api<Work>("/api/child-health/worklist"),
        api<{ reactions: OpenReaction[] }>("/api/vaccination/reactions/open"),
      ]);
      return { ...work, reactions: open.reactions };
    }, []),
    30_000,
  );
  const today = todayLocal();
  const group = (
    title: string,
    rows: { key: string; patient: Person | null; note: string }[],
  ): ReactNode =>
    rows.length > 0 && (
      <>
        <h2>
          {title} <span className="badge">{rows.length}</span>
        </h2>
        <ul className="list">
          {rows.map((r) => (
            <li key={r.key}>
              <button
                className={r.patient?.id === picked ? "row active" : "row"}
                disabled={!r.patient}
                onClick={() => setPicked(r.patient?.id ?? null)}
              >
                <strong>{r.patient?.name ?? "—"}</strong> <span className="muted">{r.note}</span>{" "}
                <Deceased at={r.patient?.deceasedAt} />
              </button>
            </li>
          ))}
        </ul>
      </>
    );
  const w = live.data;
  return (
    <section>
      <PageHead title={t("child.title")} sub={t("child.intro")} />
      <Split
        picked={picked}
        list={
          <>
            <h2>{t("child.find")}</h2>
            <PatientSearch label={t("child.search")} onPick={setPicked} />
            <ErrorBox error={live.error} />
            <Capped list="childVisits" count={live.data?.visits.length} />
            {!w && !live.error && <Skeleton />}
            {w && (
              <>
                {group(
                  t("child.reactions"),
                  w.reactions.map((r) => ({
                    key: r.id,
                    patient: r.patient,
                    note: showDate(r.startedOn),
                  })),
                )}
                {group(
                  t("child.toSee"),
                  w.visits.map((v) => ({
                    key: `${v.patient?.id ?? ""}/${v.nextVisitOn}`,
                    patient: v.patient,
                    note: t(v.nextVisitOn < today ? "mat.visit.late" : "mat.visit.next", {
                      date: showDate(v.nextVisitOn),
                    }),
                  })),
                )}
                {group(
                  t("child.births"),
                  w.births.map((b) => ({
                    key: `${b.patient?.id ?? ""}/${b.bornAt}`,
                    patient: b.patient,
                    note: showTime(b.bornAt),
                  })),
                )}
              </>
            )}
          </>
        }
      >
        {picked ? (
          <Dossier key={picked} childId={picked} onChanged={live.reload} />
        ) : (
          <Empty icon="child">{t("child.pick")}</Empty>
        )}
      </Split>
    </section>
  );
}

const TABS = ["growth", "exams", "vaccines", "birth"] as const;
type Tab = (typeof TABS)[number];

function Dossier({
  childId,
  onChanged,
}: {
  childId: string;
  onChanged: () => Promise<void>;
}): ReactNode {
  const live = useLive(
    useCallback(async () => {
      const [file, banner] = await Promise.all([
        api<ChildFile>(`/api/patients/${childId}/child-health`),
        api<{ allergies: { substanceClass: string; label: string }[] }>(
          `/api/patients/${childId}/banner`,
        ),
      ]);
      return { ...file, allergies: banner.allergies };
    }, [childId]),
  );
  const [tab, setTab] = useState<Tab>("growth");
  const [error, setError] = useState<unknown>(null);
  if (!live.data) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={6} />;
  const child = live.data;
  const reload = async (): Promise<void> => {
    await Promise.all([live.reload(), onChanged()]);
  };
  const print = async (): Promise<void> => {
    setError(null);
    try {
      const { html } = await api<{ html: string }>(`/api/patients/${childId}/child-health/print`);
      window.open(URL.createObjectURL(new Blob([html], { type: "text/html" })), "_blank");
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="stack" data-child>
      <PatientBand
        name={child.patient.name}
        id={child.patient.identifier}
        deceasedAt={child.patient.deceasedAt}
        meta={
          child.age
            ? `${ageText(child.age.days)} · ${showBirth(child.patient)}`
            : t("child.noBirthDate")
        }
      >
        <Allergies list={child.allergies} />
      </PatientBand>
      <ErrorBox error={error ?? live.error} />
      {child.provisionalName && <Naming childId={childId} onSaved={reload} />}
      <div className="quick">
        <span className="muted">
          {t("child.mother")} : {child.mother?.name ?? t("child.mother.unknown")}
        </span>
        {child.mother && can("maternity:read") && (
          <button
            className="ghost"
            onClick={() => child.mother && openPatient("maternity", child.mother.id)}
          >
            {t("child.mother.open")}
          </button>
        )}
        <span className="spacer" />
        <button data-print onClick={() => void print()}>
          {t("child.print")}
        </button>
      </div>
      <Tabs
        name={t("child.title")}
        tabs={TABS}
        current={tab}
        onPick={setTab}
        label={(x) => t(`child.tab.${x}`)}
      />
      {tab === "growth" && <Growth child={child} onSaved={reload} />}
      {tab === "exams" && <Exams child={child} onSaved={reload} />}
      {tab === "vaccines" && <VaccinationCard patientId={childId} />}
      {tab === "birth" && <BirthCard child={child} onSaved={reload} />}
    </div>
  );
}

/** « Bébé de … » : le vrai prénom se pose une seule fois, quand la famille l'a déclaré. */
function Naming({
  childId,
  onSaved,
}: {
  childId: string;
  onSaved: () => Promise<void>;
}): ReactNode {
  return (
    <details className="card" data-naming>
      <summary>{t("child.name.title")}</summary>
      <p className="muted">{t("child.name.help")}</p>
      <RecordForm
        draftKey={`name:${childId}`}
        fields={[
          { key: "givenName", type: "line", required: true },
          { key: "familyName", type: "line", required: true },
        ]}
        initial={() => ({})}
        submit={t("child.name.save")}
        onSubmit={async (body) => {
          await api(`/api/patients/${childId}/newborn-name`, { method: "POST", body });
          await onSaved();
          return t("care.saved");
        }}
      />
    </details>
  );
}

function Growth({ child, onSaved }: { child: ChildFile; onSaved: () => Promise<void> }): ReactNode {
  const [voiding, setVoiding] = useState<string | null>(null);
  const birthDate = child.patient.birthDate;
  const path = `/api/patients/${child.patient.id}/child-health/visits`;
  const series = [
    { key: "weightG", at: child.birth?.weightG, indicator: "weight", unit: "kg", scale: 1000 },
    { key: "heightCm", at: child.birth?.lengthCm, indicator: "height", unit: "cm", scale: 1 },
    { key: "headCm", at: child.birth?.headCm, indicator: "head", unit: "cm", scale: 1 },
  ] as const;
  return (
    <>
      <div className="card" data-growth>
        <h3>{t("child.growth")}</h3>
        {child.curves.length === 0 && <Callout tone="warn">{t("child.noCurves")}</Callout>}
        {birthDate && (
          <div className="measures">
            {series.map((s) => {
              const seen = child.visits.filter((v) => !v.voidedAt && v[s.key] !== null);
              const points = [
                ...(s.at ? [{ x: 0, y: s.at / s.scale }] : []),
                ...seen.map((v) => ({
                  x: daysFrom(birthDate, v.visitedOn) / MONTH,
                  y: Number(v[s.key]) / s.scale,
                })),
              ];
              return points.length === 0 ? (
                <p key={s.key} className="muted">
                  {t(`care.${s.key}`)} : {t("care.empty")}
                </p>
              ) : (
                <MeasureChart
                  key={s.key}
                  title={t(`care.${s.key}`)}
                  points={points}
                  curve={child.curves
                    .filter((c) => c.indicator === s.indicator)
                    .map((c) => ({
                      x: c.ageDays / MONTH,
                      low: c.low,
                      median: c.median,
                      high: c.high,
                    }))}
                  xLabel={t("child.ageMonths")}
                  format={(v) =>
                    `${v.toLocaleString("fr-FR", { maximumFractionDigits: 3 })} ${s.unit}`
                  }
                />
              );
            })}
          </div>
        )}
        {child.curves[0] && (
          <p className="muted">{t("child.curvesFrom", { source: child.curves[0].source })}</p>
        )}
        <RecordTable
          rows={child.visits}
          fields={VISIT}
          onVoid={(id) => setVoiding(`/api/child-health/visits/${id}/void`)}
          {...(birthDate
            ? {
                extra: {
                  head: t("child.age"),
                  cell: (r) => ageText(daysFrom(birthDate, String(r.visitedOn))),
                },
              }
            : {})}
        />
      </div>
      <div className="card">
        <h3>{t("child.visit.add")}</h3>
        <RecordForm
          draftKey={`childvisit:${child.patient.id}`}
          fields={VISIT}
          initial={() => ({ visitedOn: todayLocal(), reason: "routine" })}
          submit={t("child.visit.save")}
          onSubmit={async (body) => {
            try {
              await api(path, { method: "POST", body });
            } catch (e) {
              const fields = warningsOf(e, "value_needs_confirmation", "fields");
              if (!fields) throw e;
              const what = fields.map((f) => t(`care.${f}`)).join(", ");
              if (!(await confirmAction(t("child.smaller", { what }), t("child.smaller.yes"))))
                return null;
              await api(path, { method: "POST", body: { ...body, confirm: true } });
            }
            await onSaved();
            return t("care.saved");
          }}
        />
      </div>
      <VoidDialog path={voiding} onClose={() => setVoiding(null)} onDone={onSaved} />
    </>
  );
}

/** Tous les examens, par famille : dernier résultat, et saisie de plusieurs résultats à la fois. */
function Exams({ child, onSaved }: { child: ChildFile; onSaved: () => Promise<void> }): ReactNode {
  const [category, setCategory] = useState<Category>(
    child.age && child.age.days <= 28 ? "birth" : "development",
  );
  const [draft, setDraft] = useDraft<Values>(`exams:${child.patient.id}`);
  const [doneOn, setDoneOn] = useState(todayLocal);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const [voiding, setVoiding] = useState<string | null>(null);
  const values = (draft ?? {}) as Record<string, string>;
  const picked = child.items.filter((i) => values[i.code]);
  const history = new Map<string, Result[]>();
  for (const r of child.results) history.set(r.itemCode, [r, ...(history.get(r.itemCode) ?? [])]);
  const save = async (): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      const results = picked.map((i) => ({
        itemCode: i.code,
        result: values[i.code],
        ...(values[`${i.code}/detail`]?.trim()
          ? { detail: values[`${i.code}/detail`]?.trim() }
          : {}),
      }));
      await api(`/api/patients/${child.patient.id}/child-health/results`, {
        method: "POST",
        body: { doneOn, results },
      });
      setDraft(null);
      setNotice(t("child.exams.saved", { n: results.length }));
      await onSaved();
    } catch (e) {
      setError(e);
    }
  };
  /** Rappel d'âge : seulement si un pédiatre a validé l'âge de cet examen. */
  const expected = (i: Item): ReactNode => {
    if (i.fromDays === null || !child.age) return null;
    const done = (history.get(i.code) ?? []).some(
      (r) => !r.voidedAt && ["normal", "acquired", "done"].includes(r.result),
    );
    if (done || child.age.days < i.fromDays) return null;
    const late = i.toDays !== null && child.age.days > i.toDays;
    return (
      <span className={late ? "flag abnormal" : "badge go"}>
        {t(late ? "child.exam.late" : "child.exam.now")}
      </span>
    );
  };
  return (
    <div className="card form" data-exams={category}>
      <Tabs
        name={t("child.tab.exams")}
        tabs={CATEGORIES}
        current={category}
        onPick={setCategory}
        label={(c) => t(`child.cat.${c}`)}
      />
      {child.items.every((i) => i.fromDays === null) && <Callout>{t("child.noAges")}</Callout>}
      <ul className="exams">
        {child.items
          .filter((i) => i.category === category && (i.active || history.has(i.code)))
          .map((i) => {
            const past = history.get(i.code) ?? [];
            const last = past.find((r) => !r.voidedAt);
            const name = label(i.labelFr, i.labelAr);
            return (
              <li key={i.code} data-item={i.code}>
                <div className="exam-name">
                  <strong>{name}</strong> {expected(i)}
                  <p className="muted">
                    {last ? (
                      <>
                        <span className={TO_WATCH.includes(last.result) ? "flag abnormal" : ""}>
                          {t(`child.res.${last.result}`)}
                        </span>{" "}
                        · {showDate(last.doneOn)} {last.detail && `· ${last.detail}`}
                      </>
                    ) : (
                      t("child.exam.never")
                    )}
                  </p>
                </div>
                {i.active && (
                  <div className="exam-entry">
                    <select
                      aria-label={name}
                      value={values[i.code] ?? ""}
                      onChange={(e) => setDraft({ ...values, [i.code]: e.target.value })}
                    >
                      <option value="">{t("child.exam.notDone")}</option>
                      {ANSWERS[i.category].map((a) => (
                        <option key={a} value={a}>
                          {t(`child.res.${a}`)}
                        </option>
                      ))}
                    </select>
                    {values[i.code] && (
                      <input
                        aria-label={t("child.exam.detail", { name })}
                        placeholder={t("child.exam.detailShort")}
                        value={values[`${i.code}/detail`] ?? ""}
                        onChange={(e) =>
                          setDraft({ ...values, [`${i.code}/detail`]: e.target.value })
                        }
                      />
                    )}
                  </div>
                )}
                {past.length > 0 && (
                  <details>
                    <summary>{t("child.exam.history", { n: past.length })}</summary>
                    <ul>
                      {past.map((r) => (
                        <li key={r.id} className={r.voidedAt ? "voided" : undefined}>
                          {showDate(r.doneOn)} · {t(`child.res.${r.result}`)}
                          {r.detail && ` · ${r.detail}`} · {r.recordedByName ?? "—"}{" "}
                          {r.voidedAt ? (
                            <span className="void-reason">
                              {t("care.voided", { why: r.voidReason ?? "" })}
                            </span>
                          ) : (
                            <button
                              className="ghost"
                              onClick={() => setVoiding(`/api/child-health/results/${r.id}/void`)}
                            >
                              {t("care.void")}
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            );
          })}
      </ul>
      <label className="narrow-form">
        {t("child.exams.date")}
        <input type="date" value={doneOn} onChange={(e) => setDoneOn(e.target.value)} />
      </label>
      <ErrorBox error={error} />
      <Notice>{notice}</Notice>
      <div className="actions">
        <Btn
          className="primary"
          why={picked.length === 0 ? t("child.exams.why") : !doneOn ? t("why.fields") : null}
          onClick={() => void save()}
        >
          {t("child.exams.save", { n: picked.length })}
        </Btn>
      </div>
      <VoidDialog path={voiding} onClose={() => setVoiding(null)} onDone={onSaved} />
    </div>
  );
}

function BirthCard({
  child,
  onSaved,
}: {
  child: ChildFile;
  onSaved: () => Promise<void>;
}): ReactNode {
  const [error, setError] = useState<unknown>(null);
  const b = child.birth;
  const link = async (motherId: string): Promise<void> => {
    setError(null);
    if (!(await confirmAction(t("child.mother.confirm"), t("child.mother.link")))) return;
    try {
      await api(`/api/patients/${child.patient.id}/mother`, { method: "POST", body: { motherId } });
      await onSaved();
    } catch (e) {
      setError(e);
    }
  };
  const row = (key: string, value: ReactNode): ReactNode => (
    <div>
      <dt>{t(key)}</dt>
      <dd>{value ?? "—"}</dd>
    </div>
  );
  return (
    <div className="card" data-birth>
      <h3>{t("child.tab.birth")}</h3>
      {b ? (
        <dl className="answers">
          {row("care.deliveredAt", showTime(b.bornAt))}
          {row("care.mode", t(`care.opt.${b.mode}`))}
          {row("care.weightG", b.weightG && `${b.weightG} g`)}
          {row("care.lengthCm", b.lengthCm && `${b.lengthCm} cm`)}
          {row("care.headCm", b.headCm && `${b.headCm} cm`)}
          {row("care.apgar1", b.apgar1)}
          {row("care.apgar5", b.apgar5)}
          {row("care.apgar10", b.apgar10)}
        </dl>
      ) : (
        <p className="muted">{t("child.bornElsewhere")}</p>
      )}
      {!child.mother && (
        <>
          <h3>{t("child.mother.link")}</h3>
          <ErrorBox error={error} />
          <PatientSearch label={t("child.mother.search")} onPick={(id) => void link(id)} />
        </>
      )}
    </div>
  );
}
