import { useCallback, useState, type ReactNode } from "react";
import { api, invalidFields } from "./api.ts";
import { Fields, nowLocal, sendValues, todayLocal, type FieldSpec, type Values } from "./care.tsx";
import { t } from "./i18n.ts";
import { addDays } from "./inpatient.tsx";
import { Diagnoses, type Diagnosis } from "./screens/stay/Summary.tsx";
import {
  Btn,
  Callout,
  ErrorBox,
  Modal,
  Notice,
  ScrollTable,
  Skeleton,
  confirmAction,
  useLive,
} from "./ui.tsx";

/** Ce que l'hospitalisation, la maternité, la morgue et la direction partagent sur les décès (P5-01). */

export const PLACES = ["ward", "emergency", "theatre", "arrival", "other"] as const;
export type Place = (typeof PLACES)[number];

const PLACE_FIELDS: readonly FieldSpec[] = [
  {
    key: "place",
    type: "choice",
    label: "deaths.place",
    options: PLACES,
    optionPrefix: "deaths.place.",
    required: true,
  },
  { key: "medicoLegal", type: "bool", label: "deaths.legal", emptyLabel: "deaths.legal.unknown" },
];
const TIME_FIELDS: readonly FieldSpec[] = [
  { key: "diedAt", type: "datetime", label: "deaths.diedAt", required: true },
];
/** Date et heure, lieu, caractère médico-légal ; un enfant mort-né garde l'heure de sa naissance. */
export const factFields = (stillborn: boolean): readonly FieldSpec[] =>
  stillborn ? PLACE_FIELDS : [...TIME_FIELDS, ...PLACE_FIELDS];
/** Une réponse vide se dit : le caractère médico-légal « pas encore connu » part comme `null`. */
export const sendFacts = (stillborn: boolean, v: Values): Values => ({
  medicoLegal: null,
  ...sendValues(factFields(stillborn), v),
});
export const factsMissing = (stillborn: boolean, v: Values): string | null =>
  !v["place"] || (!stillborn && !v["diedAt"])
    ? t("why.fields")
    : !stillborn && String(v["diedAt"]) > nowLocal()
      ? t("why.future")
      : null;

export function TimeUnknown({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (unknown: boolean) => void;
}): ReactNode {
  return (
    <label className="checks">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        data-time-unknown
      />
      {t("deaths.timeUnknown")}
    </label>
  );
}

export type Subject = { name: string } & (
  { patientId: string } | { newbornId: string } | { unknown: Values }
);

/** Déclaration : l'identité est relue et cochée, puis une seconde boîte rappelle ce que la déclaration arrête. */
export function DeclareForm({
  subject,
  place,
  onDone,
  onCancel,
}: {
  subject: Subject;
  place: Place;
  onDone: (message: string) => Promise<void>;
  onCancel: () => void;
}): ReactNode {
  const stillborn = "newbornId" in subject;
  const [f, setF] = useState<Values>({ place });
  const [unknownTime, setUnknownTime] = useState(false);
  const [causes, setCauses] = useState<Diagnosis[]>([]);
  const [sure, setSure] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const send = async (): Promise<void> => {
    setError(null);
    const { name, ...who } = subject;
    if (
      !(await confirmAction(
        t(stillborn ? "deaths.confirm.stillborn" : "deaths.confirm", {
          name,
          outcome: t("deaths.deceased"),
        }),
        t("deaths.declare"),
      ))
    )
      return;
    try {
      const r = await api<{ number: string }>("/api/deaths", {
        method: "POST",
        body: {
          ...who,
          ...sendFacts(stillborn, f),
          timeKnown: !unknownTime,
          causeCodes: causes.map((c) => c.code),
        },
      });
      await onDone(t("deaths.declared", { number: r.number }));
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="form" data-declare-death>
      <p>
        <strong>{subject.name}</strong>
      </p>
      <Callout tone="warn">{t(stillborn ? "deaths.effects.stillborn" : "deaths.effects")}</Callout>
      <Fields
        fields={factFields(stillborn)}
        values={f}
        onChange={setF}
        wrong={invalidFields(error)}
      />
      {!stillborn && <TimeUnknown checked={unknownTime} onChange={setUnknownTime} />}
      <Diagnoses title={t("deaths.causes")} list={causes} onChange={setCauses} />
      <p className="muted">{t("deaths.causes.help")}</p>
      <label className="checks">
        <input
          type="checkbox"
          checked={sure}
          onChange={(e) => setSure(e.target.checked)}
          data-identity-checked
        />
        {t("deaths.identityChecked")}
      </label>
      <ErrorBox error={error} />
      <div className="actions end">
        <button onClick={onCancel}>{t("common.cancel")}</button>
        <Btn
          className="primary danger"
          why={factsMissing(stillborn, f) ?? (sure ? null : t("why.identityChecked"))}
          onClick={() => void send()}
          data-declare-send
        >
          {t("deaths.declare")}
        </Btn>
      </div>
    </div>
  );
}

/** « Déclarer le décès », depuis le dossier où le médecin se trouve. */
export function DeclareButton({
  subject,
  place,
  onDone,
}: {
  subject: Subject;
  place: Place;
  onDone: (message: string) => Promise<void>;
}): ReactNode {
  const [open, setOpen] = useState(false);
  // Le dossier de la mère ne change pas pour un enfant mort-né : le numéro obtenu remplace le bouton.
  const [done, setDone] = useState("");
  if (done) return <Notice keep>{done}</Notice>;
  return (
    <>
      <button className="quiet-danger" onClick={() => setOpen(true)} data-declare-open>
        {t("deaths.declare")}
      </button>
      {open && (
        <Modal title={t("deaths.declare")} onClose={() => setOpen(false)}>
          <DeclareForm
            subject={subject}
            place={place}
            onCancel={() => setOpen(false)}
            onDone={async (message) => {
              setOpen(false);
              setDone(message);
              await onDone(message);
            }}
          />
        </Modal>
      )}
    </>
  );
}

interface Counts {
  deaths: number;
  stillbirths: number;
  byPlace: Record<Place, number>;
  inCustody: number;
  waitingDecision: number;
}
/** Des nombres sur trente jours, aucun nom ni numéro. */
export function DeathSummary(): ReactNode {
  const live = useLive(
    useCallback(
      () =>
        api<Counts>(`/api/deaths/summary?from=${addDays(todayLocal(), -29)}&to=${todayLocal()}`),
      [],
    ),
    60_000,
  );
  const s = live.data;
  return (
    <div className="card stack" data-death-summary>
      <h2>{t("deaths.summary")}</h2>
      <p className="muted">{t("deaths.summary.help")}</p>
      <ErrorBox error={live.error} />
      {!s && !live.error && <Skeleton rows={4} />}
      {s && (
        <ScrollTable name={t("deaths.summary")}>
          <table className="table">
            <tbody>
              {(
                [
                  ["deaths", t("deaths.count.deaths"), s.deaths],
                  ...PLACES.map((p) => [p, t(`deaths.place.${p}`), s.byPlace[p]] as const),
                  ["stillbirths", t("deaths.count.stillbirths"), s.stillbirths],
                  ["inCustody", t("deaths.count.inCustody"), s.inCustody],
                  ["waiting", t("deaths.count.waiting"), s.waitingDecision],
                ] as const
              ).map(([key, name, n]) => (
                <tr key={key} data-count={key}>
                  <th scope="row">{name}</th>
                  <td>{n}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      )}
    </div>
  );
}
