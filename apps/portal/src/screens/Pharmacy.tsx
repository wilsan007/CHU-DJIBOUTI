import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, ApiError, untilLoaded } from "../api.ts";
import { t } from "../i18n.ts";
import {
  Capped,
  Allergies,
  Btn,
  Empty,
  ErrorBox,
  Notice,
  PageHead,
  PatientBand,
  ScrollTable,
  Skeleton,
  Split,
  useLive,
  Deceased,
} from "../ui.tsx";

interface Summary {
  id: string;
  number: string;
  status: string;
  lineCount: number;
  patient: { name: string; identifier: string; deceasedAt?: string | null } | null;
}
interface DispLine {
  lineNo: number;
  drugCode: string;
  dci: string;
  strength: string;
  prescribed: number;
  dispensed: number;
  remaining: number;
}
interface Status {
  prescriptionId: string;
  number: string;
  status: string;
  lines: DispLine[];
}
interface Detail {
  patientId: string;
  patient: { name: string; identifier: string; deceasedAt?: string | null } | null;
  lines: { lineNo: number; route: string }[];
  overrides: { drugCode: string; justification: string; justifiedBy: string }[];
}
export function Pharmacy(): ReactNode {
  return (
    <section>
      <PageHead title={t("pharmacy.title")} />
      <Prescriptions />
    </section>
  );
}

