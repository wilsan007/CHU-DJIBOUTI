import { useCallback, useEffect, useState, type ReactNode } from "react";
import { accessToken } from "../auth.ts";
import { api } from "../api.ts";
import { label, t } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import {
  Allergies,
  Btn,
  Empty,
  Callout,
  ErrorBox,
  Lane,
  Notice,
  PageHead,
  Skeleton,
  useDraft,
  useLive,
} from "../ui.tsx";
import { EquipmentAlert } from "./EquipmentFaults.tsx";

interface Request {
  id: string;
  number: string;
  actCode: string;
  labelFr: string;
  labelAr: string;
  status: string;
  scheduledFor: string | null;
  accession: string | null;
  patient: { name: string; identifier: string } | null;
  allergies?: { label: string }[];
}
export interface Study {
  id: string;
  modality: string | null;
  description: string | null;
  seriesCount: number;
  instanceCount: number;
  patientMatch: boolean;
}
interface Detail {
  studies: Study[];
  images: { id: string; filename: string; mime: string }[];
  reports: { version: number; findings: string; conclusion: string }[];
}

const toBase64 = (buf: ArrayBuffer): string => {
  let s = "";
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

async function authedBlob(path: string): Promise<string> {
  const res = await fetch(path, {
    headers: { authorization: `Bearer ${(await accessToken()) ?? ""}` },
  });
  if (!res.ok) throw new Error(String(res.status));
  return URL.createObjectURL(await res.blob());
}

/** Études DICOM rattachées à l'examen : aperçus chargés à la demande, jamais d'accès direct au serveur d'images. */
export function DicomStudies({ studies }: { studies: Study[] }): ReactNode {
  const [shown, setShown] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<unknown>(null);
  if (studies.length === 0) return null;
  const open = async (s: Study): Promise<void> => {
    setError(null);
    try {
      const list = await api<{ instances: { id: string }[] }>(
        `/api/imaging/studies/${s.id}/instances`,
      );
      const urls = await Promise.all(
        list.instances
          .slice(0, 12)
          .map((i) => authedBlob(`/api/imaging/studies/${s.id}/instances/${i.id}/preview`)),
      );
      setShown((cur) => ({ ...cur, [s.id]: urls }));
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div data-dicom>
      <h4>{t("imaging.dicom")}</h4>
      <ErrorBox error={error} />
      <ul className="plain">
        {studies.map((s) => (
          <li key={s.id} data-study={s.id} data-match={s.patientMatch}>
            {s.modality ?? "?"} · {t("imaging.dicom.count", { n: s.instanceCount })}{" "}
            {s.patientMatch ? (
              <button onClick={() => void open(s)}>{t("imaging.dicom.view")}</button>
            ) : (
              <span className="flag critical">{t("imaging.dicom.mismatch")}</span>
            )}
            <div className="thumbs">
              {(shown[s.id] ?? []).map((u) => (
                <img key={u} src={u} alt={t("imaging.dicom.image")} width={160} />
              ))}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export async function openImage(id: string): Promise<void> {
  window.open(await authedBlob(`/api/imaging/images/${id}`), "_blank");
}

export function Imaging(): ReactNode {
  const [notice, setNotice] = useState("");
  const live = useLive(
    useCallback(async () => {
      const r = await api<{ requests: Request[]; truncated: boolean }>("/api/imaging/requests");
      return {
        requests: r.requests.filter((x) => x.status !== "reported"),
        truncated: r.truncated,
      };
    }, []),
    5000,
  );
  const lanes = [
    ["imaging.lane.perform", "imaging.lane.performEmpty", ["pending", "scheduled"]],
    ["imaging.lane.report", "imaging.lane.reportEmpty", ["in_progress"]],
  ] as const;
  return (
    <section>
      <PageHead title={t("imaging.title")} />
      <div className="stack">
        <ErrorBox error={live.error} />
        <Notice>{notice}</Notice>
        <EquipmentAlert department="IMG" />
        {!live.data && !live.error && <Skeleton />}
        {live.data?.truncated && <Callout tone="warn">{t("common.truncated")}</Callout>}
        {live.data && (
          <div className="lanes two">
            {lanes.map(([title, empty, statuses]) => {
              const items = live.data?.requests.filter((r) =>
                (statuses as readonly string[]).includes(r.status),
              );
              return (
                <Lane key={title} title={t(title)} count={items?.length ?? 0}>
                  {items?.length === 0 && <Empty icon="imaging">{t(empty)}</Empty>}
                  {items?.map((r) => (
                    <RequestCard
                      key={r.id}
                      request={r}
                      onChanged={live.reload}
                      onNotice={setNotice}
                    />
                  ))}
                </Lane>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}

const NO_REPORT = { findings: "", conclusion: "" };

function RequestCard({
  request,
  onChanged,
  onNotice,
}: {
  request: Request;
  onChanged: () => Promise<void>;
  onNotice: (message: string) => void;
}): ReactNode {
  const [when, setWhen] = useState("");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [draft, setDraft] = useDraft<typeof NO_REPORT>(`report:${request.id}`);
  const { findings, conclusion } = draft ?? NO_REPORT;
  const write = (patch: Partial<typeof NO_REPORT>): void => {
    const next = { findings, conclusion, ...patch };
    setDraft(next.findings || next.conclusion ? next : null);
  };
  const [error, setError] = useState<unknown>(null);
  const loadDetail = useCallback(async () => {
    if (request.status === "in_progress")
      setDetail(await api<Detail>(`/api/imaging/requests/${request.id}`));
  }, [request.id, request.status]);
  useEffect(() => {
    loadDetail().catch(setError);
  }, [loadDetail]);
  const run = async (fn: () => Promise<string | void>): Promise<void> => {
    setError(null);
    onNotice("");
    try {
      const m = await fn();
      if (m) onNotice(m);
      await onChanged();
      await loadDetail();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <article className="card" data-exam={request.number}>
      <div className="card-head">
        <h3>{request.patient?.name}</h3>
        <span className="badge">{t(`imaging.status.${request.status}`)}</span>
        <span className="muted code">{request.patient?.identifier}</span>
      </div>
      <Allergies list={request.allergies} />
      <p>
        <strong>{label(request.labelFr, request.labelAr)}</strong>
        <br />
        <span className="muted">{t("imaging.request", { number: request.number })}</span>
      </p>
      {request.accession && (
        <p className="muted">{t("imaging.accession", { accession: request.accession })}</p>
      )}
      <ErrorBox error={error} />
      {(request.status === "pending" || request.status === "scheduled") && (
        <div className="form">
          {request.scheduledFor && (
            <p className="item">
              <Icon name="clock" size={18} />
              <strong>
                {new Date(request.scheduledFor).toLocaleString("fr-FR", {
                  dateStyle: "short",
                  timeStyle: "short",
                })}
              </strong>
            </p>
          )}
          <label>
            {t("imaging.schedule.at")}
            <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
          </label>
          <div className="actions">
            <Btn
              why={!when ? t("why.when") : null}
              onClick={() =>
                void run(async () => {
                  await api(`/api/imaging/requests/${request.id}/schedule`, {
                    method: "POST",
                    body: { scheduledFor: new Date(when).toISOString() },
                  });
                })
              }
            >
              {t("imaging.schedule")}
            </Btn>
            <button
              className="primary"
              onClick={() =>
                void run(async () => {
                  await api(`/api/imaging/requests/${request.id}/perform`, { method: "POST" });
                })
              }
            >
              {t("imaging.perform")}
            </button>
          </div>
        </div>
      )}
      {request.status === "in_progress" && (
        <div className="form">
          <DicomStudies studies={detail?.studies ?? []} />
          <p className="muted" data-image-count>
            {t("imaging.images", { count: detail?.images.length ?? 0 })}
          </p>
          <label>
            {t("imaging.upload")}
            <input
              type="file"
              accept="image/png,image/jpeg,application/pdf"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                void run(async () => {
                  await api(`/api/imaging/requests/${request.id}/images`, {
                    method: "POST",
                    body: {
                      filename: file.name,
                      mime: file.type,
                      dataBase64: toBase64(await file.arrayBuffer()),
                    },
                  });
                });
              }}
            />
          </label>
          <label>
            {t("imaging.findings")}
            <textarea
              rows={3}
              value={findings}
              onChange={(e) => write({ findings: e.target.value })}
            />
          </label>
          <label>
            {t("imaging.conclusion")}
            <textarea
              rows={2}
              value={conclusion}
              onChange={(e) => write({ conclusion: e.target.value })}
            />
          </label>
          <Btn
            className="primary"
            why={
              findings.trim().length < 3 || conclusion.trim().length < 3 ? t("why.fields") : null
            }
            onClick={() =>
              void run(async () => {
                const r = await api<{ version: number }>(
                  `/api/imaging/requests/${request.id}/report`,
                  {
                    method: "POST",
                    body: { findings: findings.trim(), conclusion: conclusion.trim() },
                  },
                );
                setDraft(null);
                return t("imaging.report.done", { version: r.version });
              })
            }
          >
            {t("imaging.report")}
          </Btn>
        </div>
      )}
    </article>
  );
}
