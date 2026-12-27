import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { showTime } from "../care.tsx";
import { label, t } from "../i18n.ts";
import { openScreen } from "../nav.ts";
import {
  Btn,
  Callout,
  Empty,
  ErrorBox,
  Notice,
  ScrollTable,
  Skeleton,
  fdj,
  useLive,
  useLiveFor,
} from "../ui.tsx";

/** P5-04, côté services : signaler une panne, suivre la réponse, voir les appareils que l'on ne peut pas utiliser. */

export interface Department {
  code: string;
  nameFr: string;
  nameAr: string;
}
export function useDepartments(): Department[] {
  const live = useLive(
    useCallback(
      async () =>
        (await api<{ departments: Department[] }>("/api/biomedical/departments")).departments,
      [],
    ),
  );
  return live.data ?? [];
}
export const departmentName = (list: readonly Department[], code: string): string => {
  const d = list.find((x) => x.code === code);
  return d ? label(d.nameFr, d.nameAr) : code;
};

interface Equipment {
  id: string;
  number: string;
  name: string;
  location: string | null;
  status: "in_service" | "out_of_service";
  reported: boolean;
}
interface Mine {
  number: string;
  equipment: string;
  unusable: boolean;
  status: string;
  reportedAt: string;
  answer: string | null;
}

export const STATUS_FLAG: Record<string, string> = {
  open: "flag abnormal",
  in_progress: "badge",
  waiting: "flag abnormal",
  done: "flag ok",
  cancelled: "flag",
};

const DEPARTMENT_KEY = "department.fault";
const lastDepartment = (): string => {
  try {
    return localStorage.getItem(DEPARTMENT_KEY) ?? "";
  } catch {
    return "";
  }
};
const EMPTY = { asset: "", name: "", description: "", usable: "" };

