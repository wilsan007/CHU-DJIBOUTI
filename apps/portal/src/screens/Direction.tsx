import { useCallback, useState, type ReactNode } from "react";
import { api, can } from "../api.ts";
import { Trend, type Point } from "../charts.tsx";
import { label, t } from "../i18n.ts";
import { Icon, Isobaths } from "../icons.tsx";
import { Revenue } from "../Revenue.tsx";
import { Callout, ErrorBox, PageHead, ScrollTable, Skeleton, fdj, useLive } from "../ui.tsx";
import { DebtSummary, HeldExits } from "./DirectionDebts.tsx";
import { AmbulanceSummary } from "../ambulance.tsx";
import { QualitySummary } from "../quality.tsx";
import { IncidentReport } from "./IncidentReport.tsx";
import { EquipmentSummary } from "./EquipmentFaults.tsx";

interface Dashboard {
  date: string;
  activity: Record<string, number>;
  revenue: {
    collected: number;
    byMethod: Record<string, { count: number; amount: number }>;
    creditNotes: { count: number; amount: number };
    net: number;
  };
  stock: {
    belowThreshold: number;
    expiredLots: number;
    expiringLots: number;
    openShortfalls: number;
  };
  waiting: {
    waitingNow: number;
    averageWaitMinutes: number | null;
    byDepartment: { department: string; called: number; averageWaitMinutes: number | null }[];
  };
  results: {
    pendingRequests: number;
    completedToday: number;
    averageTurnaroundMinutes: number | null;
    /** Absent des API antérieures. */
    oldestPendingMinutes?: number | null;
  };
  hospitalization: {
    totalBeds: number;
    occupiedBeds: number;
    admittedToday: number;
    dischargedToday: number;
  };
  staff: {
    active: number;
    patientContact: number;
    onLeaveToday: number;
    onDutyNow: Record<string, number>;
  };
}

interface TrendDay {
  date: string;
  admissions: number;
  consultationsClosed: number;
  collected: number;
  creditNotes: number;
  net: number;
  labCompleted: number;
  averageWaitMinutes: number | null;
}

/** Un chiffre et son nom. `data-tile` ne contient que la valeur : jamais de calcul ajouté à côté. */
function Tile({
  id,
  label,
  value,
  tone,
  children,
}: {
  id: string;
  label: string;
  value: ReactNode;
  tone?: "alert" | "quiet" | undefined;
  children?: ReactNode;
}): ReactNode {
  return (
    <div className={tone ? `tile ${tone}` : "tile"} data-tile={id}>
      <span className="tile-label">{label}</span>
      <span className="tile-value">{value}</span>
      {children}
    </div>
  );
}

const minutes = (v: number | null | undefined): string =>
  v === null || v === undefined
    ? t("direction.none")
    : t("direction.minutes", { n: v.toLocaleString("fr-FR") });
const djiboutiDay = (at = Date.now()): string =>
  new Date(at + 3 * 3600_000).toISOString().slice(0, 10);
const shift = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

interface DepartmentStat {
  code: string;
  nameFr: string;
  nameAr: string;
  consultations: number;
  actsCompleted: number;
  avgPaymentToDoneMinutes: number | null;
}

