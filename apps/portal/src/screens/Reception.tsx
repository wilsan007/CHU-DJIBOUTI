import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, ApiError, invalidFields } from "../api.ts";
import { label, t } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import {
  Btn,
  Empty,
  ErrorBox,
  Notice,
  PageHead,
  PatientBand,
  SearchBox,
  Split,
  TextField,
  fdj,
  useDraft,
} from "../ui.tsx";

interface Patient {
  id: string;
  identifier: string;
  givenName: string | null;
  familyName: string | null;
  birthDate: string | null;
  sex: string | null;
  phone: string | null;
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

const nameOf = (p: Patient): string => [p.givenName, p.familyName].filter(Boolean).join(" ");

export function Reception(): ReactNode {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Patient[] | null>(null);
  const [selected, setSelected] = useState<Patient | null>(null);
  const [draft, setDraft] = useDraft<NewPatientForm>("patient");
  const [creating, setCreating] = useState(draft !== null);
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
    setNotice("");
  };

  return (
    <section>
      <PageHead title={t("reception.title")} />
      <ErrorBox error={error} />
      <Split
        picked={creating ? "new" : (selected?.id ?? null)}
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
                setNotice("");
              }}
            >
              <Icon name="plus" size={18} />
              {t("patient.create")}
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
                    <span className="muted">
                      {[p.birthDate, p.phone].filter(Boolean).join(" · ")}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        }
      >
        {creating ? (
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
          <Admission key={selected.id} patient={selected} notice={notice} onDone={setNotice} />
        ) : (
          <Empty icon="reception" big>
            {t("reception.empty")}
          </Empty>
        )}
      </Split>
    </section>
  );
}

interface NewPatientForm {
  givenName: string;
  familyName: string;
  sex: string;
  birthDate: string;
  phone: string;
}
const BLANK: NewPatientForm = {
  givenName: "",
  familyName: "",
  sex: "female",
  birthDate: "",
  phone: "",
};

function NewPatient({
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
    const empty = (["givenName", "familyName", "birthDate"] as const).filter(
      (k) => !form[k].trim(),
    );
    setMissing(Object.fromEntries(empty.map((k) => [k, t("error.required")])));
    if (empty[0]) {
      document.querySelector<HTMLElement>(`[name="${empty[0]}"]`)?.focus();
      return;
    }
    try {
      const p = await api<Patient>("/api/patients", {
        method: "POST",
        body: {
          ...form,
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
        <TextField
          label={t("reception.birthDate")}
          name="birthDate"
          type="date"
          value={form.birthDate}
          error={missing.birthDate}
          onValue={(birthDate) => set({ birthDate })}
        />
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
                    {c.patient.birthDate} · {t("reception.sameOne")}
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
}: {
  patient: Patient;
  notice: string;
  onDone: (m: string) => void;
}): ReactNode {
  const [departments, setDepartments] = useState<Department[]>([]);
  const [payers, setPayers] = useState<Payer[]>([]);
  const [acts, setActs] = useState<Act[]>([]);
  const [dept, setDept] = useState("CONS");
  const [payer, setPayer] = useState("");
  const [act, setAct] = useState("");
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    void Promise.all([
      api<Department[]>("/api/catalog/departments"),
      api<Payer[]>("/api/catalog/payers"),
    ])
      .then(([d, p]) => {
        setDepartments(d);
        setPayers(p);
        setPayer(p[0]?.code ?? "");
      })
      .catch(setError);
  }, []);
  useEffect(() => {
    api<Act[]>(`/api/catalog/acts?department=${dept}&category=consultation`)
      .then((a) => {
        setActs(a);
        setAct(a[0]?.code ?? "");
      })
      .catch(setError);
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
        meta={[patient.birthDate, patient.phone].filter(Boolean).join(" · ")}
      />
      <Notice keep>{notice}</Notice>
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
          why={!act || !payer ? t("why.fields") : null}
          onClick={() => void admit()}
        >
          {t("reception.admit")}
        </Btn>
        <button data-print-card onClick={() => void printCard(patient.id).catch(setError)}>
          <Icon name="print" size={18} />
          {t("reception.printCard")}
        </button>
      </div>
    </div>
  );
}
