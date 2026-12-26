import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api, apiFile, can } from "./api.ts";
import { PatientSearch, VoidDialog, showTime } from "./care.tsx";
import { t } from "./i18n.ts";
import { PatientPrescriptions } from "./Prescriptions.tsx";
import { Icon } from "./icons.tsx";
import { Btn, Empty, ErrorBox, Modal, Notice, Skeleton, useLiveFor } from "./ui.tsx";

/** Pièces jointes d'une consultation, compte rendu archivé et documents d'un patient. */

export interface Attachment {
  id: string;
  filename: string;
  mime: string;
  size: number;
  title: string | null;
  uploadedAt: string;
  uploadedByName: string | null;
  voidedAt: string | null;
  voidReason: string | null;
}

/** Même limite que l'API. */
const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = ["image/png", "image/jpeg", "application/pdf"];
const sizeOf = (bytes: number): string =>
  bytes < 1024 * 1024
    ? t("doc.kb", { n: Math.max(1, Math.round(bytes / 1024)) })
    : t("doc.mb", { n: (bytes / 1024 / 1024).toFixed(1) });

const toBase64 = (file: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error ?? new Error("lecture"));
    reader.readAsDataURL(file);
  });

/** Photo de téléphone au-delà de la limite : réduite en JPEG. Un fichier accepté tel quel n'est jamais retouché. */
async function shrink(file: File): Promise<Blob | null> {
  try {
    const image = await createImageBitmap(file);
    for (const side of [3200, 2400, 1600]) {
      const k = Math.min(1, side / Math.max(image.width, image.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(image.width * k);
      canvas.height = Math.round(image.height * k);
      const pen = canvas.getContext("2d");
      if (!pen) return null;
      // Le JPEG n'a pas de transparence : un fond blanc, sinon il serait noir.
      pen.fillStyle = "#fff";
      pen.fillRect(0, 0, canvas.width, canvas.height);
      pen.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((done) =>
        canvas.toBlob(done, "image/jpeg", 0.88),
      );
      if (blob && blob.size <= MAX_BYTES) return blob;
    }
  } catch {
    // image illisible : refusée par l'appelant
  }
  return null;
}

/* ------------------------------------------------------------------ ouverture */

/** Compte rendu archivé, affiché dans une boîte puis imprimé tel quel. */
export function ReportDialog({
  consultationId,
  onClose,
}: {
  consultationId: string;
  onClose: () => void;
}): ReactNode {
  const frame = useRef<HTMLIFrameElement>(null);
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    api<{ html: string }>(`/api/consultations/${consultationId}/report`)
      .then((r) => setHtml(r.html))
      .catch(setError);
  }, [consultationId]);
  return (
    <Modal title={t("doc.report")} className="wide" onClose={onClose}>
      <ErrorBox error={error} />
      {html === null && !error && <Skeleton rows={6} />}
      {html !== null && (
        // Aucun script ne s'exécute dans la page du compte rendu.
        <iframe
          ref={frame}
          className="report-frame"
          title={t("doc.report")}
          sandbox="allow-same-origin allow-modals"
          srcDoc={html}
        />
      )}
      <div className="actions end">
        <button onClick={onClose} data-autofocus>
          {t("common.close")}
        </button>
        <Btn
          className="primary"
          why={html === null ? t("common.loading") : null}
          onClick={() => frame.current?.contentWindow?.print()}
          data-print-report
        >
          <Icon name="print" size={18} />
          {t("doc.print")}
        </Btn>
      </div>
    </Modal>
  );
}

function Picture({ file, onClose }: { file: Attachment; onClose: () => void }): ReactNode {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let mine: string | null = null;
    let gone = false;
    apiFile(`/api/attachments/${file.id}`)
      .then((blob) => {
        if (gone) return;
        mine = URL.createObjectURL(blob);
        setUrl(mine);
      })
      .catch((e: unknown) => !gone && setError(e));
    return () => {
      gone = true;
      if (mine) URL.revokeObjectURL(mine);
    };
  }, [file.id]);
  return (
    <Modal title={file.title ?? file.filename} className="wide" onClose={onClose}>
      <ErrorBox error={error} />
      {!url && !error && <Skeleton rows={6} />}
      {url && <img className="picture" src={url} alt={file.title ?? file.filename} />}
      <div className="actions end">
        {url && <button onClick={() => window.open(url, "_blank")}>{t("doc.fullSize")}</button>}
        <button onClick={onClose} data-autofocus>
          {t("common.close")}
        </button>
      </div>
    </Modal>
  );
}

