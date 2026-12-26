import { useState, type ReactNode } from "react";
import { api, can, invalidFields } from "../api.ts";
import { showDate, showTime } from "../care.tsx";
import { t } from "../i18n.ts";
import { Btn, ErrorBox, Notice, TextField } from "../ui.tsx";
import type { Patient } from "./Reception.tsx";

/** Rappels et correction de l'identité, dans la fiche du patient à l'accueil. */

interface Correction {
  before: Record<string, string | boolean | null>;
  reason: string;
  byName: string | null;
  at: string;
}
const FIELD: Record<string, string> = {
  given_name: "reception.givenName",
  family_name: "reception.familyName",
  sex: "reception.sex",
  birth_date: "reception.birthDate",
  phone: "reception.phone",
};
const past = (key: string, v: string | boolean | null): string =>
  v === null
    ? "—"
    : key === "birth_date"
      ? showDate(String(v))
      : key === "sex"
        ? t(`reception.sex.${v}`)
        : String(v);

export function ReminderChoice({
  patient,
  onChanged,
}: {
  patient: Patient;
  onChanged: (p: Patient) => void;
}): ReactNode {
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const change = async (reminderOptOut: boolean): Promise<void> => {
    setError(null);
    try {
      await api(`/api/patients/${patient.id}/preferences`, {
        method: "PUT",
        body: { reminderOptOut },
      });
      setNotice(t(reminderOptOut ? "identity.reminders.off" : "identity.reminders.on"));
      onChanged({ ...patient, reminderOptOut });
    } catch (e) {
      setError(e);
    }
  };
  return (
    <>
      <label className="checks">
        <input
          type="checkbox"
          checked={patient.reminderOptOut ?? false}
          onChange={(e) => void change(e.target.checked)}
          data-no-reminder
        />
        {t("identity.noReminder")}
      </label>
      <Notice>{notice}</Notice>
      <ErrorBox error={error} />
    </>
  );
}

export function CorrectIdentity({
  patient,
  onChanged,
}: {
  patient: Patient;
  onChanged: (p: Patient) => void;
}): ReactNode {
  const start = {
    givenName: patient.givenName ?? "",
    familyName: patient.familyName ?? "",
    sex: patient.sex ?? "female",
    birthDate: patient.birthDate ?? "",
    phone: patient.phone ?? "",
  };
  const [form, setForm] = useState(start);
  const [reason, setReason] = useState("");
  const [corrections, setCorrections] = useState<Correction[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  if (!can("patient:correct")) return null;
  const wrong = invalidFields(error);
  const changed = (Object.keys(start) as (keyof typeof start)[]).some(
    (k) => form[k].trim() !== start[k],
  );
  const load = (): void => {
    api<{ corrections: Correction[] }>(`/api/patients/${patient.id}/corrections`)
      .then((r) => setCorrections(r.corrections))
      .catch(setError);
  };
  const save = async (): Promise<void> => {
    setError(null);
    // La date de naissance d'un âge estimé n'est qu'un repère : tant qu'on n'y touche pas, l'âge reste estimé.
    const keepsEstimate = patient.ageEstimated === true && form.birthDate === start.birthDate;
    try {
      const p = await api<Patient>(`/api/patients/${patient.id}`, {
        method: "PUT",
        body: {
          givenName: form.givenName,
          familyName: form.familyName,
          sex: form.sex,
          birthDate: form.birthDate,
          ageEstimated: keepsEstimate,
          phone: form.phone.trim() || null,
          reason,
        },
      });
      setNotice(t("identity.saved"));
      setReason("");
      onChanged(p);
      load();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <details
      className="card"
      onToggle={(e) => e.currentTarget.open && corrections === null && load()}
      data-correct-identity
    >
      <summary>{t("identity.correct")}</summary>
      <p className="muted">{t("identity.correct.help")}</p>
      <div className="fields">
        {(["givenName", "familyName"] as const).map((k) => (
          <TextField
            key={k}
            label={t(`reception.${k}`)}
            name={`fix-${k}`}
            autoComplete="off"
            value={form[k]}
            error={wrong[k]}
            onValue={(v) => setForm({ ...form, [k]: v })}
          />
        ))}
        <label>
          {t("reception.sex")}
          <select value={form.sex} onChange={(e) => setForm({ ...form, sex: e.target.value })}>
            <option value="female">{t("reception.sex.female")}</option>
            <option value="male">{t("reception.sex.male")}</option>
          </select>
        </label>
        <TextField
          label={t(patient.ageEstimated ? "identity.birthEstimated" : "reception.birthDate")}
          name="fix-birthDate"
          type="date"
          value={form.birthDate}
          error={wrong.birthDate}
          onValue={(birthDate) => setForm({ ...form, birthDate })}
        />
        <TextField
          label={t("reception.phone")}
          name="fix-phone"
          type="tel"
          autoComplete="off"
          value={form.phone}
          error={wrong.phone}
          onValue={(phone) => setForm({ ...form, phone })}
        />
        <TextField
          label={t("common.reason")}
          name="fix-reason"
          autoComplete="off"
          value={reason}
          onValue={setReason}
        />
      </div>
      <Notice>{notice}</Notice>
      <ErrorBox error={error} />
      <div className="actions">
        <Btn
          className="primary"
          why={
            !changed
              ? t("why.identitySame")
              : !form.givenName.trim() || !form.familyName.trim() || !form.birthDate
                ? t("why.fields")
                : reason.trim().length < 3
                  ? t("why.reason", { n: 3 })
                  : null
          }
          onClick={() => void save()}
          data-save-identity
        >
          {t("identity.save")}
        </Btn>
      </div>
      {corrections && corrections.length > 0 && (
        <>
          <h3>{t("identity.past")}</h3>
          <ul className="list">
            {corrections.map((c) => (
              <li key={c.at} data-correction>
                <span className="muted">
                  {showTime(c.at)} · {c.byName} · {c.reason}
                </span>
                <br />
                {Object.entries(c.before)
                  .filter(([k]) => FIELD[k])
                  .map(([k, v]) => `${t(FIELD[k] as string)} : ${past(k, v)}`)
                  .join(" · ")}
              </li>
            ))}
          </ul>
        </>
      )}
    </details>
  );
}
