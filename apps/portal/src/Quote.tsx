import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "./api.ts";
import { PatientSearch } from "./care.tsx";
import { label, t } from "./i18n.ts";
import { Icon } from "./icons.tsx";
import { PrintDialog } from "./Print.tsx";
import { Btn, Callout, Empty, ErrorBox, ScrollTable, SearchBox, fdj } from "./ui.tsx";

/** Devis : montants calculés par le serveur, rien n'est enregistré ni facturé. */

interface Payer {
  code: string;
  nameFr: string;
  nameAr: string;
  active: boolean;
}
interface Act {
  code: string;
  labelFr: string;
  labelAr: string;
  tariff: number;
  active: boolean;
}
interface Amounts {
  lines: { actCode: string; lineTotal: number }[];
  total: number;
  patientAmount: number;
  payerAmount: number;
}
interface Patient {
  id: string;
  identifier: string;
  givenName: string | null;
  familyName: string | null;
}
interface Line {
  act: Act;
  quantity: string;
}

/** Mêmes limites que l'API. */
const MAX_LINES = 30;
const MAX_QUANTITY = 50;
const SHOWN = 12;
const plain = (s: string): string =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
const valid = (l: Line): boolean => Number(l.quantity) >= 1 && Number(l.quantity) <= MAX_QUANTITY;

