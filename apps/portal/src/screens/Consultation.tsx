import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { usualText, type AppliedLimit } from "../ages.ts";
import { api, ApiError, can, untilLoaded } from "../api.ts";
import { Attachments, PatientDocuments, ReportDialog, type Attachment } from "../Documents.tsx";
import { label, t } from "../i18n.ts";
import { NewPrescription, PatientPrescriptions } from "../Prescriptions.tsx";
import { SpecialtyForms } from "../SpecialtyForms.tsx";
import { Btn, ErrorBox, Notice, SearchBox, Skeleton, confirmAction, useDraft } from "../ui.tsx";

interface Vital {
  kind: string;
  value: number;
  unit: string;
  confirmedUnusual: boolean;
}
interface Diagnosis {
  code: string;
  labelFr: string;
  labelAr: string;
  primary: boolean;
}
interface Consultation {
  id: string;
  status: "draft" | "closed";
  reason: string;
  exam: string;
  notes: string;
  version: number;
  vitals?: Vital[];
  diagnoses?: Diagnosis[];
  attachments?: Attachment[];
}
interface Template {
  id: number;
  name: string;
  specialty: string;
}

export const VITALS = [
  "weight",
  "height",
  "systolic",
  "diastolic",
  "temperature",
  "pulse",
  "spo2",
] as const;

/** La consultation du passage, et les documents déjà au dossier du patient. */
export function ConsultationPanel(props: Parameters<typeof CurrentConsultation>[0]): ReactNode {
  return (
    <>
      <PatientDocuments key={props.patientId} patientId={props.patientId} />
      <CurrentConsultation {...props} />
    </>
  );
}

function CurrentConsultation({
  patientId,
  encounterId,
  departmentCode,
  settled = true,
  startIn,
}: {
  patientId: string;
  encounterId: string;
  /** Service de l'admission : filtre les modèles de consultation (ceux du service et les modèles communs). */
  departmentCode?: string | undefined;
  /** Admission payée à la caisse : sinon la consultation ne peut pas commencer. */
  settled?: boolean;
  /** Bande du patient, où se pose « Commencer la consultation » ; absent : à sa place dans le dossier. */
  startIn?: HTMLElement | null | undefined;
}): ReactNode {
  const [consultation, setConsultation] = useState<Consultation | null | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const [draft, setDraft] = useDraft<TextDraft>(`texts:${encounterId}`);
  const [formsUnsaved, setFormsUnsaved] = useState(false);
  const [report, setReport] = useState(false);
  const [unsigned, setUnsigned] = useState(false);
  const [signatures, setSignatures] = useState(0);

  const read = useCallback(async () => {
    // Réponse vide (204) : aucune consultation commencée pour cette admission.
    setConsultation(
      (await api<Consultation | null>(`/api/encounters/${encounterId}/consultation`)) ?? null,
    );
    setError(null);
  }, [encounterId]);
  const load = useCallback(() => read().catch(setError), [read]);
  useEffect(() => {
    setConsultation(undefined);
    setNotice("");
    return untilLoaded(read, setError);
  }, [read]);

  if (consultation === undefined) return error ? <ErrorBox error={error} /> : <Skeleton rows={3} />;
  if (consultation === null)
    return (
      <StartConsultation
        patientId={patientId}
        encounterId={encounterId}
        departmentCode={departmentCode}
        settled={settled}
        startIn={startIn}
        onStarted={load}
      />
    );

  const closed = consultation.status === "closed";
  return (
    <div className="block form" data-consultation={consultation.id}>
      <h3>{t("consult.title")}</h3>
      <ErrorBox error={error} />
      <Notice keep={closed}>{closed ? t("consult.closed") : notice}</Notice>
      {closed && (
        <div className="actions">
          <button className="primary" onClick={() => setReport(true)} data-open-report>
            {t("doc.openReport")}
          </button>
        </div>
      )}
      {report && <ReportDialog consultationId={consultation.id} onClose={() => setReport(false)} />}
      <Texts
        consultation={consultation}
        disabled={closed}
        draft={closed ? null : draft}
        onDraft={setDraft}
        onSaved={(current, message) => {
          setConsultation({ ...consultation, ...current });
          setNotice(message);
        }}
      />
      <Vitals consultation={consultation} disabled={closed} onChanged={load} />
      <SpecialtyForms
        key={consultation.status}
        path={`/api/consultations/${consultation.id}`}
        onUnsaved={setFormsUnsaved}
      />
      <Diagnoses consultation={consultation} disabled={closed} onChanged={load} />
      <Attachments
        consultationId={consultation.id}
        files={consultation.attachments ?? []}
        onChanged={load}
      />
      {!closed && can("prescription:write") && (
        <NewPrescription
          patientId={patientId}
          consultationId={consultation.id}
          onSigned={() => setSignatures((n) => n + 1)}
          onUnsigned={setUnsigned}
        />
      )}
      <PatientPrescriptions
        patientId={patientId}
        consultationId={closed ? null : consultation.id}
        version={signatures}
      />
      {!closed && (
        <CloseButton
          consultationId={consultation.id}
          why={
            (consultation.diagnoses ?? []).length === 0
              ? t("why.diagnosis")
              : draft
                ? t("why.unsaved")
                : formsUnsaved
                  ? t("why.formUnsaved")
                  : unsigned
                    ? t("why.rxUnsigned")
                    : null
          }
          onClosed={() => {
            setNotice(t("consult.close.done"));
            void load();
          }}
        />
      )}
    </div>
  );
}

