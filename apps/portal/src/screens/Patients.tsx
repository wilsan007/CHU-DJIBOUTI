import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, untilLoaded } from "../api.ts";
import { PatientSearch, showDate, showTime } from "../care.tsx";
import { t } from "../i18n.ts";
import {
  Btn,
  Callout,
  Empty,
  ErrorBox,
  Notice,
  PageHead,
  ScrollTable,
  Skeleton,
  Tabs,
  confirmAction,
} from "../ui.tsx";
import { PatientImport } from "./PatientImport.tsx";

/** Tenue du registre des patients : dossiers en double et reprise d'un ancien registre. */

interface Patient {
  id: string;
  identifier: string;
  kind: string;
  givenName: string | null;
  familyName: string | null;
  sex: string | null;
  birthDate: string | null;
  ageEstimated: boolean;
  phone: string | null;
  createdAt: string;
}
interface Overview extends Patient {
  reminderOptOut: boolean;
  consultations: number;
  prescriptions: number;
  orders: number;
  lastActivity: string | null;
  inBed: boolean;
}

const nameOf = (p: Patient): string =>
  [p.givenName, p.familyName].filter(Boolean).join(" ") || t("patient.unknown");
const birthOf = (p: Patient): string =>
  p.ageEstimated ? `≈ ${(p.birthDate ?? "").slice(0, 4)}` : showDate(p.birthDate);
const yesNo = (v: boolean): string => t(v ? "common.yes" : "common.no");

export function Patients(): ReactNode {
  const [tab, setTab] = useState<"merge" | "import">("merge");
  return (
    <section>
      <PageHead title={t("patients.title")} />
      <Tabs
        name={t("patients.title")}
        tabs={["merge", "import"] as const}
        current={tab}
        onPick={setTab}
        label={(x) => t(`patients.tab.${x}`)}
      />
      {tab === "merge" ? <Duplicates /> : <PatientImport />}
    </section>
  );
}

