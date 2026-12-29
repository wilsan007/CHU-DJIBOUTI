import { useCallback, useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { BedTree, FLOORS, floorName, type Place } from "../beds.tsx";
import { RecordForm, inputs, type FieldSpec, type Values } from "../care.tsx";
import { LevelFlag, LEVELS, type Level } from "../icu.tsx";
import { t } from "../i18n.ts";
import { Btn, ErrorBox, Notice, Skeleton, useLive } from "../ui.tsx";

interface Bed extends Place {
  code: string;
  label: string;
  active: boolean;
  taken: boolean;
  level: Level;
}

/** Plan des lits du CHU : service, étage, chambre. L'administrateur voit qu'un lit est occupé, jamais par qui. */
export function BedSettings(): ReactNode {
  const live = useLive(
    useCallback(
      async () =>
        (
          await api<{
            beds: (Omit<Bed, "total" | "occupied" | "taken"> & { occupied: boolean })[];
          }>("/api/beds")
        ).beds.map((b): Bed => {
          const taken = b.occupied;
          return { ...b, taken, total: b.active ? 1 : 0, occupied: taken ? 1 : 0 };
        }),
      [],
    ),
    60_000,
  );
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const beds = live.data;
  if (!beds) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={6} />;
  const known = (values: (string | null)[]): string[] => [
    ...new Set(values.filter((v): v is string => v !== null)),
  ];
  const fields: FieldSpec[] = [
    {
      key: "ward",
      label: "bedset.ward",
      type: "line",
      required: true,
      suggest: known(beds.map((b) => b.ward)),
    },
    {
      key: "floor",
      label: "bedset.floor",
      type: "choice",
      options: FLOORS,
      optionLabel: (f) => floorName(Number(f)),
      emptyLabel: "beds.floor.none",
    },
    {
      key: "room",
      label: "bedset.room",
      type: "line",
      suggest: known(beds.map((b) => b.room)),
    },
    { key: "label", label: "bedset.label", type: "line", required: true },
  ];
  const level: FieldSpec = {
    key: "level",
    label: "icu.level",
    type: "choice",
    options: LEVELS,
    optionPrefix: "icu.level.",
    required: true,
  };
  /** Un champ vidé efface l'étage ou la chambre ; il ne garde pas l'ancienne valeur en silence. */
  const body = (v: Values): Values => ({
    ...v,
    floor: v.floor === undefined ? null : Number(v.floor),
    room: v.room ?? null,
  });
  const put = (code: string, change: Values): Promise<unknown> =>
    api(`/api/beds/${encodeURIComponent(code)}`, { method: "PUT", body: change });
  const toggle = async (b: Bed): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      await put(b.code, { active: !b.active });
      await live.reload();
      setNotice(t("cat.saved"));
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="stack" data-bed-settings>
      <h2 className="visually-hidden">{t("beds.title")}</h2>
      <p className="muted">{t("bedset.help")}</p>
      <ErrorBox error={error ?? live.error} />
      <Notice>{notice}</Notice>
      <details className="setting" data-new-bed>
        <summary>{t("bedset.new")}</summary>
        <RecordForm
          draftKey="bed:new"
          fields={[
            { key: "code", label: "cat.code", type: "line", required: true },
            ...fields,
            level,
          ]}
          initial={() => ({ level: "ward" })}
          submit={t("bedset.create")}
          onSubmit={async (v) => {
            const code = String(v.code).toUpperCase();
            await api("/api/beds", { method: "POST", body: { ...body(v), code } });
            await live.reload();
            return t("bedset.created", { code });
          }}
        />
      </details>
      <BedTree
        name="settings"
        places={beds}
        room={(list) =>
          list.map((b) => (
            <details key={b.code} className="setting" data-bed={b.code}>
              <summary>
                <strong>{b.label}</strong> <span className="muted">{b.code}</span>{" "}
                {!b.active && <span className="flag">{t("cat.inactive")}</span>}
                {b.taken && <span className="flag">{t("bedset.occupied")}</span>}{" "}
                <LevelFlag level={b.level} />
              </summary>
              {b.taken && <p className="muted">{t("icu.level.locked")}</p>}
              <RecordForm
                draftKey={`bed:${b.code}`}
                // Reclasser un lit occupé ferait entrer ou sortir le patient de réanimation sans qu'il ait bougé.
                fields={b.taken ? fields : [...fields, level]}
                initial={() => inputs([...fields, level], b as unknown as Values)}
                submit={t("common.save")}
                onSubmit={async (v) => {
                  await put(b.code, body(v));
                  await live.reload();
                  return t("cat.saved");
                }}
              />
              <Btn
                why={b.active && b.taken ? t("bedset.why.occupied") : null}
                onClick={() => void toggle(b)}
              >
                {t(b.active ? "cat.deactivate" : "cat.activate")}
              </Btn>
            </details>
          ))
        }
      />
    </div>
  );
}
