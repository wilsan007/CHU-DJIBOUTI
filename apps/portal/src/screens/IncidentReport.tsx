import { useCallback, useState, type ReactNode } from "react";
import { api, can, invalidFields } from "../api.ts";
import {
  Fields,
  PatientSearch,
  sendValues,
  showDate,
  todayLocal,
  type FieldSpec,
  type Values,
} from "../care.tsx";
import { t } from "../i18n.ts";
import {
  INCIDENT_FLAG,
  KINDS,
  SEVERITIES,
  nameOf,
  useQualityDepartments,
  type Department,
  type Status,
} from "../quality.tsx";
import { Btn, Callout, Empty, ErrorBox, Modal, Notice, Skeleton, useLive } from "../ui.tsx";

/** P5-02, pour tout le monde : déclarer un événement, avec ou sans son nom, lire la réponse, faire les mesures confiées. */

export const departmentField = (departments: readonly Department[]): FieldSpec => ({
  key: "departmentCode",
  type: "choice",
  label: "qual.department",
  options: departments.map((d) => d.code),
  optionLabel: (code) => nameOf(departments, code),
  required: true,
});
export const KIND_FIELD: FieldSpec = {
  key: "kind",
  type: "choice",
  label: "qual.kind",
  options: KINDS,
  optionPrefix: "qual.kind.",
  required: true,
};
export const SEVERITY_FIELD: FieldSpec = {
  key: "severity",
  type: "choice",
  label: "qual.severity",
  options: SEVERITIES,
  optionPrefix: "qual.severity.",
  required: true,
};

interface Mine {
  number: string;
  kind: string;
  departmentCode: string;
  happenedOn: string;
  reportedAt: string;
  status: Status;
  outcome: string | null;
  answer: string | null;
}

const start = (): Values => ({ happenedOn: todayLocal() });

