import { useCallback, useState, type ReactNode } from "react";
import { api, invalidFields } from "../api.ts";
import {
  Fields,
  VoidDialog,
  inputs,
  sendValues,
  showDate,
  showTime,
  todayLocal,
  type Values,
} from "../care.tsx";
import { t } from "../i18n.ts";
import { INFECTION_FIELDS, ISOLATIONS, IsolationFlags, type Infection } from "../quality.tsx";
import { Btn, ErrorBox, Modal, Notice, Skeleton, useLiveFor } from "../ui.tsx";

/** P5-02, dans le séjour : infections du patient et isolement. */

const start = (): Values => ({ detectedOn: todayLocal() });
const problem = (v: Values): string | null =>
  !v["site"] || !v["detectedOn"]
    ? t("why.fields")
    : v["site"] === "other" && !String(v["siteNote"] ?? "").trim()
      ? t("why.siteNote")
      : null;

export function StayInfections({ stayId }: { stayId: string }): ReactNode {
  const live = useLiveFor(
    useCallback(
      async () =>
        (await api<{ infections: Infection[] }>(`/api/quality/stays/${stayId}/infections`))
          .infections,
      [stayId],
    ),
    30_000,
  );
  const [values, setValues] = useState<Values>(start);
  const [isolation, setIsolation] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const [adding, setAdding] = useState(false);
  const save = async (): Promise<void> => {
    setError(null);
    try {
      await api(`/api/quality/stays/${stayId}/infections`, {
        method: "POST",
        body: { ...sendValues(INFECTION_FIELDS, values), isolation: isolation || null },
      });
      setValues(start());
      setIsolation("");
      setAdding(false);
      setNotice(t("qual.infection.saved"));
      await live.reload();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="stack" data-stay-infections>
      <h3>{t("qual.infections")}</h3>
      <ErrorBox error={live.error} />
      <Notice>{notice}</Notice>
      {!live.data && !live.error && <Skeleton rows={2} />}
      {live.data?.length === 0 && <p className="muted">{t("qual.infections.none")}</p>}
      {live.data && live.data.length > 0 && (
        <InfectionList infections={live.data} onChanged={live.reload} />
      )}
      <details open={adding} onToggle={(e) => setAdding(e.currentTarget.open)}>
        <summary data-add-infection>{t("qual.infection.add")}</summary>
        <div className="form">
          <Fields
            fields={INFECTION_FIELDS}
            values={values}
            onChange={setValues}
            wrong={invalidFields(error)}
          />
          <label>
            {t("qual.isolation")}
            <select
              value={isolation}
              onChange={(e) => setIsolation(e.target.value)}
              data-field="isolation"
            >
              <option value="">{t("qual.isolation.none")}</option>
              {ISOLATIONS.map((k) => (
                <option key={k} value={k}>
                  {t(`qual.isolation.${k}`)}
                </option>
              ))}
            </select>
          </label>
          <ErrorBox error={error} />
          <div className="actions">
            <Btn className="primary" why={problem(values)} onClick={() => void save()}>
              {t("qual.infection.save")}
            </Btn>
          </div>
        </div>
      </details>
    </div>
  );
}

/** Fiches d'infection : lues et suivies dans le séjour comme par la cellule qualité. */
export function InfectionList({
  infections,
  onChanged,
  withPatient = false,
}: {
  infections: Infection[];
  onChanged: () => Promise<void>;
  withPatient?: boolean;
}): ReactNode {
  const [voiding, setVoiding] = useState<string | null>(null);
  const [act, setAct] = useState<{
    kind: "correct" | "isolation" | "resolve";
    on: Infection;
  } | null>(null);
  return (
    <>
      <ul className="plain">
        {infections.map((i) => (
          <li key={i.id} data-infection={i.site} className={i.voidedAt ? "voided" : undefined}>
            <div className="row-top">
              <strong>
                {t(`qual.site.${i.site}`)}
                {i.siteNote ? ` : ${i.siteNote}` : ""}
              </strong>
              <span className="row-flags">
                <IsolationFlags kinds={i.isolation ? [i.isolation] : undefined} />
                {i.resolvedOn && <span className="flag ok">{t("qual.resolved")}</span>}
              </span>
            </div>
            {withPatient && (
              <p>
                {i.patient?.name} <span className="code">{i.patient?.identifier}</span> ·{" "}
                {i.inBed ? [i.ward, i.bedCode].filter(Boolean).join(" · ") : t("qual.leftBed")}
              </p>
            )}
            <p className="muted">
              {[
                t("qual.detected", { day: showDate(i.detectedOn) }),
                i.germ,
                t(
                  i.hospitalAcquired === null
                    ? "qual.acquired.unknown"
                    : i.hospitalAcquired
                      ? "qual.acquired.yes"
                      : "qual.acquired.no",
                ),
                i.isolatedAt && t("qual.isolatedSince", { at: showTime(i.isolatedAt) }),
                i.resolvedOn && t("qual.resolvedOn", { day: showDate(i.resolvedOn) }),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {i.note && <p>{i.note}</p>}
            {i.voidedAt && (
              <span className="void-reason">{t("care.voided", { why: i.voidReason ?? "" })}</span>
            )}
            <details>
              <summary>{t("qual.history")}</summary>
              <ul className="plain">
                {i.events.map((e, k) => (
                  <li key={k}>
                    {t(`qual.infection.event.${e.kind}`)}
                    {e.kind === "isolated" && e.note ? ` : ${t(`qual.isolation.${e.note}`)}` : ""}
                    {(e.kind === "isolation_ended" || e.kind === "voided") && e.note
                      ? ` : ${e.note}`
                      : ""}{" "}
                    <span className="muted">
                      {showTime(e.at)} · {e.by}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
            {!i.voidedAt && (
              <div className="actions">
                {!i.resolvedOn && (
                  <>
                    <button onClick={() => setAct({ kind: "isolation", on: i })}>
                      {t(i.isolation ? "qual.isolation.change" : "qual.isolation.start")}
                    </button>
                    <button onClick={() => setAct({ kind: "resolve", on: i })}>
                      {t("qual.resolve")}
                    </button>
                  </>
                )}
                <button onClick={() => setAct({ kind: "correct", on: i })}>
                  {t("qual.correct")}
                </button>
                <button className="ghost" onClick={() => setVoiding(i.id)}>
                  {t("care.void")}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {act && (
        <InfectionDialog
          key={`${act.kind}${act.on.id}`}
          kind={act.kind}
          infection={act.on}
          onClose={() => setAct(null)}
          onDone={onChanged}
        />
      )}
      <VoidDialog
        path={voiding && `/api/quality/infections/${voiding}/void`}
        onClose={() => setVoiding(null)}
        onDone={onChanged}
      />
    </>
  );
}

function InfectionDialog({
  kind,
  infection,
  onClose,
  onDone,
}: {
  kind: "correct" | "isolation" | "resolve";
  infection: Infection;
  onClose: () => void;
  onDone: () => Promise<void>;
}): ReactNode {
  const [values, setValues] = useState<Values>(() =>
    inputs(INFECTION_FIELDS, infection as unknown as Values),
  );
  const [isolation, setIsolation] = useState(infection.isolation ?? "");
  const [reason, setReason] = useState("");
  const [day, setDay] = useState(todayLocal);
  const [error, setError] = useState<unknown>(null);
  const why =
    kind === "correct"
      ? problem(values)
      : kind === "resolve"
        ? !day
          ? t("why.fields")
          : null
        : isolation === (infection.isolation ?? "")
          ? t("why.nothingChanged")
          : !isolation && !reason.trim()
            ? t("why.isolationEnd")
            : null;
  const save = async (): Promise<void> => {
    setError(null);
    const at = `/api/quality/infections/${infection.id}`;
    try {
      if (kind === "correct")
        await api(at, { method: "PUT", body: sendValues(INFECTION_FIELDS, values) });
      else if (kind === "resolve")
        await api(`${at}/resolve`, { method: "POST", body: { resolvedOn: day } });
      else
        await api(`${at}/isolation`, {
          method: "POST",
          body: { isolation: isolation || null, reason: reason.trim() || null },
        });
      onClose();
      await onDone();
    } catch (e) {
      setError(e);
    }
  };
  const title = t(
    kind === "correct" ? "qual.correct" : kind === "resolve" ? "qual.resolve" : "qual.isolation",
  );
  return (
    <Modal title={title} describe={t(`qual.infection.${kind}Help`)} onClose={onClose}>
      <div className="form">
        {kind === "correct" && (
          <Fields
            fields={INFECTION_FIELDS}
            values={values}
            onChange={setValues}
            wrong={invalidFields(error)}
          />
        )}
        {kind === "resolve" && (
          <label>
            {t("qual.resolve.day")}
            <input type="date" value={day} onChange={(e) => setDay(e.target.value)} />
          </label>
        )}
        {kind === "isolation" && (
          <>
            <label>
              {t("qual.isolation")}
              <select value={isolation} onChange={(e) => setIsolation(e.target.value)}>
                <option value="">{t("qual.isolation.none")}</option>
                {ISOLATIONS.map((k) => (
                  <option key={k} value={k}>
                    {t(`qual.isolation.${k}`)}
                  </option>
                ))}
              </select>
            </label>
            {!isolation && (
              <label>
                {t("qual.isolation.whyEnd")}
                <input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
              </label>
            )}
          </>
        )}
        <ErrorBox error={error} />
        <div className="actions end">
          <button onClick={onClose}>{t("common.cancel")}</button>
          <Btn className="primary" why={why} onClick={() => void save()}>
            {t("common.save")}
          </Btn>
        </div>
      </div>
    </Modal>
  );
}