function Prescriptions(): ReactNode {
  const [selected, setSelected] = useState<string | null>(null);
  const [scan, setScan] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  /** Ordonnance remplacée ou code refusé : à lire avant de délivrer, donc affiché dans la page. */
  const [caution, setCaution] = useState("");

  const live = useLive(
    useCallback(async () => {
      const [a, b] = await Promise.all([
        api<{ prescriptions: Summary[] }>("/api/prescriptions?status=pending"),
        api<{ prescriptions: Summary[] }>("/api/prescriptions?status=partially_dispensed"),
      ]);
      return [...a.prescriptions, ...b.prescriptions];
    }, []),
    5000,
  );

  const verify = async (): Promise<void> => {
    setError(null);
    setCaution("");
    try {
      const r = await api<{ valid: boolean; superseded: boolean; currentId: string }>(
        `/api/prescriptions/verify/${encodeURIComponent(scan.trim())}`,
      );
      if (r.superseded) setCaution(t("pharmacy.verify.superseded"));
      else if (!r.valid) setCaution(t("pharmacy.verify.invalid"));
      if (r.valid || r.superseded) setSelected(r.currentId);
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 400
          ? new ApiError(400, e.code, t("pharmacy.verify.invalid"), null)
          : e,
      );
    }
  };

  return (
    <div className="stack">
      <ErrorBox error={error ?? live.error} />
      <Capped
        list="prescriptions"
        count={Math.max(
          ...["pending", "partially_dispensed"].map(
            (x) => live.data?.filter((p) => p.status === x).length ?? 0,
          ),
        )}
      />
      <Notice>{notice}</Notice>
      <Notice warn>{caution}</Notice>
      <Split
        picked={selected}
        list={
          <>
            <form
              className="scan"
              onSubmit={(e) => {
                e.preventDefault();
                if (scan.trim()) void verify();
              }}
            >
              <label>
                {t("pharmacy.verify")}
                <input
                  value={scan}
                  onChange={(e) => setScan(e.target.value)}
                  placeholder="RX1.P-000001.00"
                  autoComplete="off"
                />
              </label>
              <Btn type="submit" why={!scan.trim() ? t("why.rxcode") : null}>
                {t("pharmacy.verify.go")}
              </Btn>
            </form>
            {!live.data && !live.error && <Skeleton />}
            {live.data?.length === 0 && <Empty icon="pharmacy">{t("pharmacy.empty")}</Empty>}
            <ul className="list">
              {live.data?.map((p) => (
                <li key={p.id}>
                  <button
                    className={selected === p.id ? "row active" : "row"}
                    data-rx={p.number}
                    onClick={() => {
                      setSelected(p.id);
                      setCaution("");
                    }}
                  >
                    <span className="row-top">
                      <strong>{p.patient?.name}</strong>
                      <span className="code">{p.number}</span>
                    </span>
                    <span className="row-flags">
                      <Deceased at={p.patient?.deceasedAt} />
                      <span className={p.status === "pending" ? "badge" : "badge go"}>
                        {t(`pharmacy.status.${p.status}`)}
                      </span>
                      <span className="muted">{t("pharmacy.lineCount", { n: p.lineCount })}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        }
      >
        {selected ? (
          <Dispense
            key={selected}
            id={selected}
            onDone={(m) => {
              setNotice(m);
              void live.reload();
            }}
          />
        ) : (
          <Empty icon="pharmacy" big>
            {t("pharmacy.pick")}
          </Empty>
        )}
      </Split>
    </div>
  );
}

function Dispense({ id, onDone }: { id: string; onDone: (message: string) => void }): ReactNode {
  const [status, setStatus] = useState<Status | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [allergies, setAllergies] = useState<{ label: string }[] | null>(null);
  const [depots, setDepots] = useState<{ code: string; name: string }[]>([]);
  const [depot, setDepot] = useState("");
  const [qty, setQty] = useState<Record<number, string>>({});
  const [error, setError] = useState<unknown>(null);

  const read = useCallback(async () => {
    const [s, d, dep] = await Promise.all([
      api<Status>(`/api/pharmacy/prescriptions/${id}`),
      api<Detail>(`/api/prescriptions/${id}`),
      api<{ depots: { code: string; name: string; kind: string; active: boolean }[] }>(
        "/api/stock/depots",
      ),
    ]);
    // Tout ou rien : une ordonnance ne s'affiche jamais sans les allergies du patient.
    const b = await api<{ allergies: { label: string }[] }>(`/api/patients/${d.patientId}/banner`);
    setStatus(s);
    setDetail(d);
    const open = dep.depots.filter((d) => d.kind === "pharmacy" && d.active);
    setDepots(open);
    setDepot((cur) => cur || open[0]?.code || "");
    setQty(Object.fromEntries(s.lines.map((l) => [l.lineNo, String(l.remaining)])));
    setAllergies(b.allergies);
  }, [id]);
  const load = useCallback(() => read().catch(setError), [read]);
  useEffect(() => untilLoaded(read, setError), [read]);

  const route = (lineNo: number): string | undefined =>
    detail?.lines.find((l) => l.lineNo === lineNo)?.route;

  const dispense = async (): Promise<void> => {
    if (!status) return;
    setError(null);
    const lines = status.lines
      .map((l) => ({ lineNo: l.lineNo, quantity: Number(qty[l.lineNo] ?? 0) }))
      .filter((l) => l.quantity > 0);
    try {
      const r = await api<{ number: string; prescriptionStatus: string }>(
        "/api/pharmacy/dispensations",
        {
          method: "POST",
          body: { prescriptionId: id, depot, lines },
        },
      );
      onDone(
        t("pharmacy.done", {
          number: r.number,
          status: t(`pharmacy.status.${r.prescriptionStatus}`),
        }),
      );
      await load();
    } catch (e) {
      setError(e);
    }
  };

  if (!status) return error ? <ErrorBox error={error} /> : <Skeleton />;
  const open = status.status === "pending" || status.status === "partially_dispensed";
  return (
    <div className="form" data-dispense={status.number}>
      <PatientBand
        name={detail?.patient?.name}
        id={detail?.patient?.identifier}
        deceasedAt={detail?.patient?.deceasedAt}
        meta={
          <>
            {t("pharmacy.rx")} <span className="code">{status.number}</span>
          </>
        }
      >
        <Allergies list={allergies} title={t("pharmacy.allergies")} />
      </PatientBand>
      {detail && detail.overrides.length > 0 && (
        <div className="warn">
          <strong>{t("pharmacy.overrides")}</strong>
          <ul>
            {detail.overrides.map((o, i) => (
              <li key={i}>
                <span className="code">{o.drugCode}</span> : {o.justification}
              </li>
            ))}
          </ul>
        </div>
      )}
      <ScrollTable>
        <table className="table stacked">
          <thead>
            <tr>
              <th>{t("pharmacy.line")}</th>
              <th>{t("pharmacy.prescribed")}</th>
              <th>{t("pharmacy.dispensed")}</th>
              <th>{t("pharmacy.remaining")}</th>
              {open && <th>{t("pharmacy.quantity")}</th>}
            </tr>
          </thead>
          <tbody>
            {status.lines.map((l) => (
              <tr key={l.lineNo} data-line={l.drugCode}>
                <td>
                  <strong>{l.dci}</strong> {l.strength}
                  {route(l.lineNo) && (
                    <span className="muted" data-route>
                      {" "}
                      · {t(`rx.route.${route(l.lineNo)}`)}
                    </span>
                  )}
                </td>
                <td data-label={t("pharmacy.prescribed")}>{l.prescribed}</td>
                <td data-label={t("pharmacy.dispensed")}>{l.dispensed}</td>
                <td data-label={t("pharmacy.remaining")}>{l.remaining}</td>
                {open && (
                  <td data-label={t("pharmacy.quantity")}>
                    <input
                      aria-label={`${t("pharmacy.quantity")} ${l.drugCode}`}
                      inputMode="numeric"
                      value={qty[l.lineNo] ?? ""}
                      onChange={(e) => setQty({ ...qty, [l.lineNo]: e.target.value })}
                    />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollTable>
      {open && (
        <>
          <label className="narrow-field">
            {t("pharmacy.depot")}
            <select value={depot} onChange={(e) => setDepot(e.target.value)}>
              {depots.map((d) => (
                <option key={d.code} value={d.code}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <ErrorBox error={error} />
          <div className="sticky-actions">
            <Btn
              className="primary"
              why={!depot ? t("why.depot") : null}
              onClick={() => void dispense()}
            >
              {t("pharmacy.dispense")}
            </Btn>
          </div>
        </>
      )}
      {!open && (
        <p>
          <span className="flag ok">{t(`pharmacy.status.${status.status}`)}</span>
        </p>
      )}
      {!open && <ErrorBox error={error} />}
    </div>
  );
}
