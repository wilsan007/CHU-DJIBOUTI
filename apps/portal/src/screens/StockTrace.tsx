import { useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { showDate, showTime, VoidDialog } from "../care.tsx";
import { itemLabel, t } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import { PrintDialog } from "../Print.tsx";
import { Btn, Callout, ErrorBox, Notice, ScrollTable, Skeleton } from "../ui.tsx";
import { LotSearch, type FoundLot } from "./StockParts.tsx";

/** Rappel de lot : à qui il a été donné, ce qu'il en reste, et comment le retirer. Chaque lecture est tracée par l'API. */

interface Trace {
  lot: FoundLot;
  remaining: { depot: string; depotName: string; quantity: number }[];
  patientCount: number;
  namesShown: boolean;
  withoutPatient: number;
  uses: {
    at: string;
    quantity: number;
    depot: string;
    patient: { name: string; identifier: string } | null;
  }[];
}

export function StockTrace(): ReactNode {
  const [lotId, setLotId] = useState<string | null>(null);
  const [trace, setTrace] = useState<Trace | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const [withdrawing, setWithdrawing] = useState(false);
  const [html, setHtml] = useState<string | null>(null);
  const load = async (id: string): Promise<void> => {
    setLotId(id);
    setTrace(null);
    setError(null);
    try {
      setTrace(await api<Trace>(`/api/stock/lots/${id}/patients`));
    } catch (e) {
      setError(e);
    }
  };
  const print = async (): Promise<void> => {
    setError(null);
    try {
      setHtml((await api<{ html: string }>(`/api/stock/lots/${lotId}/patients/print`)).html);
    } catch (e) {
      setError(e);
    }
  };
  const x = trace;
  return (
    <div className="stack">
      <p className="muted">{t("trace.help")}</p>
      <LotSearch
        text={t("trace.search")}
        onPick={(l) => {
          setNotice("");
          void load(l.lotId);
        }}
      />
      <Notice>{notice}</Notice>
      <ErrorBox error={error} />
      {lotId && !x && !error && <Skeleton />}
      {x && (
        <div className="card form" data-trace={x.lot.lotNumber}>
          <h2>
            {itemLabel(x.lot)} · <span className="code">{x.lot.lotNumber}</span>
          </h2>
          <p className="muted">
            {t("stock.expires")} {showDate(x.lot.expiresOn)} · {t(`stock.expiry.${x.lot.status}`)}
          </p>
          <h3>{t("trace.remaining")}</h3>
          {x.remaining.length === 0 ? (
            <p>{t("trace.nothingLeft")}</p>
          ) : (
            <ul>
              {x.remaining.map((r) => (
                <li key={r.depot}>
                  {r.depotName} :{" "}
                  <strong>
                    {r.quantity} {x.lot.unit}
                  </strong>
                </li>
              ))}
            </ul>
          )}
          <h3>
            {t("trace.patients")} : <span data-trace-count>{x.patientCount}</span>
          </h3>
          {x.withoutPatient > 0 && (
            <Callout tone="warn">{t("trace.without", { n: x.withoutPatient })}</Callout>
          )}
          {!x.namesShown && x.patientCount > 0 && <Callout>{t("trace.hidden")}</Callout>}
          {x.patientCount === 0 && <p>{t("trace.nobody")}</p>}
          {x.uses.length > 0 && (
            <ScrollTable name={t("trace.patients")}>
              <table className="table stacked">
                <thead>
                  <tr>
                    <th>{t("trace.patient")}</th>
                    <th>{t("trace.when")}</th>
                    <th>{t("stock.depot")}</th>
                    <th className="num">{t("stock.quantity")}</th>
                  </tr>
                </thead>
                <tbody>
                  {x.uses.map((u, i) => (
                    <tr key={i}>
                      <td>
                        <strong>{u.patient?.name ?? "—"}</strong>{" "}
                        <span className="muted code">{u.patient?.identifier}</span>
                      </td>
                      <td data-label={t("trace.when")}>{showTime(u.at)}</td>
                      <td data-label={t("stock.depot")}>{u.depot}</td>
                      <td className="num" data-label={t("stock.quantity")}>
                        {u.quantity}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollTable>
          )}
          <div className="actions">
            <button onClick={() => void print()} data-trace-print>
              <Icon name="print" size={18} />
              {t("trace.print")}
            </button>
            <Btn
              className="danger"
              why={
                !x.lot.manageable
                  ? t("why.lotFamily")
                  : x.remaining.length === 0
                    ? t("why.lotEmpty")
                    : null
              }
              onClick={() => setWithdrawing(true)}
              data-withdraw
            >
              {t("trace.withdraw")}
            </Btn>
          </div>
        </div>
      )}
      <VoidDialog
        path={withdrawing && lotId ? `/api/stock/lots/${lotId}/withdraw` : null}
        title={t("trace.withdraw")}
        help={t("trace.withdrawHelp")}
        action={t("trace.withdraw")}
        onClose={() => setWithdrawing(false)}
        onDone={async () => {
          setNotice(t("trace.withdrawn"));
          if (lotId) await load(lotId);
        }}
      />
      {html !== null && (
        <PrintDialog title={t("stock.tab.trace")} html={html} onClose={() => setHtml(null)} />
      )}
    </div>
  );
}
