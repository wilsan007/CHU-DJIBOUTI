import { useEffect, useState, type ReactNode } from "react";
import { api, untilLoaded } from "../api.ts";
import { itemLabel, t } from "../i18n.ts";
import { Btn, ErrorBox, Notice, PageHead, SearchBox } from "../ui.tsx";
import { ItemPicker, type Depot, type Item } from "./StockParts.tsx";

interface PatientHit {
  id: string;
  identifier: string;
  givenName: string | null;
  familyName: string | null;
}

/** Utilisation de matériel hors acte (seringues, compresses...) par le personnel soignant et technique. */
export function Material(): ReactNode {
  const [depots, setDepots] = useState<Depot[]>([]);
  const [depot, setDepot] = useState("");
  const [item, setItem] = useState<Item | null>(null);
  const [qty, setQty] = useState("1");
  const [reason, setReason] = useState("");
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<PatientHit[]>([]);
  const [patient, setPatient] = useState<PatientHit | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    return untilLoaded(
      () =>
        api<{ depots: Depot[] }>("/api/stock/depots").then((r) => {
          const open = r.depots.filter((d) => d.active);
          setDepots(open);
          setDepot(
            (cur) => cur || open.find((d) => d.servesDepartment)?.code || open[0]?.code || "",
          );
        }),
      setError,
    );
  }, []);
  useEffect(() => {
    if (q.trim().length < 2) {
      setHits([]);
      return;
    }
    const timer = setTimeout(() => {
      api<{ results: PatientHit[] }>(`/api/patients?q=${encodeURIComponent(q.trim())}`)
        .then((r) => setHits(r.results))
        .catch((e: unknown) => {
          setHits([]);
          setError(e);
        });
    }, 250);
    return () => clearTimeout(timer);
  }, [q]);

  const submit = async (): Promise<void> => {
    if (!item) return;
    setError(null);
    setNotice("");
    try {
      await api("/api/stock/consumptions", {
        method: "POST",
        body: {
          depot,
          itemCode: item.code,
          quantity: Number(qty),
          reason: reason.trim(),
          ...(patient ? { patientId: patient.id } : {}),
        },
      });
      setNotice(t("material.done", { item: item.code, quantity: qty }));
      setItem(null);
      setQty("1");
      setReason("");
      setPatient(null);
    } catch (e) {
      setError(e);
    }
  };

  return (
    <section>
      <PageHead title={t("material.title")} sub={t("material.hint")} />
      <Notice>{notice}</Notice>
      <div className="card form narrow-form">
        <label>
          {t("stock.depot")}
          <select
            aria-label={t("stock.depot")}
            value={depot}
            onChange={(e) => setDepot(e.target.value)}
          >
            {depots.map((d) => (
              <option key={d.code} value={d.code}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
        {item ? (
          <p className="picked" data-picked={item.code}>
            <span className="grow">
              <strong className="code">{item.code}</strong> {itemLabel(item)}
            </span>
            <button
              className="icon-btn"
              aria-label={t("common.remove")}
              onClick={() => setItem(null)}
            >
              ×
            </button>
          </p>
        ) : (
          <ItemPicker onPick={setItem} kinds={["consumable", "reagent", "supply"]} />
        )}
        <label>
          {t("stock.quantity")}
          <input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} />
        </label>
        {patient ? (
          <p className="picked" data-patient={patient.identifier}>
            <span className="grow">
              {patient.givenName} {patient.familyName}{" "}
              <span className="muted code">{patient.identifier}</span>
            </span>
            <button
              className="icon-btn"
              aria-label={t("common.remove")}
              onClick={() => setPatient(null)}
            >
              ×
            </button>
          </p>
        ) : (
          <div>
            <SearchBox
              aria-label={t("material.patient")}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <ul className="list">
              {hits.map((p) => (
                <li key={p.id}>
                  <button
                    className="row"
                    onClick={() => {
                      setPatient(p);
                      setQ("");
                    }}
                  >
                    {p.givenName} {p.familyName} <span className="muted">{p.identifier}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <label>
          {t("material.reason")}
          <input value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        <ErrorBox error={error} />
        <Btn
          className="primary"
          why={!item || !qty.trim() || reason.trim().length < 3 ? t("why.fields") : null}
          onClick={() => void submit()}
        >
          {t("material.use")}
        </Btn>
      </div>
    </section>
  );
}
