import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, ApiError, can, invalidFields, untilLoaded } from "../api.ts";
import { PatientSearch, duration, showBirth } from "../care.tsx";
import { DepartmentPicker, useDepartment } from "../department.tsx";
import { label, t } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import { Quote } from "../Quote.tsx";
import {
  Btn,
  Callout,
  Empty,
  ErrorBox,
  Notice,
  PageHead,
  PatientBand,
  ScrollTable,
  SearchBox,
  Skeleton,
  Split,
  Tabs,
  TextField,
  confirmAction,
  fdj,
  useDraft,
  useLiveFor,
  Deceased,
} from "../ui.tsx";
import { CorrectIdentity, ReminderChoice } from "./PatientIdentity.tsx";

export interface Patient {
  id: string;
  identifier: string;
  kind?: string;
  ageEstimated?: boolean;
  givenName: string | null;
  familyName: string | null;
  birthDate: string | null;
  sex: string | null;
  phone: string | null;
  reminderOptOut?: boolean;
  deceasedAt?: string | null;
}
interface Department {
  code: string;
  nameFr: string;
  nameAr: string;
}
interface Payer {
  code: string;
  nameFr: string;
  nameAr: string;
  patientShare: number;
}
interface Act {
  code: string;
  labelFr: string;
  labelAr: string;
  tariff: number;
}

/** Ouvre la carte imprimable (avec son QR) dans un nouvel onglet : l'agent imprime depuis le navigateur. */
async function printCard(ref: string): Promise<void> {
  const r = await api<{ html: string }>(`/api/patients/${ref}/card/print`);
  window.open(URL.createObjectURL(new Blob([r.html], { type: "text/html" })), "_blank");
}

const nameOf = (p: Patient): string =>
  [p.givenName, p.familyName].filter(Boolean).join(" ") || t("patient.unknown");

export function Reception(): ReactNode {
  const [tab, setTab] = useState<"admission" | "queue" | "quote">("admission");
  return (
    <section>
      <PageHead title={t("reception.title")} />
      <Tabs
        name={t("reception.title")}
        tabs={["admission", "queue", "quote"] as const}
        current={tab}
        onPick={setTab}
        label={(x) => t(`reception.tab.${x}`)}
      />
      {tab === "admission" && <Desk />}
      {tab === "queue" && <Waiting />}
      {tab === "quote" && <Quote />}
    </section>
  );
}