function Duplicates(): ReactNode {
  const [list, setList] = useState<{
    pairs: { patients: [Patient, Patient] }[];
    more: boolean;
  } | null>(null);
  const [comparing, setComparing] = useState<[string, string] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const read = useCallback(async () => {
    setList(await api<NonNullable<typeof list>>("/api/patients/duplicates"));
    setError(null);
  }, []);
  const load = (): void => void read().catch(setError);
  useEffect(() => untilLoaded(read, setError), [read]);

  if (comparing)
    return (
      <Compare
        ids={comparing}
        onBack={() => setComparing(null)}
        onDone={(message) => {
          setComparing(null);
          setNotice(message);
          load();
        }}
      />
    );
  const compare = (ids: [string, string]): void => {
    setNotice("");
    setComparing(ids);
  };
  return (
    <div className="stack">
      <Notice>{notice}</Notice>
      <ErrorBox error={error} />
      <div className="card">
        <h2>{t("patients.suggested")}</h2>
        <p className="muted">{t("patients.suggested.help")}</p>
        {!list && !error && <Skeleton />}
        {list?.pairs.length === 0 && <Empty icon="check">{t("patients.none")}</Empty>}
        {list && list.pairs.length > 0 && (
          <ScrollTable>
            <table className="table">
              <thead>
                <tr>
                  <th>{t("patients.first")}</th>
                  <th>{t("patients.second")}</th>
                  <th>
                    <span className="visually-hidden">{t("patients.compare")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.pairs.map(({ patients: [a, b] }) => (
                  <tr key={`${a.id}${b.id}`} data-pair={`${a.identifier} ${b.identifier}`}>
                    {[a, b].map((p) => (
                      <td key={p.id}>
                        <strong>{nameOf(p)}</strong> <span className="code">{p.identifier}</span>
                        <br />
                        <span className="muted">
                          {[birthOf(p), p.phone].filter(Boolean).join(" · ")}
                        </span>
                      </td>
                    ))}
                    <td>
                      <button
                        onClick={() => compare([a.id, b.id])}
                        aria-label={t("patients.compare.of", { a: a.identifier, b: b.identifier })}
                      >
                        {t("patients.compare")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
        )}
        {list?.more && <p className="muted">{t("patients.more", { n: list.pairs.length })}</p>}
      </div>
      <Manual onCompare={compare} />
    </div>
  );
}

/** Deux dossiers que la liste ne propose pas (nom très différent, numéro noté sur un papier). */
function Manual({ onCompare }: { onCompare: (ids: [string, string]) => void }): ReactNode {
  const [picked, setPicked] = useState<(Patient | null)[]>([null, null]);
  const [error, setError] = useState<unknown>(null);
  const put = (i: number, p: Patient | null): void =>
    setPicked((x) => x.map((old, k) => (k === i ? p : old)));
  const pick = async (i: number, id: string): Promise<void> => {
    setError(null);
    try {
      put(i, await api<Patient>(`/api/patients/${id}`));
    } catch (e) {
      setError(e);
    }
  };
  const [a, b] = picked;
  return (
    <div className="card" data-manual>
      <h2>{t("patients.manual")}</h2>
      <div className="fields">
        {picked.map((p, i) => (
          <div key={i} data-side={i}>
            <h3>{t(i === 0 ? "patients.first" : "patients.second")}</h3>
            {p ? (
              <p>
                <strong>{nameOf(p)}</strong> <span className="code">{p.identifier}</span>{" "}
                <button onClick={() => put(i, null)}>{t("agenda.changePatient")}</button>
              </p>
            ) : (
              <PatientSearch
                label={t(i === 0 ? "patients.search.first" : "patients.search.second")}
                onPick={(id) => void pick(i, id)}
              />
            )}
          </div>
        ))}
      </div>
      <ErrorBox error={error} />
      <div className="actions">
        <Btn
          className="primary"
          why={!a || !b ? t("why.twoFiles") : a.id === b.id ? t("why.sameFile") : null}
          onClick={() => a && b && onCompare([a.id, b.id])}
          data-compare
        >
          {t("patients.compare")}
        </Btn>
      </div>
    </div>
  );
}

const ROWS: [string, (p: Overview) => string][] = [
  ["patients.row.name", nameOf],
  ["reception.sex", (p) => (p.sex ? t(`reception.sex.${p.sex}`) : "—")],
  ["reception.birthDate", birthOf],
  ["reception.phone", (p) => p.phone ?? "—"],
  ["patients.row.optOut", (p) => yesNo(p.reminderOptOut)],
  ["patients.row.created", (p) => showTime(p.createdAt)],
];
const ACTIVITY: [string, (p: Overview) => string][] = [
  ["patients.row.consultations", (p) => String(p.consultations)],
  ["patients.row.prescriptions", (p) => String(p.prescriptions)],
  ["patients.row.orders", (p) => (p.orders >= 200 ? "200 +" : String(p.orders))],
  ["patients.row.last", (p) => (p.lastActivity ? showTime(p.lastActivity) : "—")],
  ["patients.row.inBed", (p) => yesNo(p.inBed)],
];

function Compare({
  ids,
  onBack,
  onDone,
}: {
  ids: [string, string];
  onBack: () => void;
  onDone: (notice: string) => void;
}): ReactNode {
  const [files, setFiles] = useState<Overview[] | null>(null);
  const [keep, setKeep] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [first, second] = ids;
  useEffect(() => {
    return untilLoaded(
      () =>
        api<{ patients: Overview[] }>(`/api/patients/compare?a=${first}&b=${second}`).then((r) =>
          setFiles(r.patients),
        ),
      setError,
    );
  }, [first, second]);

  const kept = files?.find((p) => p.id === keep);
  const dropped = files?.find((p) => p.id !== keep);
  const merge = async (): Promise<void> => {
    if (!kept || !dropped) return;
    const ok = await confirmAction(
      t("patients.merge.confirm", {
        from: dropped.identifier,
        fromName: nameOf(dropped),
        to: kept.identifier,
        toName: nameOf(kept),
      }),
      t("patients.merge.yes"),
    );
    if (!ok) return;
    setError(null);
    try {
      await api("/api/patients/merge", {
        method: "POST",
        body: { survivorId: kept.id, mergedId: dropped.id, reason: reason.trim() },
      });
      onDone(t("patients.merged", { from: dropped.identifier, to: kept.identifier }));
    } catch (e) {
      setError(e);
    }
  };
  const distinct = async (): Promise<void> => {
    setError(null);
    try {
      await api("/api/patients/distinct", {
        method: "POST",
        body: { firstId: first, secondId: second },
      });
      onDone(t("patients.distinct.done"));
    } catch (e) {
      setError(e);
    }
  };
  const bothInBed = files?.every((p) => p.inBed) ?? false;
  const already = files !== null && files[0]?.id === files[1]?.id;
  return (
    <div className="card stack" data-comparing>
      <h2>{t("patients.compare.title")}</h2>
      {!files && !error && <Skeleton />}
      {files && already && <Callout>{t("patients.already")}</Callout>}
      {files && !already && (
        <>
          <ScrollTable>
            <table className="table">
              <thead>
                <tr>
                  <th>{t("patient.identifier")}</th>
                  {files.map((p) => (
                    <th key={p.id}>
                      <span className="code">{p.identifier}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...ROWS, ...ACTIVITY].map(([key, value], i) => {
                  const [x, y] = files.map(value);
                  const differs = i < 4 && x !== y;
                  return (
                    <tr key={key}>
                      <th scope="row">
                        {t(key)}{" "}
                        {differs && <span className="flag abnormal">{t("patients.differs")}</span>}
                      </th>
                      <td>{x}</td>
                      <td>{y}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </ScrollTable>
          {bothInBed && <Callout tone="warn">{t("patients.bothInBed")}</Callout>}
          <fieldset>
            <legend>{t("patients.keep")}</legend>
            {files.map((p) => (
              <label className="checks" key={p.id}>
                <input
                  type="radio"
                  name="keep"
                  checked={keep === p.id}
                  disabled={p.kind === "provisional"}
                  onChange={() => setKeep(p.id)}
                  data-keep={p.identifier}
                />
                <span>
                  {nameOf(p)} <span className="code">{p.identifier}</span>
                  {p.kind === "provisional" && ` · ${t("why.linkReal")}`}
                </span>
              </label>
            ))}
          </fieldset>
          <p className="muted">{t("patients.keep.help")}</p>
          <label>
            {t("common.reason")}
            <input
              value={reason}
              maxLength={300}
              onChange={(e) => setReason(e.target.value)}
              data-merge-reason
            />
          </label>
        </>
      )}
      <ErrorBox error={error} />
      <div className="actions">
        <button onClick={onBack}>{t("common.backToList")}</button>
        {files && !already && (
          <>
            <button onClick={() => void distinct()} data-distinct>
              {t("patients.distinct")}
            </button>
            <Btn
              className="primary"
              why={
                bothInBed
                  ? t("why.bothInBed")
                  : !keep
                    ? t("why.keep")
                    : reason.trim().length < 3
                      ? t("why.reason", { n: 3 })
                      : null
              }
              onClick={() => void merge()}
              data-merge
            >
              {t("patients.merge")}
            </Btn>
          </>
        )}
      </div>
    </div>
  );
}