/** P9-08 : chiffres agrégés par service et par période, sans aucun nom de patient. */
function DepartmentStats(): ReactNode {
  const today = djiboutiDay();
  const [from, setFrom] = useState(() => shift(today, -29));
  const [to, setTo] = useState(today);
  const live = useLive(
    useCallback(
      () =>
        api<{ from: string; to: string; departments: DepartmentStat[] }>(
          `/api/dashboard/departments?from=${from}&to=${to}`,
        ),
      [from, to],
    ),
    60_000,
  );
  const rows = live.data?.departments ?? [];
  return (
    <div className="card" data-department-stats>
      <h2>{t("direction.departments")}</h2>
      <p className="muted">{t("direction.departments.help")}</p>
      <div className="inline">
        <label>
          {t("direction.departments.from")}
          <input
            type="date"
            value={from}
            max={to}
            onChange={(e) => e.target.value && setFrom(e.target.value)}
          />
        </label>
        <label>
          {t("direction.departments.to")}
          <input
            type="date"
            value={to}
            min={from}
            max={today}
            onChange={(e) => e.target.value && setTo(e.target.value)}
          />
        </label>
      </div>
      <ErrorBox error={live.error} />
      {!live.data && !live.error && <Skeleton rows={4} />}
      {live.data && (
        <ScrollTable>
          <table className="table">
            <thead>
              <tr>
                <th>{t("direction.departments.department")}</th>
                <th>{t("direction.departments.consultations")}</th>
                <th>{t("direction.departments.acts")}</th>
                <th>{t("direction.departments.delay")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.code} data-department-stats-row={x.code}>
                  <td>
                    <span className="code">{x.code}</span> {label(x.nameFr, x.nameAr)}
                  </td>
                  <td>{x.consultations}</td>
                  <td>{x.actsCompleted}</td>
                  <td>{minutes(x.avgPaymentToDoneMinutes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      )}
    </div>
  );
}

/** Tableau de bord de direction : uniquement des chiffres agrégés, jamais un dossier de patient. */
export function Direction(): ReactNode {
  const [date, setDate] = useState(() => djiboutiDay());
  const today = djiboutiDay();
  const live = useLive(
    useCallback(() => api<Dashboard>(`/api/dashboard?date=${date}`), [date]),
    30_000,
  );
  const trends = useLive(
    useCallback(
      async () =>
        (await api<{ days: TrendDay[] }>(`/api/dashboard/trends?date=${date}&days=14`)).days,
      [date],
    ),
    300_000,
  );
  const d = live.data;
  return (
    <section className="direction">
      <PageHead
        title={t("direction.title")}
        sub={
          live.at &&
          t("direction.updated", {
            time: live.at.toLocaleTimeString("fr-FR", {
              timeZone: "Africa/Djibouti",
              hour: "2-digit",
              minute: "2-digit",
            }),
          })
        }
      >
        <button
          className="icon-btn"
          aria-label={t("direction.previousDay")}
          title={t("direction.previousDay")}
          onClick={() => setDate(shift(date, -1))}
        >
          <Icon name="back" />
        </button>
        <input
          type="date"
          aria-label={t("direction.date")}
          value={date}
          onChange={(e) => e.target.value && setDate(e.target.value)}
        />
        <button
          className="icon-btn"
          aria-label={t("direction.nextDay")}
          title={t("direction.nextDay")}
          disabled={date >= today}
          onClick={() => setDate(shift(date, 1))}
        >
          <Icon name="forward" />
        </button>
        {date !== today && <button onClick={() => setDate(today)}>{t("direction.today")}</button>}
      </PageHead>
      {can("stay:exit-unpaid") && <HeldExits />}
      <ErrorBox error={live.error} />
      {!d && !live.error && <Skeleton rows={6} />}
      {d && (
        <div className={d.date === date ? "dash" : "dash stale"}>
          <div className="hero abyss">
            <Isobaths />
            <Tile
              id="collected"
              label={t("direction.revenue.collected")}
              value={fdj(d.revenue.collected)}
            />
            <Tile
              id="admissions"
              label={t("direction.admissions")}
              value={d.activity.admissions ?? 0}
            />
            <Tile id="waitingNow" label={t("direction.waiting.now")} value={d.waiting.waitingNow} />
            <Tile
              id="occupiedBeds"
              label={t("direction.beds.occupied")}
              value={
                <bdi dir="ltr">{`${d.hospitalization.occupiedBeds} / ${d.hospitalization.totalBeds}`}</bdi>
              }
            >
              <Beds taken={d.hospitalization.occupiedBeds} total={d.hospitalization.totalBeds} />
            </Tile>
          </div>

          <Vigilance d={d} />

          <Trends days={trends.data} error={trends.error} />

          <div className="dash-cols">
            <div className="card">
              <h2>{t("direction.activity")}</h2>
              <div className="tiles">
                {(
                  [
                    "consultationsClosed",
                    "ordersPlaced",
                    "ordersReleased",
                    "dispensations",
                    "labRequestsCreated",
                  ] as const
                ).map((k) => (
                  <Tile key={k} id={k} label={t(`direction.${k}`)} value={d.activity[k] ?? 0} />
                ))}
              </div>
            </div>

            <div className="card">
              <h2>{t("direction.revenue")}</h2>
              <div className="tiles">
                <Tile id="net" label={t("direction.revenue.net")} value={fdj(d.revenue.net)} />
                <Tile
                  id="credits"
                  label={t("direction.revenue.credits")}
                  value={fdj(d.revenue.creditNotes.amount)}
                />
              </div>
              <Methods byMethod={d.revenue.byMethod} />
            </div>

            <div className="card">
              <h2>{t("direction.waiting")}</h2>
              <div className="tiles">
                <Tile
                  id="averageWait"
                  label={t("direction.waiting.avg")}
                  value={minutes(d.waiting.averageWaitMinutes)}
                />
                <Tile
                  id="pendingResults"
                  label={t("direction.results.pending")}
                  value={d.results.pendingRequests}
                />
                <Tile
                  id="turnaround"
                  label={t("direction.results.turnaround")}
                  value={minutes(d.results.averageTurnaroundMinutes)}
                />
                {d.results.oldestPendingMinutes !== undefined && (
                  <Tile
                    id="oldestPending"
                    label={t("direction.results.oldest")}
                    value={minutes(d.results.oldestPendingMinutes)}
                  />
                )}
              </div>
            </div>

            <div className="card">
              <h2>{t("direction.beds")}</h2>
              <div className="tiles">
                <Tile
                  id="admittedToday"
                  label={t("direction.beds.admittedToday")}
                  value={d.hospitalization.admittedToday}
                />
                <Tile
                  id="dischargedToday"
                  label={t("direction.beds.dischargedToday")}
                  value={d.hospitalization.dischargedToday}
                />
              </div>
            </div>

            <div className="card">
              <h2>{t("direction.staff")}</h2>
              <div className="tiles">
                <Tile id="staffActive" label={t("direction.staff.active")} value={d.staff.active} />
                <Tile
                  id="staffContact"
                  label={t("direction.staff.patientContact")}
                  value={d.staff.patientContact}
                />
                <Tile
                  id="staffLeave"
                  label={t("direction.staff.onLeave")}
                  value={d.staff.onLeaveToday}
                />
                {Object.entries(d.staff.onDutyNow).map(([dep, n]) => (
                  <Tile
                    key={dep}
                    id={`duty-${dep}`}
                    label={`${t("direction.staff.onDuty")} · ${dep}`}
                    value={n}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
      <DebtSummary />
      <EquipmentSummary />
      <AmbulanceSummary />
      <QualitySummary />
      <DepartmentStats />
      {can("billing:report") && <Revenue />}
      <IncidentReport />
    </section>
  );
}

/** Un carré par lit : plein = occupé, vide = libre. Le texte voisin porte les chiffres. */
function Beds({ taken, total }: { taken: number; total: number }): ReactNode {
  if (total === 0) return null;
  if (total > 90)
    return (
      <span className="bed-bar" aria-hidden="true">
        <i style={{ inlineSize: `${(taken / total) * 100}%` }} />
      </span>
    );
  return (
    <span className="bed-units" aria-hidden="true">
      {Array.from({ length: total }, (_, i) => (
        <i key={i} className={i < taken ? "taken" : undefined} />
      ))}
    </span>
  );
}

/** Ce qui demande une décision : les points non nuls d'abord et en évidence, les zéros discrets. */
function Vigilance({ d }: { d: Dashboard }): ReactNode {
  const points = (
    [
      ["emergencyUnpaid", "direction.emergencyUnpaid", d.activity.emergencyUnpaid ?? 0],
      ["expiredLots", "direction.stock.expiredLots", d.stock.expiredLots],
      ["openShortfalls", "direction.stock.openShortfalls", d.stock.openShortfalls],
      ["belowThreshold", "direction.stock.belowThreshold", d.stock.belowThreshold],
      ["expiringLots", "direction.stock.expiringLots", d.stock.expiringLots],
    ] as const
  )
    .slice()
    .sort((a, b) => Number(b[2] > 0) - Number(a[2] > 0));
  const open = points.filter((p) => p[2] > 0).length;
  return (
    <div className="card vigilance">
      <h2>
        <Icon name={open > 0 ? "alert" : "check"} />
        {open > 0 ? t("direction.vigilance") : t("direction.vigilance.none")}
      </h2>
      <div className="tiles">
        {points.map(([id, name, value]) => (
          <Tile
            key={id}
            id={id}
            label={t(name)}
            value={value}
            tone={value === 0 ? "quiet" : "alert"}
          />
        ))}
      </div>
    </div>
  );
}

function Methods({ byMethod }: { byMethod: Dashboard["revenue"]["byMethod"] }): ReactNode {
  const rows = Object.entries(byMethod).sort((a, b) => b[1].amount - a[1].amount);
  const max = Math.max(1, ...rows.map(([, v]) => v.amount));
  if (rows.length === 0) return <p className="muted">{t("direction.noPayments")}</p>;
  return (
    <ul className="methods">
      {rows.map(([m, v]) => (
        <li key={m} data-tile={`method-${m}`}>
          <span>
            {t(`cashier.method.${m}`)} <span className="muted">({v.count})</span>
          </span>
          <strong>{fdj(v.amount)}</strong>
          <span className="method-bar" aria-hidden="true">
            <i style={{ inlineSize: `${(v.amount / max) * 100}%` }} />
          </span>
        </li>
      ))}
    </ul>
  );
}

const count = (v: number): string => v.toLocaleString("fr-FR");
const CHARTS = [
  ["admissions", "direction.admissions", "bar", count],
  ["net", "direction.revenue.net", "bar", fdj],
  ["averageWaitMinutes", "direction.waiting.avg", "line", minutes],
  ["labCompleted", "direction.trend.lab", "bar", count],
] as const;

/** Quatorze derniers jours : quatre petites courbes comparables, ou le tableau des mêmes chiffres. */
function Trends({ days, error }: { days: TrendDay[] | null; error: unknown }): ReactNode {
  const [table, setTable] = useState(false);
  if (!days)
    return error ? <Callout>{t("direction.trends.unavailable")}</Callout> : <Skeleton rows={3} />;
  return (
    <div className="card">
      <div className="card-head">
        <h2>{t("direction.trends", { n: days.length })}</h2>
        <button className="ghost" aria-pressed={table} onClick={() => setTable(!table)}>
          <Icon name={table ? "chart" : "table"} size={18} />
          {t(table ? "direction.trends.charts" : "direction.trends.table")}
        </button>
      </div>
      {table ? (
        <ScrollTable>
          <table className="table">
            <thead>
              <tr>
                <th>{t("direction.date")}</th>
                <th className="num">{t("direction.admissions")}</th>
                <th className="num">{t("direction.consultationsClosed")}</th>
                <th className="num">{t("direction.revenue.collected")}</th>
                <th className="num">{t("direction.revenue.net")}</th>
                <th className="num">{t("direction.waiting.avg")}</th>
                <th className="num">{t("direction.trend.lab")}</th>
              </tr>
            </thead>
            <tbody>
              {[...days].reverse().map((x) => (
                <tr key={x.date}>
                  <td className="nowrap">{x.date}</td>
                  <td className="num">{count(x.admissions)}</td>
                  <td className="num">{count(x.consultationsClosed)}</td>
                  <td className="num">{fdj(x.collected)}</td>
                  <td className="num">{fdj(x.net)}</td>
                  <td className="num">{minutes(x.averageWaitMinutes)}</td>
                  <td className="num">{count(x.labCompleted)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      ) : (
        <div className="trends">
          {CHARTS.map(([key, title, kind, format]) => (
            <Trend
              key={key}
              title={t(title)}
              kind={kind}
              format={format}
              points={days.map((x): Point => ({ date: x.date, value: x[key] }))}
            />
          ))}
        </div>
      )}
    </div>
  );
}
