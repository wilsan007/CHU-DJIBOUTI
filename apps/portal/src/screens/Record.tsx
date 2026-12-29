import { useCallback, useState, type ReactNode } from "react";
import { api, can } from "../api.ts";
import { PatientSearch } from "../care.tsx";
import { DocumentList, ReportDialog } from "../Documents.tsx";
import { t } from "../i18n.ts";
import {
  Allergies,
  Callout,
  Capped,
  Deceased,
  Empty,
  ErrorBox,
  Notice,
  PageHead,
  PatientBand,
  Skeleton,
  Split,
  Tabs,
  useLive,
} from "../ui.tsx";
import { ImagingReports, OrderForm, Results, type Banner } from "./Doctor.tsx";

/** Consultation récente du praticien connecté (`/api/consultations/recent`). */
export interface RecentConsultation {
  id: string;
  patientId: string;
  encounterId: string;
  encounterOpen: boolean;
  openedAt: string;
  status: "draft" | "closed";
  patient: { name: string; identifier: string; deceasedAt?: string | null } | null;
}
interface Picked {
  id: string;
  name: string;
  identifier: string;
}
interface HistoryItem {
  kind: Kind;
  id: string;
  date: string;
  title: string;
  status: string;
}

const KINDS = ["consultation", "prescription", "order"] as const;
type Kind = (typeof KINDS)[number];
/** Les libellés d'état existent déjà pour la pharmacie et pour les demandes d'un séjour. */
const STATUS_PREFIX: Record<Kind, string> = {
  consultation: "record.status",
  prescription: "pharmacy.status",
  order: "hosp.order.status",
};

const DATE = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Africa/Djibouti",
  dateStyle: "short",
  timeStyle: "short",
});
const when = (iso: string): string => DATE.format(new Date(iso));

