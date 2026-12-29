import { useState, type ReactNode } from "react";
import { api, can } from "../../api.ts";
import { RecordForm, showTime, type FieldSpec, type Values } from "../../care.tsx";
import { itemName, lasting, type Device, type Sheet } from "../../icu.tsx";
import { localDay, localTime, useRun, WithReason } from "../../inpatient.tsx";
import { t } from "../../i18n.ts";
import { Empty, ErrorBox, Notice } from "../../ui.tsx";

/** Instant → valeur d'un champ date et heure, en heure de Djibouti. */
const field = (iso: string | null): string | undefined =>
  iso ? `${localDay(iso)}T${localTime(iso)}` : undefined;
const REASON: FieldSpec = {
  key: "reason",
  label: "stay.correction.why",
  type: "line",
  required: true,
};

/** Dispositifs posés sur le patient, depuis combien de temps, et ceux qui ont été retirés. */
export function IcuDevices({
  stayId,
  sheet,
  open,
  reload,
}: {
  stayId: string;
  sheet: Sheet;
  open: boolean;
  reload: () => Promise<void>;
}): ReactNode {
  const act = open && can("clinical:write");
  const placed = sheet.devices.filter((d) => !d.removedAt && !d.voided);
  const gone = sheet.devices.filter((d) => d.removedAt || d.voided);
  const choices = sheet.items.filter((i) => i.section === "device" && i.active).map((i) => i.code);
  const code: FieldSpec = {
    key: "code",
    label: "icu.device",
    type: "choice",
    options: choices,
    optionLabel: (c) => itemName(sheet.items, c),
    emptyLabel: "plan.choose",
    required: true,
  };
  return (
    <div className="stack" data-icu-devices>
      {act && (
        <details className="setting" data-place-device>
          <summary>{t("icu.device.place")}</summary>
          <RecordForm
            draftKey={`device-place:${stayId}`}
            fields={[
              code,
              { key: "site", label: "icu.device.site", type: "line" },
              { key: "placedAt", label: "icu.device.placedAt", type: "datetime" },
            ]}
            initial={() => ({})}
            submit={t("icu.device.place.save")}
            onSubmit={async (body) => {
              await api(`/api/stays/${stayId}/devices`, { method: "POST", body });
              await reload();
              return t("icu.device.placed");
            }}
          />
        </details>
      )}
      <h3>
        {t("icu.device.current")} <span className="badge">{placed.length}</span>
      </h3>
      {placed.length === 0 && <Empty icon="hosp">{t("icu.device.none")}</Empty>}
      <ul className="plain">
        {placed.map((d) => (
          <DeviceLine key={d.id} d={d} sheet={sheet} act={act} code={code} reload={reload} />
        ))}
      </ul>
      {gone.length > 0 && (
        <details data-removed-devices>
          <summary>{t("icu.device.gone", { n: gone.length })}</summary>
          <ul className="plain">
            {gone.map((d) => (
              <DeviceLine key={d.id} d={d} sheet={sheet} act={act} code={code} reload={reload} />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function DeviceLine({
  d,
  sheet,
  act,
  code,
  reload,
}: {
  d: Device;
  sheet: Sheet;
  act: boolean;
  code: FieldSpec;
  reload: () => Promise<void>;
}): ReactNode {
  const [form, setForm] = useState<"remove" | "correct" | null>(null);
  const { error, notice, run } = useRun(reload);
  const send = async (what: string, body: Values): Promise<void> => {
    await api(`/api/devices/${d.id}/${what}`, { method: "POST", body: { seq: d.seq, ...body } });
    setForm(null);
    await reload();
  };
  const before: Values = {
    code: d.code,
    site: d.site ?? undefined,
    placedAt: field(d.placedAt),
    removedAt: field(d.removedAt),
  };
  const fields: FieldSpec[] = [
    // Un type retiré de la liste depuis reste affiché pour ce dispositif.
    { ...code, options: [...new Set([d.code, ...(code.options ?? [])])] },
    { key: "site", label: "icu.device.site", type: "line" },
    { key: "placedAt", label: "icu.device.placedAt", type: "datetime", required: true },
    ...(d.removedAt
      ? ([{ key: "removedAt", label: "icu.device.removedAt", type: "datetime" }] as FieldSpec[])
      : []),
    REASON,
  ];
  /** Seulement ce qui a changé : l'heure d'origine garde ses secondes. Un champ vidé efface la valeur. */
  const changes = (v: Values): Values => {
    const at = (x: unknown): unknown => (x === undefined ? undefined : `${String(x)}:00+03:00`);
    return {
      ...(v.code !== before.code ? { code: v.code } : {}),
      ...(v.site !== before.site ? { site: v.site ?? null } : {}),
      ...(v.placedAt !== at(before.placedAt) ? { placedAt: v.placedAt } : {}),
      ...(v.removedAt !== at(before.removedAt) ? { removedAt: v.removedAt ?? null } : {}),
    };
  };
  const history = d.events.length > 1 || d.voided;
  return (
    <li
      className="block"
      data-device={d.code}
      data-device-state={d.voided ? "voided" : d.removedAt ? "removed" : "placed"}
    >
      <p className={d.voided ? "row-top struck" : "row-top"}>
        <strong>
          <bdi>{itemName(sheet.items, d.code)}</bdi>
          {d.site && (
            <>
              {" · "}
              <bdi>{d.site}</bdi>
            </>
          )}
        </strong>
        <span className="badge" data-lasting>
          {lasting(d.minutes)}
        </span>
      </p>
      <p className="muted">
        {t(d.removedAt ? "icu.device.period" : "icu.device.since", {
          from: showTime(d.placedAt),
          to: d.removedAt ? showTime(d.removedAt) : "",
        })}
        {" · "}
        {t("stay.by")} {d.events[0]?.by}
      </p>
      <ErrorBox error={error} />
      <Notice>{notice}</Notice>
      {act && !d.voided && form === null && (
        <div className="actions">
          {!d.removedAt && (
            <button className="primary" data-remove-device onClick={() => setForm("remove")}>
              {t("icu.device.remove")}
            </button>
          )}
          <button className="ghost" data-correct-device onClick={() => setForm("correct")}>
            {t("stay.correct")}
          </button>
          <WithReason
            danger
            action={t("icu.device.void")}
            onConfirm={(reason) =>
              run(async () => {
                await send("void", { reason });
              })
            }
          />
        </div>
      )}
      {form !== null && (
        <>
          {form === "remove" ? (
            <RecordForm
              always
              draftKey={`device-remove:${d.id}`}
              fields={[
                { key: "removedAt", label: "icu.device.removedAt.now", type: "datetime" },
                { key: "reason", label: "icu.device.why", type: "line" },
              ]}
              initial={() => ({})}
              submit={t("icu.device.remove.save")}
              onSubmit={async (v) => {
                await send("remove", v);
                return t("icu.device.removed");
              }}
            />
          ) : (
            <RecordForm
              draftKey={`device-correct:${d.id}`}
              fields={fields}
              initial={() => ({ ...before })}
              submit={t("icu.fix.save")}
              onSubmit={async (v) => {
                await send("correct", { reason: v.reason, ...changes(v) });
                return t("icu.fixed");
              }}
            />
          )}
          <button className="ghost" onClick={() => setForm(null)}>
            {t("common.close")}
          </button>
        </>
      )}
      {history && (
        <details>
          <summary>{t("icu.device.history")}</summary>
          <ul className="plain">
            {d.events.map((e) => (
              <li key={e.seq} className="item" data-device-event={e.action}>
                <span className="grow">
                  <span className={e.superseded ? "struck" : undefined}>
                    {t(`icu.device.event.${e.action}`)} : <bdi>{itemName(sheet.items, e.code)}</bdi>
                    {e.site && (
                      <>
                        {" · "}
                        <bdi>{e.site}</bdi>
                      </>
                    )}
                    {" · "}
                    {t(e.removedAt ? "icu.device.period" : "icu.device.since", {
                      from: showTime(e.placedAt),
                      to: e.removedAt ? showTime(e.removedAt) : "",
                    })}
                  </span>
                  <br />
                  <small className="muted">
                    {t("stay.by")} {e.by} · {showTime(e.at)}
                    {e.reason && (
                      <>
                        {" · "}
                        <bdi>{e.reason}</bdi>
                      </>
                    )}
                  </small>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </li>
  );
}