function FileList({
  files,
  onChanged,
}: {
  files: Attachment[];
  onChanged: () => Promise<void>;
}): ReactNode {
  const [shown, setShown] = useState<Attachment | null>(null);
  const [voiding, setVoiding] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const open = async (f: Attachment): Promise<void> => {
    setError(null);
    if (f.mime !== "application/pdf") {
      setShown(f);
      return;
    }
    // Fenêtre ouverte pendant l'appui : après le téléchargement, le navigateur la bloquerait.
    const tab = window.open("", "_blank");
    try {
      const url = URL.createObjectURL(await apiFile(`/api/attachments/${f.id}`));
      if (tab) tab.location.href = url;
      else window.location.assign(url);
    } catch (e) {
      tab?.close();
      setError(e);
    }
  };
  return (
    <>
      <ErrorBox error={error} />
      <ul className="plain" data-files>
        {files.map((f) => (
          <li key={f.id} className="item" data-file={f.voidedAt ? "voided" : "active"}>
            <span className="grow">
              <strong className={f.voidedAt ? "voided" : undefined}>{f.title ?? f.filename}</strong>
              <br />
              <span className="muted">
                {f.title && (
                  <>
                    <bdi>{f.filename}</bdi> ·{" "}
                  </>
                )}
                {sizeOf(f.size)} · {showTime(f.uploadedAt)}
                {f.uploadedByName && (
                  <>
                    {" "}
                    · <bdi>{f.uploadedByName}</bdi>
                  </>
                )}
              </span>
              {f.voidedAt && (
                <>
                  <br />
                  <span className="muted">{t("doc.voided", { why: f.voidReason ?? "" })}</span>
                </>
              )}
            </span>
            {!f.voidedAt && (
              <>
                <button
                  onClick={() => void open(f)}
                  aria-label={`${t("doc.open")} : ${f.title ?? f.filename}`}
                >
                  {t("doc.open")}
                </button>
                {can("clinical:write") && (
                  <button
                    className="quiet-danger"
                    onClick={() => setVoiding(`/api/attachments/${f.id}/void`)}
                    aria-label={`${t("doc.void")} : ${f.title ?? f.filename}`}
                  >
                    {t("doc.void")}
                  </button>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
      {shown && <Picture file={shown} onClose={() => setShown(null)} />}
      <VoidDialog
        path={voiding}
        title={t("doc.void.title")}
        help={t("doc.void.help")}
        action={t("doc.void")}
        onClose={() => setVoiding(null)}
        onDone={onChanged}
      />
    </>
  );
}

/* ------------------------------------------------------------------ consultation */

export function Attachments({
  consultationId,
  files,
  onChanged,
}: {
  consultationId: string;
  files: Attachment[];
  onChanged: () => Promise<void>;
}): ReactNode {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const choose = (f: File | null): void => {
    setError(null);
    setNotice("");
    setProblem(
      !f
        ? ""
        : f.size === 0
          ? t("doc.empty")
          : !TYPES.includes(f.type)
            ? t("doc.type")
            : f.type === "application/pdf" && f.size > MAX_BYTES
              ? t("doc.tooBig")
              : "",
    );
    setFile(f);
  };
  const clear = (): void => {
    setFile(null);
    setTitle("");
    setProblem("");
    if (input.current) input.current.value = "";
  };
  const send = async (): Promise<void> => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const reduced = file.size > MAX_BYTES;
      const data = reduced ? await shrink(file) : file;
      if (!data) {
        setProblem(t("doc.tooBig"));
        return;
      }
      await api(`/api/consultations/${consultationId}/attachments`, {
        method: "POST",
        body: {
          filename: (reduced ? file.name.replace(/\.\w+$/, "") + ".jpg" : file.name).slice(-200),
          mime: reduced ? "image/jpeg" : file.type,
          dataBase64: await toBase64(data),
          ...(title.trim() ? { title: title.trim() } : {}),
        },
      });
      clear();
      setNotice(t(reduced ? "doc.addedReduced" : "doc.added"));
      await onChanged();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  if (files.length === 0 && !can("clinical:write")) return null;
  return (
    <div className="stack" data-attachments>
      <h4>{t("doc.attachments")}</h4>
      <Notice>{notice}</Notice>
      <FileList files={files} onChanged={onChanged} />
      {can("clinical:write") && (
        <details open={file !== null || undefined}>
          <summary>{t("doc.add")}</summary>
          <div className="form">
            <label>
              {t("doc.choose")}
              <input
                ref={input}
                type="file"
                accept={TYPES.join(",")}
                onChange={(e) => choose(e.target.files?.[0] ?? null)}
                data-file-input
              />
            </label>
            <label>
              {t("doc.title")}
              <input
                value={title}
                maxLength={120}
                onChange={(e) => setTitle(e.target.value)}
                data-file-title
              />
            </label>
            <ErrorBox error={error} />
            <div className="actions">
              <Btn
                className="primary"
                why={busy ? t("doc.sending") : !file ? t("why.file") : problem || null}
                onClick={() => void send()}
                data-send-file
              >
                {t("doc.send")}
              </Btn>
            </div>
          </div>
        </details>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ dossier du patient */

interface Documents {
  patient: { id: string; name: string; identifier: string };
  reports: {
    consultationId: string;
    openedAt: string;
    closedAt: string;
    practitionerName: string | null;
  }[];
  attachments: (Attachment & { consultationId: string })[];
}

/** Comptes rendus et pièces jointes de toutes les consultations du patient. Lu seulement quand on l'ouvre : l'accès est tracé. */
export function PatientDocuments({ patientId }: { patientId: string }): ReactNode {
  const [open, setOpen] = useState(false);
  if (!can("clinical:read")) return null;
  return (
    <details data-documents onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{t("doc.patient")}</summary>
      {open && <DocumentList patientId={patientId} />}
    </details>
  );
}

/** Retrouver le compte rendu d'un patient qui a quitté la file d'attente (sa consultation est clôturée). */
export function FindDocuments(): ReactNode {
  const [picked, setPicked] = useState<string | null>(null);
  if (!can("clinical:read")) return null;
  return (
    <details data-find-documents>
      <summary>{t("doc.find")}</summary>
      <PatientSearch label={t("doc.find.search")} onPick={setPicked} />
      {picked && (
        <Modal title={t("doc.patient")} className="wide" onClose={() => setPicked(null)}>
          <DocumentList patientId={picked} named />
          <PatientPrescriptions patientId={picked} />
          <div className="actions end">
            <button onClick={() => setPicked(null)} data-autofocus>
              {t("common.close")}
            </button>
          </div>
        </Modal>
      )}
    </details>
  );
}

function DocumentList({
  patientId,
  named = false,
}: {
  patientId: string;
  /** Rappelle de quel patient il s'agit, hors de son dossier ouvert. */
  named?: boolean;
}): ReactNode {
  const live = useLiveFor(
    useCallback(() => api<Documents>(`/api/patients/${patientId}/documents`), [patientId]),
  );
  const [report, setReport] = useState<string | null>(null);
  const { data } = live;
  if (!data) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={3} />;
  return (
    <div className="stack">
      <ErrorBox error={live.error} />
      {named && (
        <p>
          <strong>{data.patient.name}</strong>{" "}
          <span className="code">{data.patient.identifier}</span>
        </p>
      )}
      {data.reports.length + data.attachments.length === 0 && (
        <Empty icon="doctor">{t("doc.none")}</Empty>
      )}
      {data.reports.length > 0 && (
        <>
          <h4>{t("doc.reports")}</h4>
          <ul className="plain">
            {data.reports.map((r) => (
              <li key={r.consultationId} className="item" data-report={r.consultationId}>
                <span className="grow">
                  <strong>{showTime(r.openedAt)}</strong>
                  {r.practitionerName && ` · ${r.practitionerName}`}
                </span>
                <button
                  onClick={() => setReport(r.consultationId)}
                  aria-label={`${t("doc.open")} : ${t("doc.report")} ${showTime(r.openedAt)}`}
                >
                  {t("doc.open")}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {data.attachments.length > 0 && (
        <>
          <h4>{t("doc.attachments")}</h4>
          <FileList files={data.attachments} onChanged={live.reload} />
        </>
      )}
      {report && <ReportDialog consultationId={report} onClose={() => setReport(null)} />}
    </div>
  );
}