/** Dossier d'un patient hors de la file d'attente : relire, voir un résultat arrivé plus tard, demander un examen oublié. */
export function Record(): ReactNode {
  const [picked, setPicked] = useState<Picked | null>(null);
  const [notice, setNotice] = useState("");
  // Sans rafraîchissement automatique : chaque lecture de cette liste est tracée.
  const recent = useLive(
    useCallback(
      async () =>
        can("clinical:write")
          ? (await api<{ consultations: RecentConsultation[] }>("/api/consultations/recent"))
              .consultations
          : [],
      [],
    ),
  );
  // Un patient vu plusieurs fois n'apparaît qu'une fois, à sa consultation la plus récente.
  const mine = (recent.data ?? []).filter(
    (c, i, all) => all.findIndex((x) => x.patientId === c.patientId) === i,
  );
  const pick = (p: Picked): void => {
    setPicked(p);
    setNotice("");
  };

  return (
    <section>
      <PageHead title={t("record.title")} sub={t("record.hint")} />
      <div className="stack">
        <Notice>{notice}</Notice>
        <Split
          picked={picked?.id ?? null}
          list={
            <>
              <PatientSearch
                label={t("record.search")}
                onPick={(id, name) => pick({ id, name, identifier: "" })}
              />
              {can("clinical:write") && (
                <>
                  <h2>{t("record.recent")}</h2>
                  <ErrorBox error={recent.error} />
                  <Capped list="recentConsultations" count={recent.data?.length} />
                  {!recent.data && !recent.error && <Skeleton />}
                  {recent.data && mine.length === 0 && (
                    <Empty icon="record">{t("record.recentEmpty")}</Empty>
                  )}
                  <ul className="list" data-recent>
                    {mine.map((c) => (
                      <li key={c.patientId}>
                        <button
                          className={picked?.id === c.patientId ? "row active" : "row"}
                          aria-current={picked?.id === c.patientId ? "true" : undefined}
                          onClick={() =>
                            pick({
                              id: c.patientId,
                              name: c.patient?.name ?? "",
                              identifier: c.patient?.identifier ?? "",
                            })
                          }
                        >
                          <span className="row-top">
                            <strong>{c.patient?.name}</strong>
                            <span className="code">{c.patient?.identifier}</span>
                          </span>
                          <span className="row-flags">
                            <Deceased at={c.patient?.deceasedAt} />
                            <span className="muted">{when(c.openedAt)}</span>
                            <span className="badge">{t(`record.status.${c.status}`)}</span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          }
        >
          {picked ? (
            <PatientRecord
              key={picked.id}
              patient={picked}
              recent={recent.data}
              onSent={setNotice}
            />
          ) : (
            <Empty icon="record" big>
              {t("record.pick")}
            </Empty>
          )}
        </Split>
      </div>
    </section>
  );
}

function PatientRecord({
  patient,
  recent,
  onSent,
}: {
  patient: Picked;
  recent: RecentConsultation[] | null;
  onSent: (m: string) => void;
}): ReactNode {
  const tabs = [
    "history" as const,
    "documents" as const,
    ...(can("lab:read") ? (["results"] as const) : []),
    ...(can("imaging:read") ? (["imaging"] as const) : []),
  ];
  const [tab, setTab] = useState<(typeof tabs)[number]>("history");
  const [version, setVersion] = useState(0);
  const live = useLive(
    useCallback(
      () => api<Banner & { id: string }>(`/api/patients/${patient.id}/banner`),
      [patient.id],
    ),
  );
  const banner = live.data;
  // Dossier fusionné entre-temps : le bandeau renvoie le dossier conservé, seul accepté pour une nouvelle demande.
  const patientId = banner?.id ?? patient.id;
  const seen = (recent ?? []).filter(
    (c) => c.patientId === patient.id || c.patientId === patientId,
  );
  const open = seen.find((c) => c.encounterOpen);

  return (
    <div className="form" data-record={banner?.identifier ?? patient.identifier}>
      <PatientBand
        name={banner?.name || patient.name}
        id={banner?.identifier ?? patient.identifier}
        meta={
          banner?.age !== null && banner?.age !== undefined
            ? t("patient.age", { n: banner.age })
            : null
        }
        deceasedAt={banner?.deceasedAt}
      >
        <Allergies list={banner?.allergies} />
      </PatientBand>
      <ErrorBox error={live.error} />
      <Tabs
        name={t("record.title")}
        tabs={tabs}
        current={tab}
        onPick={setTab}
        label={(x) => t(`record.tab.${x}`)}
      />
      {tab === "history" && <History key={version} patientId={patientId} />}
      {tab === "documents" && (
        <div className="block">
          <DocumentList patientId={patientId} />
        </div>
      )}
      {tab === "results" && (
        <Results
          patientId={patientId}
          empty={<Empty icon="lab">{t("record.results.empty")}</Empty>}
        />
      )}
      {tab === "imaging" && (
        <ImagingReports
          patientId={patientId}
          empty={<Empty icon="imaging">{t("record.imaging.empty")}</Empty>}
        />
      )}
      {can("order:place") &&
        recent &&
        banner &&
        (open && !banner.deceasedAt ? (
          <OrderForm
            entry={{ id: open.encounterId, patientId, encounterId: open.encounterId }}
            onSent={(message) => {
              onSent(message);
              setVersion((v) => v + 1);
            }}
          />
        ) : (
          <Callout>
            <p data-no-order>
              {t(
                banner.deceasedAt
                  ? "record.deceased"
                  : seen.length > 0
                    ? "record.closed"
                    : "record.notMine",
              )}
            </p>
          </Callout>
        ))}
    </div>
  );
}

function History({ patientId }: { patientId: string }): ReactNode {
  const [hidden, setHidden] = useState<ReadonlySet<Kind>>(new Set());
  const [report, setReport] = useState<string | null>(null);
  const live = useLive(
    useCallback(
      async () => (await api<{ items: HistoryItem[] }>(`/api/patients/${patientId}/history`)).items,
      [patientId],
    ),
  );
  const shown = (live.data ?? []).filter((i) => !hidden.has(i.kind));
  return (
    <div className="block" data-history>
      <fieldset className="order-group">
        <legend>{t("record.filter")}</legend>
        <div className="checks inline">
          {KINDS.map((k) => (
            <label key={k}>
              <input
                type="checkbox"
                checked={!hidden.has(k)}
                onChange={(e) => {
                  const next = new Set(hidden);
                  if (e.target.checked) next.delete(k);
                  else next.add(k);
                  setHidden(next);
                }}
                data-kind={k}
              />
              {t(`record.kind.${k}`)}
            </label>
          ))}
        </div>
      </fieldset>
      <ErrorBox error={live.error} />
      {!live.data && !live.error && <Skeleton rows={3} />}
      {live.data && shown.length === 0 && <Empty icon="record">{t("record.history.empty")}</Empty>}
      <ul className="plain">
        {shown.map((i) => (
          <li key={`${i.kind}:${i.id}`} className="item" data-history-item={i.kind}>
            <span className="grow">
              <strong>{t(`record.kind.${i.kind}`)}</strong>{" "}
              {i.kind === "consultation" ? (
                i.title !== "Consultation" && i.title
              ) : (
                // Le titre de l'API est en français (« Demande O-000001 ») : seul le numéro est repris.
                <span className="code">{i.title.slice(i.title.lastIndexOf(" ") + 1)}</span>
              )}
              <br />
              <span className="muted">{when(i.date)}</span>
            </span>
            <span className="badge">{t(`${STATUS_PREFIX[i.kind]}.${i.status}`)}</span>
            {i.kind === "consultation" && i.status === "closed" && (
              <button onClick={() => setReport(i.id)}>{t("record.report")}</button>
            )}
          </li>
        ))}
      </ul>
      {report && <ReportDialog consultationId={report} onClose={() => setReport(null)} />}
    </div>
  );
}