function StartConsultation({
  patientId,
  encounterId,
  departmentCode,
  settled,
  startIn,
  onStarted,
}: {
  patientId: string;
  encounterId: string;
  departmentCode?: string | undefined;
  settled: boolean;
  startIn: HTMLElement | null | undefined;
  onStarted: () => Promise<void>;
}): ReactNode {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [templateId, setTemplateId] = useState("");
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    const filter = departmentCode ? `?department=${encodeURIComponent(departmentCode)}` : "";
    return untilLoaded(
      () =>
        api<{ templates: Template[] }>(`/api/clinical/templates${filter}`).then((r) =>
          setTemplates(r.templates),
        ),
      (e) => e !== null && setTemplates([]),
    );
  }, [departmentCode]);
  const start = async (): Promise<void> => {
    setError(null);
    try {
      await api("/api/consultations", {
        method: "POST",
        body: { patientId, encounterId, ...(templateId ? { templateId: Number(templateId) } : {}) },
      });
      await onStarted();
    } catch (e) {
      setError(e);
    }
  };
  const fields = (
    <>
      {templates.length > 0 && (
        <label>
          <span className={startIn ? "visually-hidden" : undefined}>{t("consult.template")}</span>
          <select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
            <option value="">{t("consult.none")}</option>
            {templates.map((x) => (
              <option key={x.id} value={x.id}>
                {x.specialty} · {x.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <ErrorBox error={error} />
      <Btn className="primary" why={settled ? null : t("why.unpaid")} onClick={() => void start()}>
        {t("consult.start")}
      </Btn>
    </>
  );
  if (startIn) return createPortal(fields, startIn);
  return (
    <div className="block form">
      <h3>{t("consult.title")}</h3>
      {fields}
    </div>
  );
}

interface TextFields {
  reason: string;
  exam: string;
  notes: string;
}
/** Texte tapé mais pas encore enregistré, avec la version sur laquelle il s'appuie (contrôle des conflits). */
interface TextDraft extends TextFields {
  base: number;
}
interface Conflict {
  current: TextFields & { version: number };
}

function Texts({
  consultation,
  disabled,
  draft,
  onDraft,
  onSaved,
}: {
  consultation: Consultation;
  disabled: boolean;
  draft: TextDraft | null;
  onDraft: (d: TextDraft | null) => void;
  onSaved: (current: TextFields & { version: number }, message: string) => void;
}): ReactNode {
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [error, setError] = useState<unknown>(null);
  const latest = useRef(draft);
  latest.current = draft;
  const fields: TextFields = {
    reason: (draft ?? consultation).reason,
    exam: (draft ?? consultation).exam,
    notes: (draft ?? consultation).notes,
  };

  const save = async (expectedVersion: number): Promise<void> => {
    setError(null);
    const sent = draft;
    try {
      const saved = await api<Consultation>(`/api/consultations/${consultation.id}`, {
        method: "PUT",
        body: { expectedVersion, ...fields },
      });
      setConflict(null);
      // Frappes arrivées pendant l'enregistrement : elles restent, à enregistrer sur la nouvelle version.
      const now = latest.current;
      onDraft(now && now !== sent ? { ...now, base: saved.version } : null);
      onSaved(
        { ...fields, version: saved.version },
        t("consult.saved", { version: saved.version }),
      );
    } catch (e) {
      if (e instanceof ApiError && e.code === "edit_conflict") setConflict(e.details as Conflict);
      else setError(e);
    }
  };

  return (
    <div className="stack">
      <div className="texts">
        {(["reason", "exam", "notes"] as const).map((k) => (
          <label key={k} className={k === "notes" ? "full" : undefined}>
            {t(`consult.${k}`)}
            <textarea
              rows={4}
              disabled={disabled}
              value={fields[k]}
              onChange={(e) =>
                onDraft({
                  ...fields,
                  [k]: e.target.value,
                  base: draft?.base ?? consultation.version,
                })
              }
            />
          </label>
        ))}
      </div>
      <ErrorBox error={error} />
      {conflict && (
        <div role="alert" className="warn">
          <p>{t("consult.conflict")}</p>
          <p className="muted">
            {t("consult.conflict.current")} (v{conflict.current.version}) :{" "}
            {conflict.current.reason} / {conflict.current.exam} / {conflict.current.notes}
          </p>
          <div className="actions">
            <button onClick={() => void save(conflict.current.version)}>
              {t("consult.conflict.mine")}
            </button>
            <button
              onClick={() => {
                const { reason, exam, notes, version } = conflict.current;
                onDraft(null);
                setConflict(null);
                onSaved({ reason, exam, notes, version }, "");
              }}
            >
              {t("consult.conflict.theirs")}
            </button>
          </div>
        </div>
      )}
      {!disabled && (
        <div className="actions">
          <button
            className={draft ? "primary" : ""}
            onClick={() => void save(draft?.base ?? consultation.version)}
          >
            {t("consult.save")}
          </button>
          {draft && <span className="unsaved">{t("consult.unsaved")}</span>}
        </div>
      )}
    </div>
  );
}

function Vitals({
  consultation,
  disabled,
  onChanged,
}: {
  consultation: Consultation;
  disabled: boolean;
  onChanged: () => Promise<void>;
}): ReactNode {
  const [kind, setKind] = useState<string>(VITALS[0]);
  const [value, setValue] = useState("");
  const [needsConfirm, setNeedsConfirm] = useState(false);
  const [usual, setUsual] = useState("");
  const [error, setError] = useState<unknown>(null);

  const add = async (confirm: boolean): Promise<void> => {
    setError(null);
    try {
      await api(`/api/consultations/${consultation.id}/vitals`, {
        method: "POST",
        body: { kind, value: Number(value), ...(confirm ? { confirm: true } : {}) },
      });
      setValue("");
      setNeedsConfirm(false);
      await onChanged();
    } catch (e) {
      if (e instanceof ApiError && e.code === "value_needs_confirmation") {
        const limits = (e.details as { limits?: AppliedLimit } | undefined)?.limits;
        setUsual(limits ? usualText(limits) : "");
        setNeedsConfirm(true);
      } else setError(e);
    }
  };

  return (
    <div className="stack">
      <h4>{t("consult.vitals")}</h4>
      <ul className="readouts" data-vitals>
        {(consultation.vitals ?? []).map((v, i) => (
          <li key={i}>
            <span>{t(`consult.vital.${v.kind}`)}</span>{" "}
            <strong className="reading">{v.value}</strong>{" "}
            {v.confirmedUnusual && (
              <span className="flag abnormal">{t("consult.vital.unusual")}</span>
            )}
          </li>
        ))}
      </ul>
      {!disabled && (
        <div className="inline">
          <select
            aria-label={t("consult.vital.kind")}
            value={kind}
            onChange={(e) => {
              setKind(e.target.value);
              setNeedsConfirm(false);
            }}
          >
            {VITALS.map((k) => (
              <option key={k} value={k}>
                {t(`consult.vital.${k}`)}
              </option>
            ))}
          </select>
          <input
            aria-label={t("consult.vital.value")}
            inputMode="decimal"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setNeedsConfirm(false);
              setError(null);
            }}
          />
          <Btn
            why={!value.trim() || Number.isNaN(Number(value)) ? t("why.number") : null}
            onClick={() => void add(false)}
          >
            {t("consult.vital.add")}
          </Btn>
        </div>
      )}
      <ErrorBox error={error} />
      {needsConfirm && (
        <div role="alert" className="warn">
          <p>{t("consult.vital.unusualHint", { value })}</p>
          {usual && <p data-usual>{usual}</p>}
          <button onClick={() => void add(true)}>{t("consult.vital.confirm")}</button>
        </div>
      )}
    </div>
  );
}

function Diagnoses({
  consultation,
  disabled,
  onChanged,
}: {
  consultation: Consultation;
  disabled: boolean;
  onChanged: () => Promise<void>;
}): ReactNode {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Diagnosis[]>([]);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (q.trim().length < 2) {
      setHits([]);
      return;
    }
    const timer = setTimeout(() => {
      api<{ diagnoses: Diagnosis[] }>(`/api/catalog/diagnoses?q=${encodeURIComponent(q.trim())}`)
        .then((r) => setHits(r.diagnoses))
        .catch(setError);
    }, 250);
    return () => clearTimeout(timer);
  }, [q]);

  const add = async (code: string): Promise<void> => {
    setError(null);
    try {
      await api(`/api/consultations/${consultation.id}/diagnoses`, {
        method: "POST",
        body: { code },
      });
      setQ("");
      await onChanged();
    } catch (e) {
      setError(e);
    }
  };
  const remove = async (code: string): Promise<void> => {
    setError(null);
    try {
      await api(`/api/consultations/${consultation.id}/diagnoses/${encodeURIComponent(code)}`, {
        method: "DELETE",
      });
      await onChanged();
    } catch (e) {
      setError(e);
    }
  };

  return (
    <div className="stack">
      <h4>{t("consult.diagnoses")}</h4>
      <ul className="plain" data-diagnoses>
        {(consultation.diagnoses ?? []).map((d) => (
          <li key={d.code} className="item">
            <strong className="code">{d.code}</strong>
            <span className="grow">{label(d.labelFr, d.labelAr)}</span>
            {d.primary && <span className="badge">{t("consult.diagnosis.primary")}</span>}
            {!disabled && (
              <button className="ghost" onClick={() => void remove(d.code)}>
                {t("consult.diagnosis.remove")}
              </button>
            )}
          </li>
        ))}
      </ul>
      {!disabled && (
        <>
          <SearchBox
            aria-label={t("consult.diagnosis.search")}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <ul className="list">
            {hits.map((h) => (
              <li key={h.code}>
                <button className="row" onClick={() => void add(h.code)}>
                  <strong>{h.code}</strong> {label(h.labelFr, h.labelAr)}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <ErrorBox error={error} />
    </div>
  );
}

function CloseButton({
  consultationId,
  why,
  onClosed,
}: {
  consultationId: string;
  why: string | null;
  onClosed: () => void;
}): ReactNode {
  const [error, setError] = useState<unknown>(null);
  const close = async (): Promise<void> => {
    if (!(await confirmAction(t("confirm.closeConsult"), t("consult.close")))) return;
    setError(null);
    try {
      await api(`/api/consultations/${consultationId}/close`, { method: "POST" });
      onClosed();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="closing">
      <ErrorBox error={error} />
      <Btn className="primary" why={why} onClick={() => void close()}>
        {t("consult.close")}
      </Btn>
    </div>
  );
}
