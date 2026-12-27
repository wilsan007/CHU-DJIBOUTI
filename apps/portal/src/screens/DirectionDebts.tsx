import { useCallback, useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { showTime } from "../care.tsx";
import { t } from "../i18n.ts";
import {
  Btn,
  ErrorBox,
  Notice,
  ScrollTable,
  Skeleton,
  TextField,
  confirmAction,
  fdj,
  useLive,
} from "../ui.tsx";

interface Part {
  count: number;
  total: number;
}
interface Summary extends Part {
  patients: number;
  exits: Part;
  emergencies: Part;
  ages: { d30: Part; d90: Part; older: Part };
}
interface HeldStay {
  id: string;
  number: string;
  ward: string | null;
  dischargeOrderedAt: string;
  invoices: { number: string; amountDue: number }[];
  amountDue: number;
}

/**
 * P3-02 : sorties que seule la direction peut autoriser. Un patient attend au lit : la carte est en haut du tableau de bord,
 * et seulement quand il y en a. Des numéros et des montants, jamais un nom.
 */
export function HeldExits(): ReactNode {
  const [notice, setNotice] = useState("");
  const live = useLive(
    useCallback(async () => (await api<{ stays: HeldStay[] }>("/api/stays/held")).stays, []),
    30_000,
  );
  const stays = live.data ?? [];
  if (stays.length === 0 && !notice && !live.error) return null;
  return (
    <div className="card stack" data-held-exits>
      <h2>{t("debts.held", { n: stays.length })}</h2>
      <ErrorBox error={live.error} />
      <Notice keep>{notice}</Notice>
      <p className="muted">{t(stays.length ? "debts.held.help" : "debts.held.none")}</p>
      <ul className="list">
        {stays.map((stay) => (
          <Held
            key={stay.id}
            stay={stay}
            onDone={() => {
              setNotice(t("debts.held.done", { number: stay.number }));
              void live.reload();
            }}
          />
        ))}
      </ul>
    </div>
  );
}

/** Sommes dues par les patients déjà partis ou soignés en urgence : des nombres, sans aucun nom. */
export function DebtSummary(): ReactNode {
  const live = useLive(
    useCallback(() => api<Summary>("/api/billing/debts/summary"), []),
    60_000,
  );
  const s = live.data;
  const rows: [string, Part][] = s
    ? [
        ["debts.kind.exit", s.exits],
        ["debts.kind.emergency", s.emergencies],
        ["debts.age.d30", s.ages.d30],
        ["debts.age.d90", s.ages.d90],
        ["debts.age.older", s.ages.older],
      ]
    : [];
  const table = (part: readonly [string, Part][], title: string): ReactNode => (
    <ScrollTable name={t(title)}>
      <table className="table">
        <thead>
          <tr>
            <th>{t(title)}</th>
            <th className="num">{t("debts.invoices")}</th>
            <th className="num">{t("common.amount")}</th>
          </tr>
        </thead>
        <tbody>
          {part.map(([key, p]) => (
            <tr key={key} data-debt-row={key}>
              <th scope="row">{t(key)}</th>
              <td className="num" data-label={t("debts.invoices")}>
                {p.count}
              </td>
              <td className="num nowrap" data-label={t("common.amount")}>
                {fdj(p.total)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollTable>
  );
  return (
    <div className="card stack" data-direction-debts>
      <h2>{t("debts.owed")}</h2>
      <ErrorBox error={live.error} />
      {!s && !live.error && <Skeleton rows={3} />}
      {s?.count === 0 && <p className="muted">{t("debts.empty")}</p>}
      {s && s.count > 0 && (
        <>
          <p data-debt-total>
            <strong>{fdj(s.total)}</strong>{" "}
            {t("debts.owed.count", { n: s.count, patients: s.patients })}
          </p>
          {table(rows.slice(0, 2), "debts.kind")}
          {table(rows.slice(2), "debts.age")}
        </>
      )}
    </div>
  );
}

function Held({ stay, onDone }: { stay: HeldStay; onDone: () => void }): ReactNode {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<unknown>(null);
  const allow = async (): Promise<void> => {
    const ok = await confirmAction(
      t("debts.held.confirm", { number: stay.number, amount: fdj(stay.amountDue) }),
      t("debts.held.allow"),
    );
    if (!ok) return;
    setError(null);
    try {
      await api(`/api/stays/${stay.id}/exit`, {
        method: "POST",
        body: { unpaidReason: reason.trim() },
      });
      onDone();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <li className="request stack" data-held={stay.number}>
      <p className="item">
        <span className="grow">
          <strong>
            {t("debts.stay")} <span className="code">{stay.number}</span>
          </strong>{" "}
          <span className="muted">
            {[stay.ward, showTime(stay.dischargeOrderedAt)].filter(Boolean).join(" · ")}
          </span>
        </span>
        <strong className="nowrap">{fdj(stay.amountDue)}</strong>
      </p>
      <p className="muted">
        {stay.invoices.map((i) => `${i.number} (${fdj(i.amountDue)})`).join(" · ")}
      </p>
      <TextField
        label={t("debts.held.reason")}
        name={`reason-${stay.number}`}
        maxLength={300}
        value={reason}
        onValue={setReason}
      />
      <div className="actions">
        <Btn
          className="primary"
          why={reason.trim().length < 5 ? t("why.reason", { n: 5 }) : null}
          onClick={() => void allow()}
          data-allow-exit
        >
          {t("debts.held.allow")}
        </Btn>
      </div>
      <ErrorBox error={error} />
    </li>
  );
}
