import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, saveCsv } from "../api.ts";
import { PatientSearch, showTime, todayLocal } from "../care.tsx";
import { keysUnder, t } from "../i18n.ts";
import { Btn, Empty, ErrorBox, PageHead, ScrollTable, Skeleton, Tabs } from "../ui.tsx";

/**
 * Journal d'audit (P7-02) : qui a ouvert ou modifié quoi. Chaque lecture est elle-même notée : l'écran ne se rafraîchit donc
 * jamais seul, il ne lit que sur demande.
 */

interface Actor {
  id: string;
  type: "account" | "portal" | "system" | "anonyme";
  name: string | null;
  username: string | null;
}
interface Entry {
  id: string;
  at: string;
  actor: Actor;
  roles: string[];
  action: string;
  kind: string;
  patient: { id: string; identifier: string; name: string } | null;
  detail: { shown: { key: string; value: string | number }[]; more: boolean };
}
interface Visitor {
  actor: Actor;
  roles: string[];
  reads: number;
  others: number;
  exceptional: number;
  last: string;
}
interface Picked {
  id: string;
  name: string;
}

const KINDS = ["read", "write", "export", "exceptional"] as const;
const KIND_FLAG: Record<string, string> = {
  read: "flag",
  write: "badge",
  export: "flag abnormal",
  exceptional: "flag critical",
};
const nameOf = (a: Actor): string =>
  a.type === "account" ? (a.name ?? a.username ?? a.id) : t(`audit.actor.${a.type}`);
const rolesOf = (roles: readonly string[]): string => roles.map((r) => t(`role.${r}`)).join(", ");
const familyOf = (action: string): string => action.split(".")[0] ?? "";