function Desk(): ReactNode {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Patient[] | null>(null);
  const [selected, setSelected] = useState<Patient | null>(null);
  const [draft, setDraft] = useDraft<NewPatientForm>("patient");
  const [creating, setCreating] = useState(draft !== null);
  const [unknown, setUnknown] = useState<UnknownPerson | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (q.trim().length < 2) {
      setResults(null);
      return;
    }
    const timer = setTimeout(() => {
      api<{ results: Patient[] }>(`/api/patients?q=${encodeURIComponent(q.trim())}`)
        .then((r) => {
          setResults(r.results);
          setError(null);
        })
        .catch(setError);
    }, 250);
    return () => clearTimeout(timer);
  }, [q]);

  const pick = (p: Patient): void => {
    setSelected(p);
    setCreating(false);
    setUnknown(null);
    setNotice("");
  };

  return (
    <>
      <ErrorBox error={error} />
      <Split
        picked={unknown ? "unknown" : creating ? "new" : (selected?.id ?? null)}
        list={
          <>
            <SearchBox
              aria-label={t("reception.search")}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <button
              className={creating ? "" : "primary"}
              onClick={() => {
                setCreating(true);
                setUnknown(null);
                setNotice("");
              }}
            >
              <Icon name="plus" size={18} />
              {t("patient.create")}
            </button>
            <button
              onClick={() => {
                setUnknown({ sex: "", age: "", note: "" });
                setNotice("");
              }}
              data-unknown-patient
            >
              {t("reception.unknown")}
            </button>
            {results?.length === 0 && (
              <Empty icon="search">{t("reception.noMatch", { q: q.trim() })}</Empty>
            )}
            {results === null && <p className="muted">{t("reception.searchHint")}</p>}
            <ul className="list">
              {results?.map((p) => (
                <li key={p.id}>
                  <button
                    className={!creating && selected?.id === p.id ? "row active" : "row"}
                    onClick={() => pick(p)}
                  >
                    <span className="row-top">
                      <strong>{nameOf(p)}</strong>
                      <span className="code">{p.identifier}</span>
                    </span>
                    <Deceased at={p.deceasedAt} />
                    {p.kind === "provisional" && (
                      <span className="flag abnormal">{t("patient.unconfirmed")}</span>
                    )}
                    <span className="muted">
                      {[p.birthDate && showBirth(p), p.phone].filter(Boolean).join(" · ")}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        }
      >
        {unknown ? (
          <NewUnknown
            value={unknown}
            onChange={setUnknown}
            onCreated={pick}
            onCancel={() => setUnknown(null)}
          />
        ) : creating ? (
          <NewPatient
            draft={draft}
            onDraft={setDraft}
            onCreated={pick}
            onCancel={() => {
              setDraft(null);
              setCreating(false);
            }}
          />
        ) : selected ? (
          <Admission
            key={selected.id}
            patient={selected}
            notice={notice}
            onDone={setNotice}
            onChanged={(p) => {
              setSelected(p);
              setResults((list) => list?.map((x) => (x.id === p.id ? p : x)) ?? null);
            }}
            onLinked={(p) => {
              setSelected(p);
              setNotice(t("reception.linked", { id: p.identifier }));
            }}
          />
        ) : (
          <Empty icon="reception" big>
            {t("reception.empty")}
          </Empty>
        )}
      </Split>
    </>
  );
}

/* ------------------------------------------------------------------ patient non identifié */

export interface UnknownPerson {
  sex: string;
  age: string;
  note: string;
}
/** Corps envoyé à l'API ; null si l'âge saisi n'est pas un nombre d'années possible. */
export function unknownBody(v: UnknownPerson): Record<string, unknown> | null {
  const age = ageOf(v.age);
  if (age === null) return null;
  return {
    ...(v.sex ? { sex: v.sex } : {}),
    ...(age === undefined ? {} : { estimatedAge: age }),
    ...(v.note.trim() ? { note: v.note.trim() } : {}),
  };
}
/** Âge estimé : un entier de 0 à 120 ; vide : undefined ; illisible : null. */
const ageOf = (raw: string): number | null | undefined => {
  if (!raw.trim()) return undefined;
  const n = Number(raw.trim());
  return Number.isInteger(n) && n >= 0 && n <= 120 ? n : null;
};

export function UnknownFields({
  value,
  onChange,
}: {
  value: UnknownPerson;
  onChange: (v: UnknownPerson) => void;
}): ReactNode {
  return (
    <div className="fields" data-unknown-fields>
      <label>
        {t("reception.sex")}
        <select value={value.sex} onChange={(e) => onChange({ ...value, sex: e.target.value })}>
          <option value="">{t("forms.unanswered")}</option>
          <option value="female">{t("reception.sex.female")}</option>
          <option value="male">{t("reception.sex.male")}</option>
        </select>
      </label>
      <TextField
        label={t("reception.estimatedAge")}
        name="unknownAge"
        inputMode="numeric"
        value={value.age}
        error={ageOf(value.age) === null ? t("why.age") : undefined}
        onValue={(age) => onChange({ ...value, age })}
      />
      <label className="full">
        {t("reception.unknown.note")}
        <input
          name="unknownNote"
          maxLength={300}
          value={value.note}
          onChange={(e) => onChange({ ...value, note: e.target.value })}
        />
      </label>
    </div>
  );
}

function NewUnknown({
  value,
  onChange,
  onCreated,
  onCancel,
}: {
  value: UnknownPerson;
  onChange: (v: UnknownPerson) => void;
  onCreated: (p: Patient) => void;
  onCancel: () => void;
}): ReactNode {
  const [error, setError] = useState<unknown>(null);
  const body = unknownBody(value);
  const save = async (): Promise<void> => {
    setError(null);
    try {
      onCreated(await api<Patient>("/api/patients/provisional", { method: "POST", body }));
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="form">
      <h2>{t("reception.unknown")}</h2>
      <p className="muted">{t("reception.unknown.help")}</p>
      <UnknownFields value={value} onChange={onChange} />
      <ErrorBox error={error} />
      <div className="actions">
        <Btn
          className="primary"
          why={body ? null : t("why.age")}
          onClick={() => void save()}
          data-save-unknown
        >
          {t("reception.unknown.save")}
        </Btn>
        <button onClick={onCancel}>{t("common.cancel")}</button>
      </div>
    </div>
  );
}

/** Rattachement d'un dossier provisoire au vrai dossier : les deux identités côte à côte, puis confirmation. */
function LinkIdentity({
  patient,
  onLinked,
}: {
  patient: Patient;
  onLinked: (p: Patient) => void;
}): ReactNode {
  const [real, setReal] = useState<Patient | null>(null);
  const [error, setError] = useState<unknown>(null);
  const pick = async (id: string): Promise<void> => {
    setError(null);
    try {
      setReal(await api<Patient>(`/api/patients/${id}`));
    } catch (e) {
      setError(e);
    }
  };
  const link = async (): Promise<void> => {
    if (!real) return;
    const ok = await confirmAction(
      t("reception.link.confirm", { from: patient.identifier, to: nameOf(real) }),
      t("reception.link.save"),
    );
    if (!ok) return;
    setError(null);
    try {
      onLinked(
        await api<Patient>(`/api/patients/${patient.identifier}/link`, {
          method: "POST",
          body: { patientId: real.id },
        }),
      );
    } catch (e) {
      setError(e);
    }
  };
  const facts: [string, (p: Patient) => string][] = [
    ["reception.familyName", nameOf],
    ["reception.sex", (p) => (p.sex ? t(`reception.sex.${p.sex}`) : "—")],
    ["reception.birthDate", showBirth],
    ["reception.phone", (p) => p.phone ?? "—"],
  ];
  return (
    <details className="card" data-link-identity>
      <summary>{t("reception.link")}</summary>
      <p className="muted">{t("reception.link.help")}</p>
      {!real && <PatientSearch label={t("reception.search")} onPick={(id) => void pick(id)} />}
      {real && (
        <>
          <ScrollTable>
            <table className="table">
              <thead>
                <tr>
                  <th>{t("patient.identifier")}</th>
                  <th>{patient.identifier}</th>
                  <th>{real.identifier}</th>
                </tr>
              </thead>
              <tbody>
                {facts.map(([key, value]) => (
                  <tr key={key}>
                    <th scope="row">{t(key)}</th>
                    <td>{value(patient)}</td>
                    <td>{value(real)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
          <div className="actions">
            <Btn
              className="primary"
              why={real.kind === "provisional" ? t("why.linkReal") : null}
              onClick={() => void link()}
              data-link
            >
              {t("reception.link.save")}
            </Btn>
            <button onClick={() => setReal(null)}>{t("agenda.changePatient")}</button>
          </div>
        </>
      )}
      <ErrorBox error={error} />
    </details>
  );
}

/* ------------------------------------------------------------------ file d'attente */

interface Waiting {
  id: string;
  ticket: string;
  status: string;
  priority: number;
  waitingMinutes: number;
  settled?: boolean;
  patient?: { name: string; identifier: string; deceasedAt?: string | null };
}

/** File d'un service : appeler le suivant, noter un départ, ouvrir l'écran d'appel de la salle d'attente. */
function Waiting(): ReactNode {
  const department = useDepartment("consultation", "CONS");
  const [error, setError] = useState<unknown>(null);
  const live = useLiveFor(
    useCallback(
      async () =>
        (
          await api<{ queue: Waiting[] }>(
            `/api/queue?department=${encodeURIComponent(department.code)}`,
          )
        ).queue,
      [department.code],
    ),
    5000,
  );
  const move = async (e: Waiting, action: "call" | "left"): Promise<void> => {
    setError(null);
    if (
      action === "left" &&
      !(await confirmAction(
        t("queue.left.confirm", { name: e.patient?.name ?? e.ticket }),
        t("queue.left"),
      ))
    )
      return;
    try {
      await api(`/api/queue/${e.id}/${action}`, { method: "POST" });
      await live.reload();
    } catch (err) {
      setError(err);
    }
  };
  return (
    <div className="stack" data-queue>
      <div className="agenda-bar">
        <DepartmentPicker
          value={department.code}
          list={department.list}
          onChange={department.choose}
        />
        <button
          onClick={() =>
            window.open(`/?affichage=${encodeURIComponent(department.code)}`, "_blank")
          }
          data-open-display
        >
          {t("queue.display")}
        </button>
      </div>
      <ErrorBox error={error ?? live.error ?? department.error} />
      {!live.data && !live.error && <Skeleton />}
      {live.data?.length === 0 && <Empty icon="reception">{t("queue.empty")}</Empty>}
      <ul className="list">
        {live.data?.map((e) => (
          <li key={e.id} className="request" data-queue-ticket={e.ticket}>
            <span className="row-top">
              <strong>{e.patient?.name}</strong>
              <span className="code">{e.ticket}</span>
            </span>
            <span className="row-flags">
              <span className="badge">{t(`queue.status.${e.status}`)}</span>
              <span className="muted">
                {t("doctor.waiting", { time: duration(e.waitingMinutes) })}
              </span>
              {e.settled === false && <span className="badge unpaid">{t("doctor.unpaid")}</span>}
            </span>
            {can("queue:manage") && (
              <span className="actions">
                {e.status === "waiting" && (
                  <button className="primary" onClick={() => void move(e, "call")}>
                    {t("doctor.call")}
                  </button>
                )}
                {e.status !== "in_consultation" && (
                  <button className="quiet-danger" onClick={() => void move(e, "left")}>
                    {t("queue.left")}
                  </button>
                )}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------ nouveau patient */

export interface NewPatientForm {
  givenName: string;
  familyName: string;
  sex: string;
  birthDate: string;
  /** Âge estimé, quand la date de naissance n'est pas connue ; null : la date est demandée. */
  age: string | null;
  phone: string;
}
const BLANK: NewPatientForm = {
  givenName: "",
  familyName: "",
  sex: "female",
  birthDate: "",
  age: null,
  phone: "",
};

export function NewPatient({
  draft,
  onDraft,
  onCreated,
  onCancel,
}: {
  draft: NewPatientForm | null;
  onDraft: (f: NewPatientForm | null) => void;
  onCreated: (p: Patient) => void;
  onCancel: () => void;
}): ReactNode {
  const form = draft ?? BLANK;
  const [error, setError] = useState<unknown>(null);
  const [missing, setMissing] = useState<Record<string, string>>({});
  const [candidates, setCandidates] = useState<{ patient: Patient }[]>([]);
  const set = (patch: Partial<NewPatientForm>): void => {
    onDraft({ ...form, ...patch });
    setMissing((m) => Object.fromEntries(Object.entries(m).filter(([k]) => !(k in patch))));
    setCandidates([]);
  };

  const submit = async (e: FormEvent | null, confirm = false): Promise<void> => {
    e?.preventDefault();
    setError(null);
    const empty = (
      ["givenName", "familyName", form.age === null ? "birthDate" : "age"] as const
    ).filter((k) => !form[k]?.trim());
    const age = ageOf(form.age ?? "");
    setMissing({
      ...(age === null ? { age: t("why.age") } : {}),
      ...Object.fromEntries(empty.map((k) => [k, t("error.required")])),
    });
    if (empty[0]) {
      document.querySelector<HTMLElement>(`[name="${empty[0]}"]`)?.focus();
      return;
    }
    if (age === null) return;
    try {
      const p = await api<Patient>("/api/patients", {
        method: "POST",
        body: {
          givenName: form.givenName,
          familyName: form.familyName,
          sex: form.sex,
          ...(form.age === null ? { birthDate: form.birthDate } : { estimatedAge: age }),
          phone: form.phone.trim() || undefined,
          ...(confirm ? { confirmNotDuplicate: true } : {}),
        },
      });
      setCandidates([]);
      onDraft(null);
      onCreated(p);
    } catch (err) {
      if (err instanceof ApiError && err.code === "possible_duplicates") {
        setCandidates((err.details as { candidates: { patient: Patient }[] }).candidates);
      } else {
        setError(err);
        setMissing(invalidFields(err));
      }
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="form" noValidate>
      <h2>{t("patient.create")}</h2>
      <div className="fields">
        <TextField
          label={t("reception.givenName")}
          name="givenName"
          autoFocus
          autoComplete="off"
          value={form.givenName}
          error={missing.givenName}
          onValue={(givenName) => set({ givenName })}
        />
        <TextField
          label={t("reception.familyName")}
          name="familyName"
          autoComplete="off"
          value={form.familyName}
          error={missing.familyName}
          onValue={(familyName) => set({ familyName })}
        />
        <label>
          {t("reception.sex")}
          <select value={form.sex} onChange={(e) => set({ sex: e.target.value })}>
            <option value="female">{t("reception.sex.female")}</option>
            <option value="male">{t("reception.sex.male")}</option>
          </select>
        </label>
        {form.age === null ? (
          <TextField
            label={t("reception.birthDate")}
            name="birthDate"
            type="date"
            value={form.birthDate}
            error={missing.birthDate}
            onValue={(birthDate) => set({ birthDate })}
          />
        ) : (
          <TextField
            label={t("reception.estimatedAge")}
            name="age"
            inputMode="numeric"
            value={form.age}
            error={missing.age}
            onValue={(age) => set({ age })}
          />
        )}
        <label className="checks">
          <input
            type="checkbox"
            checked={form.age !== null}
            onChange={(e) => set({ age: e.target.checked ? "" : null })}
            data-age-only
          />
          {t("reception.ageOnly")}
        </label>
        <TextField
          label={t("reception.phone")}
          name="phone"
          type="tel"
          autoComplete="off"
          value={form.phone}
          error={missing.phone}
          onValue={(phone) => set({ phone })}
        />
      </div>
      <ErrorBox error={error} />
      {candidates.length > 0 && (
        <div role="alert" className="warn">
          <p>
            <strong>{t("reception.duplicates")}</strong>
          </p>
          <ul className="list">
            {candidates.map((c) => (
              <li key={c.patient.id}>
                <button
                  type="button"
                  className="row"
                  onClick={() => {
                    onDraft(null);
                    onCreated(c.patient);
                  }}
                >
                  <span className="row-top">
                    <strong>{nameOf(c.patient)}</strong>
                    <span className="code">{c.patient.identifier}</span>
                  </span>
                  <span className="muted">
                    {showBirth(c.patient)} · {t("reception.sameOne")}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <button type="button" onClick={() => void submit(null, true)}>
            {t("reception.notSame")}
          </button>
        </div>
      )}
      <div className="actions">
        <button className="primary" type="submit">
          {t("common.save")}
        </button>
        <button type="button" onClick={onCancel}>
          {t("common.cancel")}
        </button>
      </div>
    </form>
  );
}

function Admission({
  patient,
  notice,
  onDone,
  onChanged,
  onLinked,
}: {
  patient: Patient;
  notice: string;
  onDone: (m: string) => void;
  onChanged: (p: Patient) => void;
  onLinked: (p: Patient) => void;
}): ReactNode {
  const [departments, setDepartments] = useState<Department[]>([]);
  const [payers, setPayers] = useState<Payer[]>([]);
  const [acts, setActs] = useState<Act[]>([]);
  // Une personne que l'on ne peut pas identifier arrive presque toujours aux urgences.
  const [dept, setDept] = useState(patient.kind === "provisional" ? "URG" : "CONS");
  const [payer, setPayer] = useState("");
  const [act, setAct] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [owes, setOwes] = useState(false);

  // Simple information : si elle manque, l'admission continue.
  useEffect(() => {
    let stale = false;
    setOwes(false);
    const stop = untilLoaded(() =>
      api<{ pending: boolean }>(`/api/billing/patients/${patient.id}/debt`).then((r) => {
        if (!stale) setOwes(r.pending);
      }),
    );
    return () => {
      stale = true;
      stop();
    };
  }, [patient.id]);
  // Une réponse tardive (ancien service, premier affichage) ne remplace jamais ce qui a été choisi depuis : le montant en dépend.
  useEffect(() => {
    return untilLoaded(
      () =>
        Promise.all([
          api<Department[]>("/api/catalog/departments"),
          api<Payer[]>("/api/catalog/payers"),
        ]).then(([d, p]) => {
          setDepartments(d);
          setPayers(p);
          setPayer(p[0]?.code ?? "");
        }),
      setError,
    );
  }, []);
  useEffect(() => {
    let stale = false;
    setActs([]);
    setAct("");
    const stop = untilLoaded(
      () =>
        api<Act[]>(`/api/catalog/acts?department=${dept}&category=consultation`).then((a) => {
          if (stale) return;
          setActs(a);
          setAct(a[0]?.code ?? "");
        }),
      setError,
    );
    return () => {
      stale = true;
      stop();
    };
  }, [dept]);

  const admit = async (): Promise<void> => {
    setError(null);
    try {
      const r = await api<{ invoice: { number: string; patientAmount: number } }>(
        "/api/admissions",
        {
          method: "POST",
          body: { patientId: patient.id, departmentCode: dept, payerCode: payer, actCode: act },
        },
      );
      onDone(
        t("reception.admitted", { number: r.invoice.number, amount: r.invoice.patientAmount }),
      );
    } catch (err) {
      setError(err);
    }
  };

  return (
    <div className="form">
      <PatientBand
        name={nameOf(patient)}
        id={patient.identifier}
        meta={[patient.birthDate && showBirth(patient), patient.phone].filter(Boolean).join(" · ")}
        deceasedAt={patient.deceasedAt}
      />
      {patient.deceasedAt && <Callout tone="warn">{t("patient.deceased.help")}</Callout>}
      <Notice keep>{notice}</Notice>
      {owes && (
        <div data-owes>
          <Callout tone="warn">{t("reception.owes")}</Callout>
        </div>
      )}
      {patient.kind === "provisional" && (
        <>
          <Callout tone="warn">{t("reception.unconfirmed")}</Callout>
          {can("patient:link-provisional") && (
            <LinkIdentity patient={patient} onLinked={onLinked} />
          )}
        </>
      )}
      <h3>{t("reception.newAdmission")}</h3>
      <div className="fields">
        <label>
          {t("reception.department")}
          <select value={dept} onChange={(e) => setDept(e.target.value)}>
            {departments.map((d) => (
              <option key={d.code} value={d.code}>
                {label(d.nameFr, d.nameAr)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("reception.payer")}
          <select value={payer} onChange={(e) => setPayer(e.target.value)}>
            {payers.map((p) => (
              <option key={p.code} value={p.code}>
                {label(p.nameFr, p.nameAr)}
              </option>
            ))}
          </select>
        </label>
        <label className="full">
          {t("reception.act")}
          <select value={act} onChange={(e) => setAct(e.target.value)}>
            {acts.map((a) => (
              <option key={a.code} value={a.code}>
                {label(a.labelFr, a.labelAr)} · {fdj(a.tariff)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <ErrorBox error={error} />
      <div className="actions">
        <Btn
          className="primary"
          why={patient.deceasedAt ? t("why.deceased") : !act || !payer ? t("why.fields") : null}
          onClick={() => void admit()}
        >
          {t("reception.admit")}
        </Btn>
        <button data-print-card onClick={() => void printCard(patient.id).catch(setError)}>
          <Icon name="print" size={18} />
          {t("reception.printCard")}
        </button>
      </div>
      <ReminderChoice patient={patient} onChanged={onChanged} />
      {patient.kind !== "provisional" && (
        <CorrectIdentity key={patient.id} patient={patient} onChanged={onChanged} />
      )}
    </div>
  );
}
