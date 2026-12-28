import { useEffect, useId, useState, type ReactNode } from "react";
import { api, can, untilLoaded } from "./api.ts";
import { VoidDialog } from "./care.tsx";
import { t } from "./i18n.ts";
import { Btn, ErrorBox } from "./ui.tsx";

export interface Allergy {
  id: string;
  label: string;
  substanceClass: string;
  severity: string;
}
const SEVERITIES = ["unknown", "mild", "moderate", "severe"];

/** Ajouter une allergie, ou retirer une allergie saisie par erreur (le motif et l'auteur restent au dossier). */
export function AllergyTools({
  patientId,
  list,
  onChanged,
  foods,
}: {
  patientId: string;
  list: Allergy[] | null | undefined;
  /** Aliments du catalogue des repas, proposés avec les classes de médicaments. */
  foods?: string[];
  onChanged: () => Promise<void>;
}): ReactNode {
  const [voiding, setVoiding] = useState<string | null>(null);
  if (!can("clinical:write")) return null;
  return (
    <>
      <AddAllergy patientId={patientId} onAdded={onChanged} foods={foods} />
      {list && list.length > 0 && (
        <details className="add-allergy" data-allergy-list>
          <summary>{t("allergy.correct")}</summary>
          <ul className="plain">
            {list.map((a) => (
              <li key={a.id} className="item">
                <span className="grow">
                  <strong>{a.label}</strong>{" "}
                  <span className="muted">
                    <bdi>{a.substanceClass}</bdi> · {t(`allergy.severity.${a.severity}`)}
                  </span>
                </span>
                <button
                  className="quiet-danger"
                  onClick={() => setVoiding(`/api/allergies/${a.id}/void`)}
                  aria-label={`${t("allergy.void")} : ${a.label}`}
                >
                  {t("allergy.void")}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      <VoidDialog
        path={voiding}
        title={t("allergy.void.title")}
        help={t("allergy.void.help")}
        action={t("allergy.void")}
        onClose={() => setVoiding(null)}
        onDone={onChanged}
      />
    </>
  );
}

function AddAllergy({
  patientId,
  onAdded,
  foods = [],
}: {
  patientId: string;
  onAdded: () => Promise<void>;
  foods?: string[] | undefined;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [classes, setClasses] = useState<string[] | null>(null);
  const [cls, setCls] = useState("");
  const [text, setText] = useState("");
  const [severity, setSeverity] = useState("unknown");
  const [error, setError] = useState<unknown>(null);
  const listId = useId();
  useEffect(() => {
    if (!open || classes) return;
    return untilLoaded(
      () =>
        api<{ classes: string[] }>("/api/catalog/allergy-classes").then((r) =>
          setClasses(r.classes),
        ),
      setError,
    );
  }, [open, classes]);
  const add = async (): Promise<void> => {
    setError(null);
    try {
      await api(`/api/patients/${patientId}/allergies`, {
        method: "POST",
        body: { substanceClass: cls.trim(), label: text.trim(), severity },
      });
      setCls("");
      setText("");
      setSeverity("unknown");
      await onAdded();
    } catch (e) {
      setError(e);
    }
  };
  const known =
    classes && [...classes, ...foods].some((c) => c.toLowerCase() === cls.trim().toLowerCase());
  return (
    <details className="add-allergy" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{t("consult.allergy.add")}</summary>
      <div className="inline">
        <input
          aria-label={t("consult.allergy.class")}
          placeholder={t("consult.allergy.class")}
          list={listId}
          value={cls}
          onChange={(e) => setCls(e.target.value)}
        />
        <datalist id={listId}>
          {[...(classes ?? []), ...foods].map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
        <input
          aria-label={t("consult.allergy.label")}
          placeholder={t("consult.allergy.label")}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <select
          aria-label={t("allergy.severity")}
          value={severity}
          onChange={(e) => setSeverity(e.target.value)}
        >
          {SEVERITIES.map((s) => (
            <option key={s} value={s}>
              {t(`allergy.severity.${s}`)}
            </option>
          ))}
        </select>
        <Btn why={!cls.trim() || !text.trim() ? t("why.fields") : null} onClick={() => void add()}>
          {t("consult.vital.add")}
        </Btn>
      </div>
      {cls.trim() !== "" && known === false && foods.length === 0 && (
        <p className="warn" data-unknown-class>
          {t("allergy.unknownClass")}
        </p>
      )}
      <ErrorBox error={error} />
    </details>
  );
}