export function EquipmentFaults(): ReactNode {
  const departments = useDepartments();
  const [department, setDepartment] = useState(lastDepartment);
  const [f, setF] = useState(EMPTY);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const mine = useLive(
    useCallback(
      async () => (await api<{ reports: Mine[] }>("/api/biomedical/reports/mine")).reports,
      [],
    ),
    30_000,
  );
  const equipment = useLiveFor(
    useCallback(
      async () =>
        department
          ? (
              await api<{ equipment: Equipment[] }>(
                `/api/biomedical/equipment?department=${encodeURIComponent(department)}`,
              )
            ).equipment
          : [],
      [department],
    ),
  );
  // Service fermé depuis la dernière fois : on redemande.
  useEffect(() => {
    if (departments.length > 0 && !departments.some((d) => d.code === department))
      setDepartment("");
  }, [departments, department]);
  const pick = (code: string): void => {
    setDepartment(code);
    setF({ ...f, asset: "", name: "" });
    try {
      localStorage.setItem(DEPARTMENT_KEY, code);
    } catch {
      // sans importance
    }
  };
  const chosen = equipment.data?.find((e) => e.id === f.asset);
  const send = async (): Promise<void> => {
    setError(null);
    setNotice("");
    try {
      const res = await api<{ number: string; joined: boolean }>("/api/biomedical/reports", {
        method: "POST",
        body: {
          ...(f.asset === "other"
            ? { equipment: f.name, departmentCode: department }
            : { assetId: f.asset }),
          description: f.description,
          unusable: f.usable === "no",
        },
      });
      setNotice(
        t(res.joined ? "biomed.fault.joined" : "biomed.fault.sent", { number: res.number }),
      );
      setF(EMPTY);
      await Promise.all([mine.reload(), equipment.reload()]);
    } catch (e) {
      setError(e);
    }
  };
  const why = !department
    ? t("why.department")
    : !f.asset
      ? t("why.equipment")
      : f.asset === "other" && !f.name.trim()
        ? t("why.equipmentName")
        : f.description.trim().length < 5
          ? t("why.text", { n: 5 })
          : !f.usable
            ? t("why.usable")
            : null;
  return (
    <div className="cols" data-equipment-faults>
      <div className="card form">
        <h2>{t("biomed.fault.title")}</h2>
        <p className="muted">{t("biomed.fault.help")}</p>
        <label>
          {t("biomed.department")}
          <select value={department} onChange={(e) => pick(e.target.value)} data-fault-department>
            <option value="">{t("biomed.chooseDepartment")}</option>
            {departments.map((d) => (
              <option key={d.code} value={d.code}>
                {label(d.nameFr, d.nameAr)}
              </option>
            ))}
          </select>
        </label>
        {department && (
          <label>
            {t("biomed.asset")}
            <select
              value={f.asset}
              onChange={(e) => setF({ ...f, asset: e.target.value })}
              data-fault-asset
            >
              <option value="">{t("biomed.chooseAsset")}</option>
              {equipment.data?.map((e) => (
                <option key={e.id} value={e.id}>
                  {[e.name, e.location, e.number].filter(Boolean).join(" · ")}
                </option>
              ))}
              <option value="other">{t("biomed.fault.other")}</option>
            </select>
          </label>
        )}
        {chosen && (chosen.reported || chosen.status === "out_of_service") && (
          <Callout tone="warn">
            {t(chosen.reported ? "biomed.fault.already" : "biomed.fault.alreadyDown")}
          </Callout>
        )}
        {f.asset === "other" && (
          <label>
            {t("biomed.fault.name")}
            <input
              value={f.name}
              maxLength={120}
              onChange={(e) => setF({ ...f, name: e.target.value })}
              data-fault-name
            />
          </label>
        )}
        <label>
          {t("biomed.fault.what")}
          <textarea
            rows={3}
            maxLength={1000}
            value={f.description}
            onChange={(e) => setF({ ...f, description: e.target.value })}
            data-fault-text
          />
        </label>
        <label>
          {t("biomed.fault.usable")}
          <select
            value={f.usable}
            onChange={(e) => setF({ ...f, usable: e.target.value })}
            data-fault-usable
          >
            <option value="">{t("biomed.choose")}</option>
            <option value="no">{t("biomed.fault.usableNo")}</option>
            <option value="yes">{t("biomed.fault.usableYes")}</option>
          </select>
        </label>
        <ErrorBox error={error ?? equipment.error} />
        <Notice>{notice}</Notice>
        <div className="actions">
          <Btn className="primary" why={why} onClick={() => void send()} data-fault-send>
            {t("biomed.fault.send")}
          </Btn>
        </div>
      </div>
      <div className="card stack">
        <h2>{t("biomed.mine")}</h2>
        <ErrorBox error={mine.error} />
        {!mine.data && !mine.error && <Skeleton rows={3} />}
        {mine.data?.length === 0 && <Empty icon="biomedical">{t("biomed.mine.none")}</Empty>}
        {mine.data && mine.data.length > 0 && (
          <ul className="plain">
            {mine.data.map((r) => (
              <li key={r.number} data-my-fault={r.number}>
                <div className="row-top">
                  <strong>{r.equipment}</strong>
                  <span className={STATUS_FLAG[r.status]} data-status={r.status}>
                    {t(`biomed.status.${r.status}`)}
                  </span>
                </div>
                <p className="muted">
                  <span className="code">{r.number}</span> · {showTime(r.reportedAt)}
                </p>
                {r.answer && <p>{r.answer}</p>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** Appareils inutilisables du service, au-dessus de son travail. Rien à dire : rien d'affiché. */
export function EquipmentAlert({ department }: { department: string }): ReactNode {
  const live = useLiveFor(
    useCallback(
      async () =>
        (
          await api<{
            equipment: {
              number: string | null;
              name: string;
              location: string | null;
              since: string;
              waiting: boolean;
            }[];
          }>(`/api/biomedical/unusable?department=${encodeURIComponent(department)}`)
        ).equipment,
      [department],
    ),
    60_000,
  );
  // Une information de confort : si elle ne se charge pas, le travail du service continue.
  const down = live.data ?? [];
  if (down.length === 0) return null;
  return (
    <div data-equipment-down>
      <Callout tone="warn">
        <strong>{t("biomed.down", { n: down.length })}</strong>
        <ul>
          {down.map((e) => (
            <li key={`${e.number}${e.name}${e.since}`}>
              {[e.name, e.location, e.number].filter(Boolean).join(" · ")} (
              {t("biomed.since", { at: showTime(e.since) })}
              {e.waiting ? ` · ${t("biomed.status.waiting")}` : ""})
            </li>
          ))}
        </ul>
        <button onClick={() => openScreen("mySpace")} data-open-faults>
          {t("biomed.fault.title")}
        </button>
      </Callout>
    </div>
  );
}

export interface Summary {
  inService: number;
  outOfService: number;
  openFaults: number;
  waiting: number;
  lateMaintenance: number;
  costThisYear: number;
  byDepartment: { departmentCode: string; count: number }[];
}
/** Direction : des nombres, aucun nom d'agent ni d'appareil. */
export function EquipmentSummary(): ReactNode {
  const live = useLive(
    useCallback(() => api<Summary>("/api/biomedical/summary"), []),
    60_000,
  );
  const s = live.data;
  return (
    <div className="card stack" data-equipment-summary>
      <h2>{t("biomed.summary")}</h2>
      <ErrorBox error={live.error} />
      {!s && !live.error && <Skeleton rows={3} />}
      {s && s.inService + s.outOfService + s.openFaults === 0 && (
        <p className="muted">{t("biomed.summary.none")}</p>
      )}
      {s && s.inService + s.outOfService + s.openFaults > 0 && (
        <ScrollTable name={t("biomed.summary")}>
          <table className="table">
            <tbody>
              {(
                [
                  ["biomed.count.inService", s.inService],
                  ["biomed.count.down", s.outOfService],
                  ["biomed.count.open", s.openFaults],
                  ["biomed.count.waiting", s.waiting],
                  ["biomed.count.late", s.lateMaintenance],
                  ["biomed.count.cost", fdj(s.costThisYear)],
                ] as const
              ).map(([key, n]) => (
                <tr key={key} data-count={key}>
                  <th scope="row">{t(key)}</th>
                  <td className="num nowrap">
                    {n}
                    {key === "biomed.count.down" && s.byDepartment.length > 0 && (
                      <span className="muted">
                        {" "}
                        ({s.byDepartment.map((d) => `${d.departmentCode} ${d.count}`).join(", ")})
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      )}
    </div>
  );
}
