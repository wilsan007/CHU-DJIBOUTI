import { useCallback, useState, type ReactNode } from "react";
import { api, apiFile } from "./api.ts";
import { showDate, showTime } from "./care.tsx";
import { label, t } from "./i18n.ts";
import { Icon } from "./icons.tsx";
import { PrintDialog } from "./Print.tsx";
import { Btn, ErrorBox, ScrollTable, Skeleton, fdj, useLiveFor } from "./ui.tsx";

/** Recettes d'une période et caisses ouvertes pendant celle-ci : uniquement des montants, jamais un nom de patient. */

const GROUPS = ["day", "department", "cashier", "method"] as const;
type Group = (typeof GROUPS)[number];
interface Report {
  rows: { key: string; label: string; labelAr?: string; receipts: number; amount: number }[];
  total: number;
  receiptCount: number;
  credited: number;
}
interface Session {
  id: string;
  cashierId: string;
  cashierName: string | null;
  openedAt: string;
  closedAt: string | null;
  expectedCash: number | null;
  countedCash: number | null;
  difference: number | null;
  receipts: number;
  collected: number;
}

export function Revenue(): ReactNode {
  const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [groupBy, setGroupBy] = useState<Group>("day");
  const [error, setError] = useState<unknown>(null);
  const [html, setHtml] = useState<string | null>(null);
  const period = `from=${from}&to=${to}`;
  const report = useLiveFor(
    useCallback(
      () => api<Report>(`/api/billing/reports/revenue?${period}&groupBy=${groupBy}`),
      [period, groupBy],
    ),
    60_000,
  );
  const sessions = useLiveFor(
    useCallback(
      async () =>
        (await api<{ sessions: Session[] }>(`/api/billing/cash-sessions?${period}`)).sessions,
      [period],
    ),
    60_000,
  );

  const save = async (): Promise<void> => {
    setError(null);
    try {
      const file = await apiFile(
        `/api/billing/reports/revenue?${period}&groupBy=${groupBy}&format=csv`,
      );
      // La marque en tête fait lire les accents et l'arabe correctement par les tableurs.
      const url = URL.createObjectURL(new Blob(["\ufeff", file], { type: "text/csv" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `recettes-${from}-${to}-${groupBy}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      setError(e);
    }
  };
  const printSession = async (id: string): Promise<void> => {
    setError(null);
    try {
      setHtml((await api<{ html: string }>(`/api/billing/cash-sessions/${id}/print`)).html);
    } catch (e) {
      setError(e);
    }
  };
  const r = report.data;

  return (
    <div className="stack">
      <div className="card" data-revenue>
        <h2>{t("revenue.title")}</h2>
        <div className="inline revenue-bar">
          <label>
            {t("direction.departments.from")}
            <input
              type="date"
              value={from}
              max={to}
              onChange={(e) => {
                const day = e.target.value;
                if (!day) return;
                setFrom(day);
                if (day > to) setTo(day);
              }}
              data-revenue-from
            />
          </label>
          <label>
            {t("direction.departments.to")}
            <input
              type="date"
              value={to}
              min={from}
              max={today}
              onChange={(e) => {
                const day = e.target.value;
                if (!day) return;
                setTo(day);
                if (day < from) setFrom(day);
              }}
              data-revenue-to
            />
          </label>
          <label>
            {t("revenue.groupBy")}
            <select
              value={groupBy}
              onChange={(e) => setGroupBy(e.target.value as Group)}
              data-revenue-group
            >
              {GROUPS.map((g) => (
                <option key={g} value={g}>
                  {t(`revenue.by.${g}`)}
                </option>
              ))}
            </select>
          </label>
          <Btn why={!r ? t("common.loading") : null} onClick={() => void save()} data-revenue-csv>
            <Icon name="table" size={18} />
            {t("revenue.csv")}
          </Btn>
        </div>
        <ErrorBox error={error ?? report.error} />
        {!r && !report.error && <Skeleton rows={3} />}
        {r && (
          <ScrollTable name={t("revenue.title")}>
            <table className="table">
              <thead>
                <tr>
                  <th>{t(`revenue.by.${groupBy}`)}</th>
                  <th className="num">{t("revenue.receipts")}</th>
                  <th className="num">{t("common.amount")}</th>
                </tr>
              </thead>
              <tbody>
                {r.rows.map((x) => (
                  <tr key={x.key} data-revenue-row={x.key}>
                    <td>
                      {groupBy === "day" ? showDate(x.key) : label(x.label, x.labelAr ?? x.label)}
                    </td>
                    <td className="num">{x.receipts}</td>
                    <td className="num">{fdj(x.amount)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th>{t("revenue.total")}</th>
                  <td className="num">{r.receiptCount}</td>
                  <td className="num" data-revenue-total>
                    <strong>{fdj(r.total)}</strong>
                  </td>
                </tr>
                <tr>
                  <th colSpan={2}>{t("revenue.credited")}</th>
                  <td className="num">{fdj(r.credited === 0 ? 0 : -r.credited)}</td>
                </tr>
                <tr>
                  <th colSpan={2}>{t("revenue.net")}</th>
                  <td className="num" data-revenue-net>
                    <strong>{fdj(r.total - r.credited)}</strong>
                  </td>
                </tr>
              </tfoot>
            </table>
          </ScrollTable>
        )}
        {groupBy === "department" && <p className="muted">{t("revenue.departmentHelp")}</p>}
      </div>
      <div className="card" data-sessions>
        <h2>{t("till.title")}</h2>
        <p className="muted">{t("till.help")}</p>
        <ErrorBox error={sessions.error} />
        {!sessions.data && !sessions.error && <Skeleton rows={3} />}
        {sessions.data?.length === 0 && <p className="muted">{t("till.none")}</p>}
        {sessions.data && sessions.data.length > 0 && (
          <ScrollTable name={t("till.title")}>
            <table className="table">
              <thead>
                <tr>
                  <th>{t("revenue.by.cashier")}</th>
                  <th>{t("till.opened")}</th>
                  <th>{t("till.closed")}</th>
                  <th className="num">{t("revenue.receipts")}</th>
                  <th className="num">{t("till.collected")}</th>
                  <th className="num">{t("till.expected")}</th>
                  <th className="num">{t("till.counted")}</th>
                  <th className="num">{t("till.difference")}</th>
                  <th>{t("till.sheet")}</th>
                </tr>
              </thead>
              <tbody>
                {sessions.data.map((s) => (
                  <tr key={s.id} data-session={s.id}>
                    <td>{s.cashierName ?? s.cashierId}</td>
                    <td className="nowrap">{showTime(s.openedAt)}</td>
                    <td className="nowrap">{s.closedAt ? showTime(s.closedAt) : t("till.open")}</td>
                    <td className="num">{s.receipts}</td>
                    <td className="num">{fdj(s.collected)}</td>
                    <td className="num">{s.expectedCash === null ? "—" : fdj(s.expectedCash)}</td>
                    <td className="num">{s.countedCash === null ? "—" : fdj(s.countedCash)}</td>
                    <td className="num">
                      {s.difference === null ? "—" : <strong>{fdj(s.difference)}</strong>}
                    </td>
                    <td>
                      {s.closedAt && (
                        <button onClick={() => void printSession(s.id)} data-print-session>
                          <Icon name="print" size={18} />
                          {t("doc.print")}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
        )}
      </div>
      {html !== null && (
        <PrintDialog title={t("till.sheet")} html={html} onClose={() => setHtml(null)} />
      )}
    </div>
  );
}