export function Audit(): ReactNode {
  const [tab, setTab] = useState<"log" | "patient">("log");
  const [patient, setPatient] = useState<Picked | null>(null);
  return (
    <section>
      <PageHead title={t("nav.audit")} sub={t("audit.sub")} />
      <Tabs
        name={t("nav.audit")}
        tabs={["log", "patient"] as const}
        current={tab}
        onPick={setTab}
        label={(x) => t(`audit.tab.${x}`)}
      />
      {tab === "log" ? (
        <Period
          onPatient={(p) => {
            setPatient(p);
            setTab("patient");
          }}
        />
      ) : patient ? (
        <PatientLog key={patient.id} patient={patient} onBack={() => setPatient(null)} />
      ) : (
        <div className="card stack">
          <h2>{t("audit.choosePatient")}</h2>
          <p className="muted">{t("audit.choosePatient.help")}</p>
          <PatientSearch
            label={t("audit.choosePatient")}
            onPick={(id, name) => setPatient({ id, name })}
          />
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ par période */

function Period({ onPatient }: { onPatient: (p: Picked) => void }): ReactNode {
  const [f, setF] = useState(() => ({
    from: todayLocal(),
    to: todayLocal(),
    actorId: "",
    family: "",
    action: "",
    kind: "",
  }));
  const [people, setPeople] = useState<{ id: string; username: string; name: string | null }[]>([]);
  const [error, setError] = useState<unknown>(null);
  const queryOf = (x: typeof f): string =>
    new URLSearchParams(Object.entries(x).filter(([, v]) => v)).toString();
  const [query, setQuery] = useState(() => queryOf(f));
  const [count, setCount] = useState(0);
  // Une seconde recherche identique relit le journal : la personne l'a demandée.
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    api<{ people: typeof people }>("/api/audit/people")
      .then((r) => setPeople(r.people))
      .catch(setError);
  }, []);
  const why =
    !f.from || !f.to
      ? t("why.auditPeriod")
      : f.to < f.from
        ? t("why.auditOrder")
        : Date.parse(f.to) - Date.parse(f.from) > 366 * 86_400_000
          ? t("why.auditYear")
          : null;
  const stale = queryOf(f) !== query;
  const actions = keysUnder("audit.action.").filter((a) => familyOf(a) === f.family);
  return (
    <div className="stack">
      <div className="card form" data-audit-filter>
        <div className="fields">
          <label>
            {t("audit.from")}
            <input
              type="date"
              value={f.from}
              max={todayLocal()}
              onChange={(e) => setF({ ...f, from: e.target.value })}
              data-field="from"
            />
          </label>
          <label>
            {t("audit.to")}
            <input
              type="date"
              value={f.to}
              onChange={(e) => setF({ ...f, to: e.target.value })}
              data-field="to"
            />
          </label>
          <label>
            {t("audit.person")}
            <select
              value={f.actorId}
              onChange={(e) => setF({ ...f, actorId: e.target.value })}
              data-field="person"
            >
              <option value="">{t("audit.everyone")}</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name ? `${p.name} · ${p.username}` : p.username}
                </option>
              ))}
              {(["portal", "system", "anonyme"] as const).map((x) => (
                <option key={x} value={x}>
                  {t(`audit.actor.${x}`)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("audit.kind")}
            <select
              value={f.kind}
              onChange={(e) => setF({ ...f, kind: e.target.value })}
              data-field="kind"
            >
              <option value="">{t("audit.allKinds")}</option>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`audit.kind.${k}`)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("audit.family")}
            <select
              value={f.family}
              onChange={(e) => setF({ ...f, family: e.target.value, action: "" })}
              data-field="family"
            >
              <option value="">{t("audit.allFamilies")}</option>
              {keysUnder("audit.family.").map((k) => (
                <option key={k} value={k}>
                  {t(`audit.family.${k}`)}
                </option>
              ))}
            </select>
          </label>
          {f.family && (
            <label>
              {t("audit.action")}
              <select
                value={f.action}
                onChange={(e) => setF({ ...f, action: e.target.value })}
                data-field="action"
              >
                <option value="">{t("audit.allActions")}</option>
                {actions.map((a) => (
                  <option key={a} value={a}>
                    {t(`audit.action.${a}`)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <ErrorBox error={error} />
        <div className="actions">
          <Btn
            className="primary"
            why={why}
            onClick={() => {
              setError(null);
              setQuery(queryOf(f));
              setTurn(turn + 1);
            }}
            data-audit-search
          >
            {t("audit.search")}
          </Btn>
          <Btn
            why={stale ? t("audit.stale") : count === 0 ? t("why.auditEmpty") : null}
            onClick={() => {
              setError(null);
              void saveCsv(`/api/audit?${query}&format=csv`, `audit-${f.from}-${f.to}.csv`).catch(
                setError,
              );
            }}
            data-audit-export
          >
            {t("audit.export")}
          </Btn>
        </div>
        <p className="muted">{t("audit.export.help")}</p>
      </div>
      <Lines key={`${query}/${turn}`} query={query} onPatient={onPatient} onCount={setCount} />
    </div>
  );
}

/* ------------------------------------------------------------------ par patient */

function PatientLog({ patient, onBack }: { patient: Picked; onBack: () => void }): ReactNode {
  const [people, setPeople] = useState<Visitor[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [person, setPerson] = useState<Actor | null>(null);
  useEffect(() => {
    api<{ people: Visitor[] }>(`/api/audit/patients/${patient.id}/visitors`)
      .then((r) => setPeople(r.people))
      .catch(setError);
  }, [patient.id]);
  return (
    <div className="stack">
      <div className="card stack" data-audit-visitors>
        <div className="row-top">
          <h2>{patient.name}</h2>
          <button onClick={onBack}>{t("audit.otherPatient")}</button>
        </div>
        <h3>{t("audit.visitors")}</h3>
        <ErrorBox error={error} />
        {!people && !error && <Skeleton rows={4} />}
        {people?.length === 0 && <Empty icon="audit">{t("audit.visitors.none")}</Empty>}
        {people && people.length > 0 && (
          <ScrollTable name={t("audit.visitors")}>
            <table className="table">
              <thead>
                <tr>
                  <th>{t("audit.person")}</th>
                  <th>{t("audit.reads")}</th>
                  <th>{t("audit.others")}</th>
                  <th>{t("audit.last")}</th>
                  <th>
                    <span className="visually-hidden">{t("audit.see")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {people.map((p) => (
                  <tr key={p.actor.id} data-visitor={p.actor.username ?? p.actor.id}>
                    <td>
                      <strong>{nameOf(p.actor)}</strong>
                      <br />
                      <span className="muted">{rolesOf(p.roles)}</span>
                      {p.exceptional > 0 && (
                        <>
                          {" "}
                          <span className="flag critical">{t("audit.kind.exceptional")}</span>
                        </>
                      )}
                    </td>
                    <td>{p.reads}</td>
                    <td>{p.others}</td>
                    <td className="nowrap">{showTime(p.last)}</td>
                    <td>
                      <button onClick={() => setPerson(p.actor)}>{t("audit.see")}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
        )}
      </div>
      <h2>{person ? t("audit.onlyPerson", { name: nameOf(person) }) : t("audit.allOfPatient")}</h2>
      {person && (
        <div className="actions">
          <button onClick={() => setPerson(null)}>{t("audit.showAll")}</button>
        </div>
      )}
      <Lines
        key={person?.id ?? ""}
        query={new URLSearchParams({
          patientId: patient.id,
          ...(person ? { actorId: person.id } : {}),
        }).toString()}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ lignes du journal */

function Lines({
  query,
  onPatient,
  onCount,
}: {
  query: string;
  onPatient?: (p: Picked) => void;
  onCount?: (n: number) => void;
}): ReactNode {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(true);
  const load = useCallback(
    async (before: string | null, known: Entry[]) => {
      setBusy(true);
      setError(null);
      try {
        const r = await api<{ entries: Entry[]; next: string | null }>(
          `/api/audit?${query}${before ? `&before=${before}` : ""}`,
        );
        const all = [...known, ...r.entries];
        setEntries(all);
        setNext(r.next);
        onCount?.(all.length);
      } catch (e) {
        setError(e);
        if (known.length === 0) onCount?.(0);
      } finally {
        setBusy(false);
      }
    },
    [query, onCount],
  );
  useEffect(() => {
    void load(null, []);
  }, [load]);
  return (
    <div className="card stack" data-audit-lines aria-busy={busy}>
      <ErrorBox error={error} />
      {!entries && !error && <Skeleton rows={6} />}
      {entries?.length === 0 && <Empty icon="audit">{t("audit.none")}</Empty>}
      {entries && entries.length > 0 && (
        <>
          <ScrollTable name={t("nav.audit")}>
            <table className="table">
              <thead>
                <tr>
                  <th>{t("audit.when")}</th>
                  <th>{t("audit.person")}</th>
                  <th>{t("audit.action")}</th>
                  {onPatient && <th>{t("audit.patient")}</th>}
                  <th>{t("audit.details")}</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((e) => (
                  <Line key={e.id} entry={e} onPatient={onPatient} />
                ))}
              </tbody>
            </table>
          </ScrollTable>
          <p className="muted" role="status">
            {t("audit.shown", { n: entries.length })}
          </p>
        </>
      )}
      {next && (
        <div className="actions">
          <button disabled={busy} onClick={() => void load(next, entries ?? [])} data-audit-next>
            {t("audit.next")}
          </button>
        </div>
      )}
    </div>
  );
}

function Line({
  entry: e,
  onPatient,
}: {
  entry: Entry;
  onPatient?: ((p: Picked) => void) | undefined;
}): ReactNode {
  const p = e.patient;
  return (
    <tr data-audit-line={e.action}>
      <td>{showTime(e.at)}</td>
      <td>
        <strong>{nameOf(e.actor)}</strong>
        <br />
        <span className="muted">
          {[e.actor.name ? e.actor.username : null, rolesOf(e.roles)].filter(Boolean).join(" · ")}
        </span>
      </td>
      <td>
        {t(`audit.action.${e.action}`)}
        <br />
        <span className={KIND_FLAG[e.kind]}>{t(`audit.kind.${e.kind}`)}</span>
      </td>
      {onPatient && (
        <td>
          {p && (
            <button className="ghost" onClick={() => onPatient({ id: p.id, name: p.name })}>
              {p.name} <span className="code">{p.identifier}</span>
            </button>
          )}
        </td>
      )}
      <td>
        {e.detail.shown.map((d) => (
          <div key={d.key}>
            <span className="muted">{t(`audit.detail.${d.key}`)} :</span>{" "}
            {d.key === "role" ? t(`role.${d.value}`) : d.value}
          </div>
        ))}
        {e.detail.more && <span className="muted">{t("audit.more")}</span>}
      </td>
    </tr>
  );
}
