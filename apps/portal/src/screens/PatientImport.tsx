import { useRef, useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { t } from "../i18n.ts";
import { Btn, Callout, ErrorBox, Notice, ScrollTable, confirmAction } from "../ui.tsx";

/** Reprise d'un ancien registre : toujours un essai d'abord, puis l'import du même contenu. */

const HEADER = ["id_externe", "prenom", "nom", "sexe", "date_naissance", "age_estime", "telephone"];

interface Report {
  total: number;
  created: number;
  alreadyImported: number;
  invalid: { line: number; columns: string[] }[];
  duplicates: {
    line: number;
    externalId: string;
    candidates: { identifier: string; name: string; line: number | null }[];
  }[];
}

/** Un tableur ancien enregistre en Windows-1252 : lu comme de l'UTF-8, « Zeïneb » serait abîmé. */
export async function readText(file: File): Promise<string> {
  const bytes = await file.arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

export function download(name: string, rows: (string | number)[][]): void {
  // Une cellule qui commence par = + - @ serait lue comme une formule par un tableur.
  const cell = (v: string | number): string => {
    const s = String(v);
    return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  };
  const text = `${rows.map((r) => r.map(cell).join(";")).join("\r\n")}\r\n`;
  const url = URL.createObjectURL(new Blob(["\ufeff", text], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const columnsOf = (columns: string[]): string =>
  columns.map((c) => t(`import.col.${c}`)).join(", ");
const likeOf = (d: Report["duplicates"][number]): string =>
  d.candidates
    .map((c) =>
      c.line === null
        ? `${c.name} (${c.identifier})`
        : t("import.sameAsLine", { name: c.name, line: c.line }),
    )
    .join(", ");

export function PatientImport(): ReactNode {
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [applied, setApplied] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const choose = async (f: File | undefined): Promise<void> => {
    setReport(null);
    setApplied(false);
    setError(null);
    setFile(f ? { name: f.name, text: await readText(f) } : null);
  };
  const send = async (apply: boolean): Promise<void> => {
    if (!file) return;
    if (apply) {
      const ok = await confirmAction(
        t("import.confirm", { n: report?.created ?? 0 }),
        t("import.apply"),
      );
      if (!ok) return;
    }
    setError(null);
    setBusy(true);
    try {
      setReport(
        await api<Report>(`/api/patients/import${apply ? "?apply=true" : ""}`, {
          method: "POST",
          csv: file.text,
        }),
      );
      setApplied(apply);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const r = report;
  const left = r ? r.invalid.length + r.duplicates.length : 0;
  return (
    <div className="stack">
      <div className="card stack">
        <h2>{t("import.title")}</h2>
        <p className="muted">{t("import.help")}</p>
        <label>
          {t("import.file")}
          <input
            ref={input}
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => void choose(e.target.files?.[0])}
            data-import-file
          />
        </label>
        <div className="actions">
          <Btn
            className={r ? "" : "primary"}
            why={!file ? t("why.importFile") : busy ? t("import.busy") : null}
            onClick={() => void send(false)}
            data-import-try
          >
            {t("import.try")}
          </Btn>
          <button onClick={() => download("modele-patients.csv", [HEADER])} data-import-model>
            {t("import.model")}
          </button>
        </div>
        <ErrorBox error={error} />
      </div>
      {r && (
        <div className="card stack" data-import-report>
          <h2>{t(applied ? "import.done" : "import.result")}</h2>
          {applied ? (
            <Notice keep>{t("import.created", { n: r.created })}</Notice>
          ) : (
            <Callout>{t("import.trial")}</Callout>
          )}
          <ScrollTable>
            <table className="table">
              <tbody>
                {(
                  [
                    ["import.total", r.total],
                    [applied ? "import.count.created" : "import.count.toCreate", r.created],
                    ["import.count.already", r.alreadyImported],
                    ["import.count.invalid", r.invalid.length],
                    ["import.count.duplicates", r.duplicates.length],
                  ] as const
                ).map(([key, n]) => (
                  <tr key={key}>
                    <th scope="row">{t(key)}</th>
                    <td className="num" data-count={key}>
                      {n}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
          {r.invalid.length > 0 && (
            <>
              <h3>{t("import.count.invalid")}</h3>
              <ScrollTable>
                <table className="table">
                  <thead>
                    <tr>
                      <th>{t("import.line")}</th>
                      <th>{t("import.toFix")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.invalid.map((x) => (
                      <tr key={x.line} data-invalid-line={x.line}>
                        <td>{x.line}</td>
                        <td>{columnsOf(x.columns)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollTable>
            </>
          )}
          {r.duplicates.length > 0 && (
            <>
              <h3>{t("import.count.duplicates")}</h3>
              <p className="muted">{t("import.duplicates.help")}</p>
              <ScrollTable>
                <table className="table">
                  <thead>
                    <tr>
                      <th>{t("import.line")}</th>
                      <th>{t("import.col.id_externe")}</th>
                      <th>{t("import.like")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.duplicates.map((x) => (
                      <tr key={x.line} data-duplicate-line={x.line}>
                        <td>{x.line}</td>
                        <td className="code">{x.externalId}</td>
                        <td>{likeOf(x)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollTable>
            </>
          )}
          <div className="actions">
            {!applied && (
              <Btn
                className="primary"
                why={r.created === 0 ? t("why.nothingToImport") : busy ? t("import.busy") : null}
                onClick={() => void send(true)}
                data-import-apply
              >
                {t("import.apply")}
              </Btn>
            )}
            {left > 0 && (
              <button
                onClick={() =>
                  download("lignes-a-revoir.csv", [
                    [t("import.line"), t("import.col.id_externe"), t("import.toFix")],
                    ...r.invalid.map((x) => [x.line, "", columnsOf(x.columns)]),
                    ...r.duplicates.map((x) => [
                      x.line,
                      x.externalId,
                      `${t("import.like")} : ${likeOf(x)}`,
                    ]),
                  ])
                }
                data-import-left
              >
                {t("import.left", { n: left })}
              </button>
            )}
            {applied && (
              <button
                onClick={() => {
                  if (input.current) input.current.value = "";
                  void choose(undefined);
                }}
              >
                {t("import.another")}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
