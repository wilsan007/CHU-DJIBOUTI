import { useCallback, useState, type ReactNode } from "react";
import { MISSION_FLAG, type MissionStatus } from "../ambulance.tsx";
import { api } from "../api.ts";
import { showTime } from "../care.tsx";
import { t } from "../i18n.ts";
import { Btn, Empty, ErrorBox, Notice, Skeleton, Split, useLive } from "../ui.tsx";

export type VehicleStatus = "in_service" | "out_of_service" | "retired";
export interface Vehicle {
  id: string;
  name: string;
  plate: string;
  equipment: string | null;
  status: VehicleStatus;
  reason: string | null;
  mission: { id: string; number: string; status: MissionStatus } | null;
}
interface Card extends Omit<Vehicle, "mission" | "reason"> {
  states: { status: VehicleStatus; reason: string | null; by: string; at: string }[];
  missions: {
    id: string;
    number: string;
    status: MissionStatus;
    calledAt: string;
    distanceKm: number | null;
  }[];
}
const FLAG: Record<VehicleStatus, string> = {
  in_service: "flag ok",
  out_of_service: "flag critical",
  retired: "flag",
};

/** Le parc : ajouter, corriger, sortir du service avec un motif. */
export function AmbulanceVehicles({
  vehicles,
  onChanged,
}: {
  vehicles: Vehicle[] | null;
  onChanged: () => Promise<void>;
}): ReactNode {
  const [picked, setPicked] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  return (
    <div className="stack">
      <Notice>{notice}</Notice>
      <Split
        picked={picked}
        list={
          <div className="stack">
            <div className="actions">
              <button className="primary" onClick={() => setPicked("new")} data-vehicle-new>
                {t("amb.vehicle.add")}
              </button>
            </div>
            {!vehicles && <Skeleton rows={3} />}
            {vehicles?.length === 0 && <Empty icon="ambulance">{t("amb.fleet.none")}</Empty>}
            <ul className="list">
              {vehicles?.map((v) => (
                <li key={v.id} data-vehicle-row={v.name}>
                  <button
                    className={picked === v.id ? "row active" : "row"}
                    aria-current={picked === v.id ? "true" : undefined}
                    onClick={() => setPicked(v.id)}
                  >
                    <span className="row-top">
                      <strong>{v.name}</strong>
                      <span className="code" dir="ltr">
                        {v.plate}
                      </span>
                    </span>
                    {v.equipment && <span className="muted clip">{v.equipment}</span>}
                    <span className="row-flags">
                      <span className={FLAG[v.status]}>{t(`amb.vehicle.${v.status}`)}</span>
                      {v.mission && (
                        <span className="badge go">
                          {t("amb.onMission", { number: v.mission.number })}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        }
      >
        {picked === "new" ? (
          <VehicleForm
            onSaved={async (v) => {
              setNotice(t("amb.vehicle.added", { name: v.name }));
              setPicked(v.id);
              await onChanged();
            }}
          />
        ) : picked ? (
          <VehicleCard
            key={picked}
            id={picked}
            mission={vehicles?.find((v) => v.id === picked)?.mission?.number ?? null}
            onChanged={onChanged}
          />
        ) : (
          <Empty icon="ambulance" big>
            {t("amb.vehicle.pick")}
          </Empty>
        )}
      </Split>
    </div>
  );
}

function VehicleForm({
  vehicle,
  onSaved,
}: {
  vehicle?: Card;
  onSaved: (v: Vehicle) => Promise<void>;
}): ReactNode {
  const [f, setF] = useState({
    name: vehicle?.name ?? "",
    plate: vehicle?.plate ?? "",
    equipment: vehicle?.equipment ?? "",
  });
  const [error, setError] = useState<unknown>(null);
  const save = async (): Promise<void> => {
    setError(null);
    try {
      const saved = await api<Vehicle>(
        vehicle ? `/api/ambulance/vehicles/${vehicle.id}` : "/api/ambulance/vehicles",
        {
          method: vehicle ? "PUT" : "POST",
          body: { name: f.name, plate: f.plate, equipment: f.equipment.trim() || null },
        },
      );
      await onSaved(saved);
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="form" data-vehicle-form>
      <h2>{t(vehicle ? "amb.vehicle.edit" : "amb.vehicle.add")}</h2>
      <div className="fields">
        <label>
          {t("amb.vehicle.name")} *
          <input
            maxLength={60}
            value={f.name}
            onChange={(e) => setF({ ...f, name: e.target.value })}
            data-field="name"
          />
        </label>
        <label>
          {t("amb.vehicle.plate")} *
          <input
            maxLength={20}
            value={f.plate}
            onChange={(e) => setF({ ...f, plate: e.target.value })}
            data-field="plate"
          />
        </label>
        <label className="full">
          {t("amb.vehicle.equipment")}
          <input
            maxLength={500}
            value={f.equipment}
            onChange={(e) => setF({ ...f, equipment: e.target.value })}
            data-field="equipment"
          />
        </label>
      </div>
      <ErrorBox error={error} />
      <div className="actions">
        <Btn
          className="primary"
          why={f.name.trim() && f.plate.trim() ? null : t("why.vehicleFields")}
          onClick={() => void save()}
          data-save-vehicle
        >
          {t("common.save")}
        </Btn>
      </div>
    </div>
  );
}

function VehicleCard({
  id,
  mission,
  onChanged,
}: {
  id: string;
  mission: string | null;
  onChanged: () => Promise<void>;
}): ReactNode {
  const live = useLive(useCallback(() => api<Card>(`/api/ambulance/vehicles/${id}`), [id]));
  const [status, setStatus] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const v = live.data;
  if (!v) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={5} />;
  const done = async (message: string): Promise<void> => {
    setNotice(message);
    await Promise.all([live.reload(), onChanged()]);
  };
  const change = async (): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      await api(`/api/ambulance/vehicles/${id}/status`, {
        method: "POST",
        body: { status, reason },
      });
      setStatus("");
      setReason("");
      await done(t("amb.vehicle.changed"));
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="stack" data-vehicle-card={v.name} data-status={v.status}>
      <Notice>{notice}</Notice>
      <VehicleForm vehicle={v} onSaved={() => done(t("care.saved"))} />
      <div className="form">
        <h3>
          {t("amb.vehicle.state")} :{" "}
          <span className={FLAG[v.status]}>{t(`amb.vehicle.${v.status}`)}</span>
        </h3>
        <div className="fields">
          <label>
            {t("amb.vehicle.newState")}
            <select value={status} onChange={(e) => setStatus(e.target.value)} data-new-state>
              <option value="">{t("biomed.choose")}</option>
              {(["in_service", "out_of_service", "retired"] as const)
                .filter((s) => s !== v.status)
                .map((s) => (
                  <option key={s} value={s}>
                    {t(`amb.vehicle.${s}`)}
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
              mission
                ? t("why.vehicleOut", { number: mission })
                : !status
                  ? t("why.state")
                  : reason.trim().length < 5
                    ? t("why.reason", { n: 5 })
                    : null
            }
            onClick={() => void change()}
            data-state-save
          >
            {t("amb.vehicle.change")}
          </Btn>
        </div>
        <ul className="plain" data-vehicle-states>
          {v.states.map((s) => (
            <li key={s.at}>
              {t(`amb.vehicle.${s.status}`)}
              {s.reason ? ` : ${s.reason}` : ""}{" "}
              <span className="muted">
                {showTime(s.at)} · {s.by}
              </span>
            </li>
          ))}
        </ul>
      </div>
      {v.missions.length > 0 && (
        <div>
          <h3>{t("amb.vehicle.missions")}</h3>
          <ul className="plain">
            {v.missions.map((m) => (
              <li key={m.id}>
                <span className="code">{m.number}</span> {showTime(m.calledAt)}{" "}
                <span className={MISSION_FLAG[m.status]}>{t(`amb.status.${m.status}`)}</span>
                {m.distanceKm !== null ? ` ${t("amb.km", { n: m.distanceKm })}` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