export function IncidentReport(): ReactNode {
  const departments = useQualityDepartments();
  // Jamais gardé en brouillon : un poste partagé ne doit pas montrer la déclaration à la personne suivante.
  const [values, setValues] = useState<Values>(start);
  const [who, setWho] = useState<"" | "named" | "anonymous">("");
  const [patient, setPatient] = useState<{ id: string; name: string } | null>(null);
  const [token, setToken] = useState(() => crypto.randomUUID());
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const [code, setCode] = useState<{ number: string; code: string } | null>(null);
  const mine = useLive(
    useCallback(
      async () => (await api<{ incidents: Mine[] }>("/api/quality/incidents/mine")).incidents,
      [],
    ),
    60_000,
  );
  const fields: FieldSpec[] = [
    KIND_FIELD,
    SEVERITY_FIELD,
    departmentField(departments),
    { key: "place", type: "line", label: "qual.place" },
    { key: "happenedOn", type: "date", label: "qual.happenedOn", required: true },
    { key: "happenedAt", type: "line", label: "qual.happenedAt" },
    { key: "description", type: "text", label: "qual.description", required: true },
    { key: "immediateAction", type: "text", label: "qual.immediateAction" },
  ];
  const sent = sendValues(fields, values);
  const why = !who
    ? t("why.who")
    : fields.some((f) => f.required && sent[f.key] === undefined)
      ? t("why.fields")
      : String(sent["description"]).length < 5
        ? t("why.text", { n: 5 })
        : null;
  const send = async (): Promise<void> => {
    setError(null);
    setNotice("");
    const body = { ...sent, ...(patient ? { patientId: patient.id } : {}) };
    try {
      if (who === "anonymous")
        setCode(
          await api<{ number: string; code: string }>("/api/quality/incidents/anonymous", {
            method: "POST",
            body: { ...body, token },
            unsigned: true,
          }),
        );
      else {
        const res = await api<{ number: string }>("/api/quality/incidents", {
          method: "POST",
          body,
        });
        setNotice(t("qual.sent", { number: res.number }));
        void mine.reload();
      }
      setValues(start());
      setWho("");
      setPatient(null);
      setToken(crypto.randomUUID());
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="cols" data-incident-report>
      <div className="card form">
        <h2>{t("qual.report")}</h2>
        <p className="muted">{t("qual.report.help")}</p>
        <fieldset className="multi" data-who>
          <legend>{t("qual.who")} *</legend>
          <ul className="checks">
            {(["named", "anonymous"] as const).map((x) => (
              <li key={x}>
                <label>
                  <input
                    type="radio"
                    name="incident-who"
                    value={x}
                    checked={who === x}
                    onChange={() => setWho(x)}
                  />
                  {t(`qual.who.${x}`)}
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
        {who === "anonymous" && <Callout>{t("qual.anonymous.help")}</Callout>}
        <Fields fields={fields} values={values} onChange={setValues} wrong={invalidFields(error)} />
        {can("patient:read") &&
          (patient ? (
            <p data-incident-patient>
              {t("qual.patient")} : <strong>{patient.name}</strong>{" "}
              <button className="ghost" onClick={() => setPatient(null)}>
                {t("qual.patient.remove")}
              </button>
            </p>
          ) : (
            <PatientSearch
              label={t("qual.patient.search")}
              onPick={(id, name) => setPatient({ id, name })}
            />
          ))}
        <ErrorBox error={error} />
        <Notice>{notice}</Notice>
        <div className="actions">
          <Btn className="primary" why={why} onClick={() => void send()} data-incident-send>
            {t("qual.send")}
          </Btn>
        </div>
      </div>
      <div className="card stack">
        <h2>{t("qual.mine")}</h2>
        <ErrorBox error={mine.error} />
        {!mine.data && !mine.error && <Skeleton rows={3} />}
        {mine.data?.length === 0 && <Empty icon="quality">{t("qual.mine.none")}</Empty>}
        {mine.data && mine.data.length > 0 && (
          <ul className="plain">
            {mine.data.map((i) => (
              <li key={i.number} data-my-incident={i.number}>
                <Answer incident={i} departments={departments} />
              </li>
            ))}
          </ul>
        )}
        <Follow departments={departments} />
      </div>
      {code && (
        <Modal
          title={t("qual.code.title")}
          describe={t("qual.code.help")}
          onClose={() => setCode(null)}
        >
          <div className="form">
            <p>{t("qual.sent", { number: code.number })}</p>
            <p>
              <strong className="code" data-follow-code dir="ltr">
                {code.code}
              </strong>
            </p>
            <div className="actions end">
              <button className="primary" data-autofocus onClick={() => setCode(null)}>
                {t("qual.code.noted")}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Answer({
  incident: i,
  departments,
}: {
  incident: Mine;
  departments: Department[];
}): ReactNode {
  return (
    <>
      <div className="row-top">
        <strong>{t(`qual.kind.${i.kind}`)}</strong>
        <span className={INCIDENT_FLAG[i.status]} data-status={i.status}>
          {t(`qual.status.${i.status}`)}
        </span>
      </div>
      <p className="muted">
        <span className="code">{i.number}</span> · {nameOf(departments, i.departmentCode)} ·{" "}
        {showDate(i.happenedOn)}
      </p>
      {i.status === "closed" && <p>{i.answer ?? t(`qual.outcome.${i.outcome ?? "analysed"}`)}</p>}
    </>
  );
}

/** Déclaration anonyme : le code remis à l'envoi est le seul moyen de lire la réponse. */
function Follow({ departments }: { departments: Department[] }): ReactNode {
  const [code, setCode] = useState("");
  const [found, setFound] = useState<Mine | null>(null);
  const [error, setError] = useState<unknown>(null);
  const look = async (): Promise<void> => {
    setError(null);
    setFound(null);
    try {
      setFound(
        await api<Mine>("/api/quality/follow", {
          method: "POST",
          body: { code: code.trim() },
          unsigned: true,
        }),
      );
      setCode("");
    } catch (e) {
      setError(e);
    }
  };
  return (
    <details data-follow>
      <summary>{t("qual.follow")}</summary>
      <div className="form">
        <label>
          {t("qual.follow.code")}
          <input
            value={code}
            maxLength={20}
            autoComplete="off"
            dir="ltr"
            onChange={(e) => setCode(e.target.value)}
          />
        </label>
        <ErrorBox error={error} />
        <div className="actions">
          <Btn
            why={code.trim().length < 12 ? t("why.followCode") : null}
            onClick={() => void look()}
          >
            {t("qual.follow.look")}
          </Btn>
        </div>
        {found && (
          <div data-followed={found.number}>
            <Answer incident={found} departments={departments} />
          </div>
        )}
      </div>
    </details>
  );
}

interface MyAction {
  id: string;
  label: string;
  departmentCode: string;
  dueOn: string;
  late: boolean;
}
/** Mesures décidées par la cellule qualité et confiées à cette personne. Rien à faire : rien d'affiché. */
export function MyActions(): ReactNode {
  const live = useLive(
    useCallback(
      async () => (await api<{ actions: MyAction[] }>("/api/quality/actions/mine")).actions,
      [],
    ),
    60_000,
  );
  const [doing, setDoing] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  // Une information d'appoint : si elle ne se charge pas, le reste de l'espace reste utilisable.
  const list = live.data ?? [];
  if (list.length === 0 && !notice) return null;
  return (
    <div className="card stack" data-my-actions>
      <h2>{t("qual.myActions")}</h2>
      <Notice>{notice}</Notice>
      <ul className="plain">
        {list.map((a) => (
          <li key={a.id} className="item" data-my-action={a.id}>
            <span className="grow">
              <strong>{a.label}</strong>
              <br />
              <span className="muted">
                {a.departmentCode} · {t("qual.due", { day: showDate(a.dueOn) })}
              </span>
            </span>
            {a.late && <span className="flag critical">{t("qual.late")}</span>}
            <button onClick={() => setDoing(a.id)}>{t("qual.action.done")}</button>
          </li>
        ))}
      </ul>
      <DoneDialog
        id={doing}
        onClose={() => setDoing(null)}
        onDone={async () => {
          setNotice(t("qual.action.saved"));
          await live.reload();
        }}
      />
    </div>
  );
}

export function DoneDialog({
  id,
  onClose,
  onDone,
}: {
  id: string | null;
  onClose: () => void;
  onDone: () => Promise<void>;
}): ReactNode {
  const [result, setResult] = useState("");
  const [error, setError] = useState<unknown>(null);
  if (!id) return null;
  const close = (): void => {
    setResult("");
    setError(null);
    onClose();
  };
  const save = async (): Promise<void> => {
    setError(null);
    try {
      await api(`/api/quality/actions/${id}/done`, { method: "POST", body: { result } });
      close();
      await onDone();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <Modal title={t("qual.action.done")} describe={t("qual.action.doneHelp")} onClose={close}>
      <div className="form">
        <label>
          {t("qual.action.result")}
          <textarea
            data-autofocus
            rows={3}
            maxLength={1000}
            value={result}
            onChange={(e) => setResult(e.target.value)}
          />
        </label>
        <ErrorBox error={error} />
        <div className="actions end">
          <button onClick={close}>{t("common.cancel")}</button>
          <Btn
            className="primary"
            why={result.trim().length < 5 ? t("why.text", { n: 5 }) : null}
            onClick={() => void save()}
          >
            {t("qual.action.confirm")}
          </Btn>
        </div>
      </div>
    </Modal>
  );
}
