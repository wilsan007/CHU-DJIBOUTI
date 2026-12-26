import { useCallback, useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { RecordForm, inputs, showDate, type FieldSpec, type Values } from "../care.tsx";
import { label, t } from "../i18n.ts";
import { Callout, ErrorBox, Notice, Skeleton, useLive } from "../ui.tsx";

interface Level {
  code: string;
  rank: number;
  labelFr: string;
  labelAr: string;
  targetMinutes: number | null;
  validatedBy: string | null;
  validatedOn: string | null;
  active: boolean;
}
interface Box {
  code: string;
  labelFr: string;
  labelAr: string;
  active: boolean;
}

const NAMES: FieldSpec[] = [
  { key: "labelFr", label: "cat.nameFr", type: "line", required: true },
  { key: "labelAr", label: "cat.nameAr", type: "line", required: true },
];
const CODE: FieldSpec = { key: "code", label: "cat.code", type: "line", required: true };
const LEVEL: FieldSpec[] = [
  { key: "rank", label: "eset.rank", type: "number", required: true },
  ...NAMES,
  { key: "targetMinutes", label: "eset.target", type: "number" },
  { key: "validatedBy", label: "vset.by", type: "line" },
  { key: "validatedOn", label: "vset.on", type: "date" },
];

/** Échelle de tri et box des urgences. L'échelle livrée est un exemple sans délai, à valider par la direction médicale. */
export function EmergencySettings(): ReactNode {
  const live = useLive(
    useCallback(() => api<{ levels: Level[]; boxes: Box[] }>("/api/emergency/settings"), []),
  );
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const data = live.data;
  if (!data) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={6} />;
  const put = async (path: string, body: Values): Promise<string> => {
    await api(`/api/emergency/${path}`, { method: "PUT", body });
    await live.reload();
    return t("cat.saved");
  };
  const add = (kind: "levels" | "boxes", { code, ...body }: Values): Promise<string> =>
    put(`${kind}/${encodeURIComponent(String(code))}`, body);
  const toggle = async (kind: "levels" | "boxes", item: Level | Box): Promise<void> => {
    setError(null);
    setNotice("");
    const { code, ...body } = item;
    try {
      setNotice(await put(`${kind}/${code}`, { ...body, active: !item.active }));
    } catch (e) {
      setError(e);
    }
  };
  // Appelée comme une fonction : un composant déclaré ici serait recréé à chaque rendu et perdrait la saisie.
  const setting = ({
    kind,
    item,
    fields,
    detail,
  }: {
    kind: "levels" | "boxes";
    item: Level | Box;
    fields: FieldSpec[];
    detail: string;
  }): ReactNode => (
    <details key={item.code} className="setting" data-setting={item.code}>
      <summary>
        <strong>{label(item.labelFr, item.labelAr)}</strong>{" "}
        <span className="muted">
          {item.code}
          {detail}
          {!item.active && ` · ${t("cat.inactive")}`}
        </span>
      </summary>
      <RecordForm
        draftKey={`${kind}:${item.code}`}
        fields={fields}
        initial={() => inputs(fields, item as unknown as Values)}
        submit={t("common.save")}
        onSubmit={(body) => put(`${kind}/${item.code}`, { ...body, active: item.active })}
      />
      <button onClick={() => void toggle(kind, item)}>
        {t(item.active ? "cat.deactivate" : "cat.activate")}
      </button>
    </details>
  );
  return (
    <div className="stack" data-emergency-settings>
      <Callout tone="warn">{t("eset.warning")}</Callout>
      <ErrorBox error={error ?? live.error} />
      <Notice>{notice}</Notice>
      <div className="card">
        <h2>{t("eset.levels")}</h2>
        {data.levels.map((l) =>
          setting({
            kind: "levels",
            item: l,
            fields: LEVEL,
            detail: ` · ${
              l.validatedBy
                ? t("eset.validated", { by: l.validatedBy, on: showDate(l.validatedOn) })
                : t("eset.unvalidated")
            }`,
          }),
        )}
        <details className="setting">
          <summary>{t("eset.newLevel")}</summary>
          <RecordForm
            draftKey="levels:new"
            fields={[CODE, ...LEVEL]}
            initial={() => ({})}
            submit={t("common.save")}
            onSubmit={(v) => add("levels", v)}
          />
        </details>
      </div>
      <div className="card">
        <h2>{t("emer.boxes")}</h2>
        {data.boxes.map((b) => setting({ kind: "boxes", item: b, fields: NAMES, detail: "" }))}
        <details className="setting">
          <summary>{t("eset.newBox")}</summary>
          <RecordForm
            draftKey="boxes:new"
            fields={[CODE, ...NAMES]}
            initial={() => ({})}
            submit={t("common.save")}
            onSubmit={(v) => add("boxes", v)}
          />
        </details>
      </div>
    </div>
  );
}
