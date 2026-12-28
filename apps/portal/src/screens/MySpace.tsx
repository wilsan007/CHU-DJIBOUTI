import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, untilLoaded } from "../api.ts";
import { showDay } from "../inpatient.tsx";
import { t } from "../i18n.ts";
import { Planning } from "./Planning.tsx";
import { Btn, Empty, ErrorBox, Notice, PageHead, Skeleton } from "../ui.tsx";
import { EquipmentFaults } from "./EquipmentFaults.tsx";
import { IncidentReport, MyActions } from "./IncidentReport.tsx";

interface Mine {
  member: {
    name: string;
    matricule: string;
    category: string;
    jobTitle: string;
    departmentCode: string | null;
  };
  shifts: { id: string; departmentCode: string; kind: string; startsAt: string; endsAt: string }[];
  leaves: { id: string; kind: string; startsOn: string; endsOn: string; status: string }[];
}

const localDay = (iso: string): string =>
  new Date(new Date(iso).getTime() + 3 * 3600_000).toISOString().slice(0, 10);
const localHour = (iso: string): string =>
  new Date(new Date(iso).getTime() + 3 * 3600_000).toISOString().slice(11, 16);

const dayName = (iso: string): string =>
  new Date(iso).toLocaleDateString(document.documentElement.lang === "ar" ? "ar" : "fr-FR", {
    timeZone: "Africa/Djibouti",
    weekday: "long",
  });

/** Espace de chaque agent : mes gardes, mes congés et ma demande de congé. */
export function MySpace(): ReactNode {
  const [mine, setMine] = useState<Mine | null | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const [f, setF] = useState({ kind: "annual", startsOn: "", endsOn: "", reason: "" });

  const read = useCallback(async () => {
    // Réponse vide (204) : ce compte n'a pas de fiche du personnel.
    setMine((await api<Mine | null>("/api/staff/me")) ?? null);
  }, []);
  const load = useCallback(() => read().catch(setError), [read]);
  useEffect(() => untilLoaded(read, setError), [read]);

  const request = async (): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      await api("/api/staff/me/leaves", {
        method: "POST",
        body: {
          kind: f.kind,
          startsOn: f.startsOn,
          endsOn: f.endsOn,
          ...(f.reason ? { reason: f.reason } : {}),
        },
      });
      setNotice(t("staff.leave.requested"));
      setF({ ...f, startsOn: "", endsOn: "", reason: "" });
      await load();
    } catch (e) {
      setError(e);
    }
  };
  const cancel = async (id: string): Promise<void> => {
    setError(null);
    try {
      await api(`/api/staff/me/leaves/${id}/cancel`, { method: "POST" });
      await load();
    } catch (e) {
      setError(e);
    }
  };

  return (
    <section>
      <PageHead title={t("nav.mySpace")} />
      <div className="stack">
        <MyActions />
        <ErrorBox error={error} />
        <Notice>{notice}</Notice>
        {mine === undefined && !error && <Skeleton rows={5} />}
        {mine === null && (
          <div className="card">
            <Empty icon="user">{t("staff.me.noRecord")}</Empty>
          </div>
        )}
        {mine && <Planning mine />}
        {mine && (
          <div className="cols wide-first">
            <div className="card" data-my-record={mine.member.matricule}>
              <h2>
                {mine.member.name} <span className="muted code">{mine.member.matricule}</span>
              </h2>
              <p className="muted">
                {t(`staff.cat.${mine.member.category}`)} · {mine.member.jobTitle}
              </p>
              <h3>{t("staff.me.shifts")}</h3>
              {mine.shifts.length === 0 && <Empty icon="mySpace">{t("staff.me.noShifts")}</Empty>}
              <ul className="plain" data-my-shifts>
                {mine.shifts.map((s) => (
                  <li key={s.id} className="item">
                    <strong className="shift-day">{dayName(s.startsAt)}</strong>
                    <span className="grow">
                      {showDay(localDay(s.startsAt))} · {localHour(s.startsAt)}–
                      {localHour(s.endsAt)}
                    </span>
                    <span className="badge">{s.departmentCode}</span>
                    <span className="muted">{t(`staff.roster.kind.${s.kind}`)}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="card form">
              <h2>{t("staff.me.leaves")}</h2>
              <ul className="plain" data-my-leaves>
                {mine.leaves.map((l) => (
                  <li key={l.id} className="item" data-leave-status={l.status}>
                    <span className="grow">
                      <strong>{t(`staff.leave.kind.${l.kind}`)}</strong>
                      <br />
                      <span className="muted">
                        {t("common.period", { from: l.startsOn, to: l.endsOn })}
                      </span>
                    </span>
                    <span className={l.status === "approved" ? "flag ok" : "badge"}>
                      {t(`staff.leave.status.${l.status}`)}
                    </span>
                    {(l.status === "requested" || l.status === "approved") && (
                      <button className="ghost" onClick={() => void cancel(l.id)}>
                        {t("staff.leave.cancel")}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              <h3>{t("staff.leave.new")}</h3>
              <label>
                {t("staff.leave.kind")}
                <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
                  {["annual", "sick", "maternity", "unpaid", "other"].map((k) => (
                    <option key={k} value={k}>
                      {t(`staff.leave.kind.${k}`)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t("staff.leave.from")}
                <input
                  type="date"
                  value={f.startsOn}
                  onChange={(e) => setF({ ...f, startsOn: e.target.value })}
                />
              </label>
              <label>
                {t("staff.leave.to")}
                <input
                  type="date"
                  value={f.endsOn}
                  onChange={(e) => setF({ ...f, endsOn: e.target.value })}
                />
              </label>
              <label>
                {t("common.reason")}
                <input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
              </label>
              <Btn
                className="primary"
                why={!f.startsOn || !f.endsOn ? t("why.fields") : null}
                onClick={() => void request()}
              >
                {t("staff.leave.request")}
              </Btn>
            </div>
          </div>
        )}
        <EquipmentFaults />
        <IncidentReport />
      </div>
    </section>
  );
}
