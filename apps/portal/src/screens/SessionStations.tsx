import { useState, type ReactNode } from "react";
import { api, can } from "../api.ts";
import { t } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import { KINDS, type Kind, type Station } from "../sessions.tsx";
import { Btn, Empty, ErrorBox, Notice, Skeleton, Split } from "../ui.tsx";

/** Postes de dialyse et fauteuils : nom, panne, retrait. */

const FLAG = {
  in_service: "flag ok",
  out_of_service: "flag abnormal",
  retired: "flag",
} as const;

export function Stations({
  stations,
  onChanged,
}: {
  stations: Station[] | null;
  onChanged: () => Promise<void>;
}): ReactNode {
  const [picked, setPicked] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const station = stations?.find((s) => s.id === picked);
  const saved = async (s: Station, message: string): Promise<void> => {
    await onChanged();
    setPicked(s.id);
    setNotice(message);
  };
  return (
    <Split
      picked={picked}
      list={
        <>
          <h2>{t("ses.tab.stations")}</h2>
          {can("session:plan") && (
            <button
              onClick={() => {
                setNotice("");
                setPicked("new");
              }}
              data-station-new
            >
              <Icon name="plus" size={18} />
              {t("ses.station.add")}
            </button>
          )}
          {!stations && <Skeleton rows={4} />}
          {stations?.length === 0 && <Empty icon="sessions">{t("ses.station.none")}</Empty>}
          <ul className="list">
            {stations?.map((s) => (
              <li key={s.id} data-station-row={s.name}>
                <button
                  className={picked === s.id ? "row active" : "row"}
                  aria-current={picked === s.id ? "true" : undefined}
                  onClick={() => {
                    setNotice("");
                    setPicked(s.id);
                  }}
                >
                  <span className="row-top">
                    <strong>{s.name}</strong>
                    <span className={FLAG[s.status]}>{t(`ses.station.${s.status}`)}</span>
                  </span>
                  <span className="muted">
                    {t(`ses.kind.${s.kind}`)}
                    {s.statusReason ? ` · ${s.statusReason}` : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      }
    >
      {picked === "new" || station ? (
        <div className="stack" key={picked} data-station-card={station?.name ?? "new"}>
          <Notice>{notice}</Notice>
          <StationForm station={station} onSaved={(s) => saved(s, t("care.saved"))} />
          {station && can("session:plan") && (
            <StationState
              key={station.status}
              station={station}
              onSaved={(s) =>
                saved(
                  s,
                  s.toMove ? t("ses.station.toMove", { n: s.toMove }) : t("amb.vehicle.changed"),
                )
              }
            />
          )}
        </div>
      ) : (
        <Empty icon="sessions" big>
          {t("ses.station.pick")}
        </Empty>
      )}
    </Split>
  );
}

function StationForm({
  station,
  onSaved,
}: {
  station: Station | undefined;
  onSaved: (s: Station) => Promise<void>;
}): ReactNode {
  const [f, setF] = useState({
    kind: (station?.kind ?? "dialysis") as Kind,
    name: station?.name ?? "",
    note: station?.note ?? "",
  });
  const [error, setError] = useState<unknown>(null);
  const save = async (): Promise<void> => {
    setError(null);
    try {
      await onSaved(
        await api<Station>(
          station ? `/api/sessions/stations/${station.id}` : "/api/sessions/stations",
          {
            method: station ? "PUT" : "POST",
            body: { kind: f.kind, name: f.name.trim(), note: f.note.trim() || null },
          },
        ),
      );
    } catch (e) {
      setError(e);
    }
  };
  const mine = can("session:plan");
  return (
    <div className="form" data-station-form>
      <h2>{station ? station.name : t("ses.station.add")}</h2>
      {station ? (
        <p className="muted">{t(`ses.kind.${station.kind}`)}</p>
      ) : (
        <div className="segmented" role="radiogroup" aria-label={t("ses.kind")}>
          {KINDS.map((k) => (
            <label key={k}>
              <input
                type="radio"
                name="station-kind"
                value={k}
                checked={f.kind === k}
                onChange={() => setF({ ...f, kind: k })}
              />
              {t(`ses.kind.${k}`)}
            </label>
          ))}
        </div>
      )}
      <div className="fields">
        <label>
          {t("ses.station.name")} *
          <input
            maxLength={60}
            value={f.name}
            readOnly={!mine}
            onChange={(e) => setF({ ...f, name: e.target.value })}
            data-field="name"
          />
        </label>
        <label className="full">
          {t("ses.station.note")}
          <input
            maxLength={300}
            value={f.note}
            readOnly={!mine}
            onChange={(e) => setF({ ...f, note: e.target.value })}
            data-field="note"
          />
        </label>
      </div>
      <ErrorBox error={error} />
      {mine && (
        <div className="actions">
          <Btn
            className="primary"
            why={f.name.trim() ? null : t("why.stationName")}
            onClick={() => void save()}
            data-save-station
          >
            {t("common.save")}
          </Btn>
        </div>
      )}
    </div>
  );
}

function StationState({
  station,
  onSaved,
}: {
  station: Station;
  onSaved: (s: Station & { toMove: number }) => Promise<void>;
}): ReactNode {
  const [status, setStatus] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<unknown>(null);
  const change = async (): Promise<void> => {
    setError(null);
    try {
      await onSaved(
        await api<Station & { toMove: number }>(`/api/sessions/stations/${station.id}/status`, {
          method: "POST",
          body: { status, reason: reason.trim() },
        }),
      );
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="form">
      <h3>
        {t("amb.vehicle.state")} :{" "}
        <span className={FLAG[station.status]} data-state={station.status}>
          {t(`ses.station.${station.status}`)}
        </span>
      </h3>
      <div className="fields">
        <label>
          {t("amb.vehicle.newState")}
          <select value={status} onChange={(e) => setStatus(e.target.value)} data-new-state>
            <option value="">{t("biomed.choose")}</option>
            {(["in_service", "out_of_service", "retired"] as const)
              .filter((s) => s !== station.status)
              .map((s) => (
                <option key={s} value={s}>
                  {t(`ses.station.${s}`)}
                </option>
              ))}
          </select>
        </label>
        <label>
          {t("common.reason")}
          <input
            maxLength={300}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            data-state-reason
          />
        </label>
      </div>
      <ErrorBox error={error} />
      <div className="actions">
        <Btn
          why={
            !status ? t("why.state") : reason.trim().length < 5 ? t("why.reason", { n: 5 }) : null
          }
          onClick={() => void change()}
          data-state-save
        >
          {t("amb.vehicle.change")}
        </Btn>
      </div>
    </div>
  );
}
