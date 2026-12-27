import { useCallback, useRef, useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { label, t } from "../i18n.ts";
import { Btn, ErrorBox, Notice, ScrollTable, Skeleton, useLive } from "../ui.tsx";
import type { Depot } from "./StockParts.tsx";

interface Department {
  code: string;
  nameFr: string;
  nameAr: string;
  active: boolean;
}
const KINDS = ["store", "pharmacy", "ward", "lab", "imaging", "bloc"];
const EMPTY: Depot = { code: "", name: "", kind: "ward", servesDepartment: null, active: true };

export function StockDepots(): ReactNode {
  const live = useLive(
    useCallback(async () => {
      const [d, s] = await Promise.all([
        api<{ depots: Depot[] }>("/api/stock/depots"),
        api<Department[]>("/api/catalog/departments"),
      ]);
      return { depots: d.depots, departments: s };
    }, []),
    60_000,
  );
  const [f, setF] = useState<Depot>(EMPTY);
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState<unknown>(null);
  const first = useRef<HTMLInputElement>(null);
  const depots = live.data?.depots ?? [];
  const nameOf = (code: string | null): string => {
    const s = live.data?.departments.find((x) => x.code === code);
    return s ? label(s.nameFr, s.nameAr) : (code ?? "—");
  };
  const start = (d: Depot | null): void => {
    setF(d ?? EMPTY);
    setEditing(d !== null);
    setError(null);
    setNotice("");
    // Le formulaire est sous la liste sur un écran étroit : on y amène la personne.
    if (d) requestAnimationFrame(() => first.current?.focus());
  };
  const save = async (): Promise<void> => {
    setError(null);
    setNotice("");
    const body = { name: f.name.trim(), kind: f.kind, servesDepartment: f.servesDepartment };
    try {
      if (editing)
        await api(`/api/stock/depots/${encodeURIComponent(f.code)}`, {
          method: "PUT",
          body: { ...body, active: f.active },
        });
      else
        await api("/api/stock/depots", {
          method: "POST",
          body: { ...body, code: f.code.trim().toUpperCase() },
        });
      start(null);
      setNotice(t("depot.saved"));
      await live.reload();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="cols wide-first">
      <div className="card">
        <ErrorBox error={live.error} />
        {!live.data && !live.error && <Skeleton rows={5} />}
        {depots.length > 0 && (
          <ScrollTable name={t("stock.tab.depots")}>
            <table className="table stacked">
              <thead>
                <tr>
                  <th>{t("depot.name")}</th>
                  <th>{t("depot.kind")}</th>
                  <th>{t("depot.serves")}</th>
                  <th>{t("common.status")}</th>
                  <th>
                    <span className="visually-hidden">{t("depot.edit")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {depots.map((d) => (
                  <tr key={d.code} data-depot-row={d.code}>
                    <td>
                      <strong>{d.name}</strong> <span className="muted code">{d.code}</span>
                    </td>
                    <td data-label={t("depot.kind")}>{t(`depot.kind.${d.kind}`)}</td>
                    <td data-label={t("depot.serves")}>{nameOf(d.servesDepartment)}</td>
                    <td data-label={t("common.status")}>
                      <span className={d.active ? "flag ok" : "flag"}>
                        {t(d.active ? "depot.isOpen" : "depot.closed")}
                      </span>
                    </td>
                    <td>
                      <button
                        aria-label={t("depot.editTitle", { code: d.code })}
                        onClick={() => start(d)}
                      >
                        {t("depot.edit")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
        )}
      </div>
      <div className="card form" data-depot-form>
        <h2>{editing ? t("depot.editTitle", { code: f.code }) : t("depot.new")}</h2>
        <Notice>{notice}</Notice>
        {!editing && (
          <label>
            {t("depot.code")}
            <input
              value={f.code}
              maxLength={20}
              onChange={(e) => setF({ ...f, code: e.target.value })}
              data-depot-code
            />
          </label>
        )}
        <label>
          {t("depot.name")}
          <input
            ref={first}
            value={f.name}
            maxLength={120}
            onChange={(e) => setF({ ...f, name: e.target.value })}
            data-depot-name
          />
        </label>
        <label>
          {t("depot.kind")}
          <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`depot.kind.${k}`)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("depot.serves")}
          <select
            value={f.servesDepartment ?? ""}
            onChange={(e) => setF({ ...f, servesDepartment: e.target.value || null })}
            data-depot-serves
          >
            <option value="">{t("depot.servesNone")}</option>
            {live.data?.departments
              .filter(
                (s) =>
                  s.code === f.servesDepartment ||
                  (s.active && !depots.some((d) => d.servesDepartment === s.code)),
              )
              .map((s) => (
                <option key={s.code} value={s.code}>
                  {label(s.nameFr, s.nameAr)}
                </option>
              ))}
          </select>
        </label>
        <p className="muted">{t("depot.servesHelp")}</p>
        {editing && (
          <label className="checks">
            <input
              type="checkbox"
              checked={f.active}
              onChange={(e) => setF({ ...f, active: e.target.checked })}
              data-depot-active
            />
            {t("depot.open")}
          </label>
        )}
        <ErrorBox error={error} />
        <div className="actions">
          {editing && <button onClick={() => start(null)}>{t("common.cancel")}</button>}
          <Btn
            className="primary"
            why={!f.code.trim() || !f.name.trim() ? t("why.depotFields") : null}
            onClick={() => void save()}
            data-depot-save
          >
            {t("common.save")}
          </Btn>
        </div>
      </div>
    </div>
  );
}