export function Quote(): ReactNode {
  const [payers, setPayers] = useState<Payer[]>([]);
  const [acts, setActs] = useState<Act[]>([]);
  const [payer, setPayer] = useState("");
  const [patient, setPatient] = useState<Patient | null>(null);
  const [filter, setFilter] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [amounts, setAmounts] = useState<Amounts | null>(null);
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let stale = false;
    Promise.all([api<Payer[]>("/api/catalog/payers"), api<Act[]>("/api/catalog/acts")])
      .then(([allPayers, allActs]) => {
        if (stale) return;
        const p = allPayers.filter((x) => x.active);
        setPayers(p);
        setPayer(p[0]?.code ?? "");
        setActs(allActs.filter((x) => x.active));
      })
      .catch((e: unknown) => {
        if (!stale) setError(e);
      });
    return () => {
      stale = true;
    };
  }, []);

  const body = useMemo(
    () =>
      payer && lines.length > 0 && lines.every(valid)
        ? {
            payerCode: payer,
            items: lines.map((l) => ({ actCode: l.act.code, quantity: Number(l.quantity) })),
          }
        : null,
    [payer, lines],
  );
  useEffect(() => {
    // Un montant ne reste jamais affiché à côté d'une liste qui a changé.
    setAmounts(null);
    if (!body) return undefined;
    let stale = false;
    const timer = setTimeout(() => {
      api<Amounts>("/api/billing/quotes", { method: "POST", body })
        .then((r) => {
          if (stale) return;
          setAmounts(r);
          setError(null);
        })
        .catch((e: unknown) => !stale && setError(e));
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [body]);

  const needle = plain(filter.trim());
  const hits = needle
    ? acts.filter(
        (a) =>
          !lines.some((l) => l.act.code === a.code) &&
          plain(`${a.code} ${a.labelFr} ${a.labelAr}`).includes(needle),
      )
    : [];
  const pickPatient = async (id: string): Promise<void> => {
    setError(null);
    try {
      setPatient(await api<Patient>(`/api/patients/${id}`));
    } catch (e) {
      setError(e);
    }
  };
  const print = async (): Promise<void> => {
    setError(null);
    try {
      const r = await api<{ html: string }>("/api/billing/quotes/print", {
        method: "POST",
        body: { ...body, ...(patient ? { patientId: patient.id } : {}) },
      });
      setHtml(r.html);
    } catch (e) {
      setError(e);
    }
  };
  const full = lines.length >= MAX_LINES;

  return (
    <div className="card form" data-quote>
      <h2>{t("quote.title")}</h2>
      <Callout>{t("quote.help")}</Callout>
      <div className="fields">
        <label>
          {t("reception.payer")}
          <select value={payer} onChange={(e) => setPayer(e.target.value)} data-quote-payer>
            {payers.map((p) => (
              <option key={p.code} value={p.code}>
                {label(p.nameFr, p.nameAr)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {patient ? (
        <p className="item" data-quote-patient>
          <strong>
            {[patient.givenName, patient.familyName].filter(Boolean).join(" ") ||
              patient.identifier}
          </strong>
          <span className="code">{patient.identifier}</span>
          <button onClick={() => setPatient(null)}>{t("common.remove")}</button>
        </p>
      ) : (
        <PatientSearch label={t("quote.patient")} onPick={(id) => void pickPatient(id)} />
      )}
      <SearchBox
        type="search"
        aria-label={t("quote.search")}
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      {full && <Callout tone="warn">{t("quote.full", { n: MAX_LINES })}</Callout>}
      {needle && hits.length === 0 && (
        <p className="muted">{t("common.noMatch", { q: filter.trim() })}</p>
      )}
      {!full && hits.length > 0 && (
        <ul className="list">
          {hits.slice(0, SHOWN).map((a) => (
            <li key={a.code}>
              <button
                className="row"
                data-quote-act={a.code}
                onClick={() => {
                  setLines([...lines, { act: a, quantity: "1" }]);
                  setFilter("");
                }}
              >
                <span className="row-top">
                  <strong>{label(a.labelFr, a.labelAr)}</strong>
                  <span>{fdj(a.tariff)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {hits.length > SHOWN && (
        <p className="muted">{t("quote.more", { n: hits.length - SHOWN })}</p>
      )}
      {lines.length === 0 ? (
        <Empty icon="cashier">{t("quote.empty")}</Empty>
      ) : (
        <>
          <ScrollTable>
            <table className="table">
              <thead>
                <tr>
                  <th>{t("quote.act")}</th>
                  <th className="num">{t("quote.price")}</th>
                  <th>{t("quote.quantity")}</th>
                  <th className="num">{t("quote.lineTotal")}</th>
                  <th>
                    <span className="visually-hidden">{t("common.remove")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.act.code} data-quote-line={l.act.code}>
                    <td>{label(l.act.labelFr, l.act.labelAr)}</td>
                    <td className="num">{fdj(l.act.tariff)}</td>
                    <td>
                      <input
                        className="short"
                        inputMode="numeric"
                        aria-label={`${t("quote.quantity")} · ${label(l.act.labelFr, l.act.labelAr)}`}
                        aria-invalid={valid(l) ? undefined : true}
                        value={l.quantity}
                        onChange={(e) =>
                          setLines(
                            lines.map((x) =>
                              x === l ? { ...l, quantity: e.target.value.replace(/\D/g, "") } : x,
                            ),
                          )
                        }
                      />
                    </td>
                    <td className="num">
                      {fdj(amounts?.lines.find((x) => x.actCode === l.act.code)?.lineTotal ?? 0)}
                    </td>
                    <td>
                      <button
                        className="icon-btn"
                        aria-label={`${t("common.remove")} · ${label(l.act.labelFr, l.act.labelAr)}`}
                        onClick={() => setLines(lines.filter((x) => x !== l))}
                      >
                        <Icon name="close" size={18} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
          {amounts && (
            <dl className="quote-sum" data-quote-sum>
              <dt>{t("quote.total")}</dt>
              <dd>{fdj(amounts.total)}</dd>
              <dt>{t("quote.payerShare")}</dt>
              <dd>{fdj(amounts.payerAmount)}</dd>
              <dt>
                <strong>{t("quote.patientShare")}</strong>
              </dt>
              <dd>
                <strong>{fdj(amounts.patientAmount)}</strong>
              </dd>
            </dl>
          )}
        </>
      )}
      <ErrorBox error={error} />
      <div className="actions">
        <Btn
          className="primary"
          why={
            lines.length === 0
              ? t("why.quoteAct")
              : !lines.every(valid)
                ? t("why.quantity", { n: MAX_QUANTITY })
                : !amounts
                  ? t("common.loading")
                  : null
          }
          onClick={() => void print()}
          data-quote-print
        >
          <Icon name="print" size={18} />
          {t("quote.print")}
        </Btn>
        {(lines.length > 0 || patient) && (
          <button
            onClick={() => {
              setLines([]);
              setPatient(null);
              setError(null);
            }}
          >
            {t("quote.clear")}
          </button>
        )}
      </div>
      {html !== null && (
        <PrintDialog title={t("quote.title")} html={html} onClose={() => setHtml(null)} />
      )}
    </div>
  );
}
