import { useCallback, useState, type ReactNode } from "react";
import { api, can, invalidFields } from "../api.ts";
import {
  Fields,
  PatientSearch,
  sendValues,
  showBirth,
  showDate,
  showTime,
  toInput,
  todayLocal,
  type FieldSpec,
  type Values,
} from "../care.tsx";
import {
  DeathSummary,
  DeclareForm,
  TimeUnknown,
  factFields,
  factsMissing,
  sendFacts,
  type Place,
  type Subject,
} from "../deaths.tsx";
import { label, t } from "../i18n.ts";
import { addDays, printHtml, useRun } from "../inpatient.tsx";
import {
  Capped,
  Btn,
  Callout,
  Empty,
  ErrorBox,
  Notice,
  PageHead,
  Skeleton,
  Split,
  Tabs,
  confirmAction,
  useLiveFor,
} from "../ui.tsx";
import { UnknownFields, unknownBody, type UnknownPerson } from "./Reception.tsx";
import { Diagnoses, Summary, type Diagnosis } from "./stay/Summary.tsx";

/** P5-01 : déclarations de décès (médecin), garde et remise des corps (morgue), annulation d'une erreur (administration). */

interface Line {
  id: string;
  number: string;
  kind: "death" | "stillbirth";
  person: {
    name: string;
    identifier: string;
    unidentified: boolean;
    sex: "female" | "male" | null;
    birthDate: string | null;
    ageEstimated: boolean;
    birthRank: number | null;
  };
  diedAt: string;
  timeKnown: boolean;
  place: Place;
  medicoLegal: boolean | null;
  authorized: boolean;
  voided: boolean;
  custody: { location: string | null; receivedAt: string; releasedAt: string | null } | null;
}
interface Detail extends Line {
  version: number;
  certifiedBy: string | null;
  certifiedAt: string;
  /** Absent pour qui n'est pas médecin. */
  causes?: Diagnosis[];
  stay?: { id: string; number: string };
  authorization: {
    reference: string;
    authority: string;
    authorizedOn: string;
    by: string | null;
  } | null;
  custody: {
    location: string | null;
    receivedAt: string;
    receivedBy: string | null;
    belongings: string | null;
    releasedAt: string | null;
    releasedTo: string | null;
    releasedToLink: string | null;
    releasedDocument: string | null;
    releasedBy: string | null;
  } | null;
  blocker: "medico_legal_unknown" | "authorization_required" | null;
  voidedAt: string | null;
  voidedBy: string | null;
  voidReason: string | null;
  events: { kind: string; note: string | null; by: string | null; at: string }[];
}
interface Labelled {
  code: string;
  labelFr: string;
  labelAr: string;
  active: boolean;
}
interface Settings {
  places: (Labelled & { occupied: boolean })[];
  checks: Labelled[];
  certificate: {
    textFr: string | null;
    textAr: string | null;
    validatedBy: string | null;
    validatedOn: string | null;
  };
}

const nameOf = (d: Line): string =>
  d.kind === "stillbirth"
    ? t("deaths.stillbornOf", { name: d.person.name })
    : d.person.unidentified
      ? t("deaths.unidentified")
      : d.person.name;

type Tab = "present" | "register" | "declare" | "counts" | "settings";

export function Deaths(): ReactNode {
  const morgue = can("mortuary:manage");
  const tabs: Tab[] = [
    "present",
    "register",
    ...(can("stay:discharge") ? (["declare"] as const) : []),
    ...(morgue ? (["counts"] as const) : []),
    ...(morgue || can("catalog:manage") ? (["settings"] as const) : []),
  ];
  const [tab, setTab] = useState<Tab>("present");
  const [picked, setPicked] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  return (
    <section>
      <PageHead title={t("nav.deaths")} sub={t("deaths.sub")} />
      <Tabs
        name={t("nav.deaths")}
        tabs={tabs}
        current={tab}
        onPick={(x) => {
          setPicked(null);
          setNotice("");
          setTab(x);
        }}
        label={(x) => t(`deaths.tab.${x}`)}
      />
      <Notice keep>{notice}</Notice>
      {(tab === "present" || tab === "register") && (
        <List key={tab} open={tab === "present"} picked={picked} onPick={setPicked} />
      )}
      {tab === "declare" && (
        <Declare
          onDone={(message) => {
            setNotice(message);
            setTab("present");
          }}
        />
      )}
      {tab === "counts" && <DeathSummary />}
      {tab === "settings" && <SettingsPanel />}
    </section>
  );
}

/* ------------------------------------------------------------------ liste */

function flagOf(d: Line): { className: string; key: string } {
  if (d.voided) return { className: "flag", key: "voided" };
  if (d.custody?.releasedAt) return { className: "flag ok", key: "released" };
  if (d.custody) return { className: "badge go", key: "received" };
  return { className: "badge", key: "expected" };
}

function List({
  open,
  picked,
  onPick,
}: {
  open: boolean;
  picked: string | null;
  onPick: (id: string) => void;
}): ReactNode {
  const [period, setPeriod] = useState({ from: addDays(todayLocal(), -29), to: todayLocal() });
  const valid = period.from !== "" && period.to !== "" && period.from <= period.to;
  const live = useLiveFor(
    useCallback(
      async () =>
        !open && !valid
          ? []
          : (
              await api<{ deaths: Line[] }>(
                `/api/deaths?${open ? "open=true" : `from=${period.from}&to=${period.to}`}`,
              )
            ).deaths,
      [open, valid, period.from, period.to],
    ),
    open ? 60_000 : 0,
  );
  return (
    <Split
      picked={picked}
      list={
        <>
          {!open && (
            <div className="fields">
              {(["from", "to"] as const).map((k) => (
                <label key={k}>
                  {t(`qual.${k}`)}
                  <input
                    type="date"
                    value={period[k]}
                    onChange={(e) => setPeriod({ ...period, [k]: e.target.value })}
                    data-period={k}
                  />
                </label>
              ))}
            </div>
          )}
          {!open && !valid && <p className="muted">{t("why.period")}</p>}
          <ErrorBox error={live.error} />
          <Capped list="deaths" count={live.data?.length} />
          {!live.data && !live.error && <Skeleton rows={5} />}
          {live.data?.length === 0 && valid && (
            <Empty icon="deaths">{t(open ? "deaths.none" : "deaths.nonePeriod")}</Empty>
          )}
          <ul className="list">
            {live.data?.map((d) => {
              const flag = flagOf(d);
              return (
                <li key={d.id} data-death={d.number}>
                  <button
                    className={picked === d.id ? "row active" : "row"}
                    aria-current={picked === d.id ? "true" : undefined}
                    onClick={() => onPick(d.id)}
                  >
                    <span className="row-top">
                      <strong>{nameOf(d)}</strong>
                      <span className="code">{d.number}</span>
                    </span>
                    <span className="muted">
                      {d.person.identifier} · {showTime(d.diedAt)}
                    </span>
                    <span className="row-flags">
                      <span className={flag.className} data-state={flag.key}>
                        {t(`deaths.state.${flag.key}`)}
                        {flag.key === "received" && d.custody?.location
                          ? ` · ${d.custody.location}`
                          : ""}
                      </span>
                      {!d.voided && !d.custody?.releasedAt && (
                        <>
                          {d.medicoLegal === null && (
                            <span className="flag abnormal">{t("deaths.legal.unknown")}</span>
                          )}
                          {d.medicoLegal && !d.authorized && (
                            <span className="flag critical">{t("deaths.legal.waiting")}</span>
                          )}
                        </>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      }
    >
      {picked ? (
        <Card key={picked} id={picked} onChanged={live.reload} />
      ) : (
        <Empty icon="deaths" big>
          {t("deaths.pick")}
        </Empty>
      )}
    </Split>
  );
}

/* ------------------------------------------------------------------ fiche */

/** Une action et son formulaire, repliés tant qu'on n'en a pas besoin. */
function Action({
  name,
  id,
  fields,
  initial = {},
  why,
  danger,
  help,
  onSend,
}: {
  name: string;
  id: string;
  fields: readonly FieldSpec[];
  initial?: Values;
  why?: (v: Values) => string | null;
  danger?: boolean;
  help?: string;
  /** Faux : la personne a renoncé, la saisie est gardée. */
  onSend: (body: Values) => Promise<boolean>;
}): ReactNode {
  const [v, setV] = useState<Values>(initial);
  const [error, setError] = useState<unknown>(null);
  const missing = fields.some((f) => f.required && !String(v[f.key] ?? "").trim());
  return (
    <details data-action={id}>
      <summary>{name}</summary>
      <div className="form">
        {help && <p className="muted">{help}</p>}
        <Fields fields={fields} values={v} onChange={setV} wrong={invalidFields(error)} />
        <ErrorBox error={error} />
        <div className="actions">
          <Btn
            className={danger ? "primary danger" : "primary"}
            why={missing ? t("why.fields") : (why?.(v) ?? null)}
            onClick={() => {
              setError(null);
              onSend(sendValues(fields, v)).then((ok) => ok && setV(initial), setError);
            }}
          >
            {name}
          </Btn>
        </div>
      </div>
    </details>
  );
}
const REASON: FieldSpec = { key: "reason", type: "line", label: "common.reason", required: true };
const reasonWhy = (v: Values): string | null =>
  String(v["reason"] ?? "").trim().length < 5 ? t("why.reason", { n: 5 }) : null;

function Card({ id, onChanged }: { id: string; onChanged: () => Promise<void> }): ReactNode {
  // Lecture tracée dans l'audit : à l'ouverture et après chaque action, sans rafraîchissement automatique.
  const live = useLiveFor(
    useCallback(
      async () => ({
        d: await api<Detail>(`/api/deaths/${id}`),
        settings: await api<Settings>("/api/mortuary/settings"),
      }),
      [id],
    ),
  );
  const [notice, setNotice] = useState("");
  const [error, setError] = useState<unknown>(null);
  if (!live.data) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={6} />;
  const { d, settings } = live.data;
  const c = d.custody;
  const still = d.kind === "stillbirth";
  const morgue = can("mortuary:manage") && !d.voided;
  const doctor = can("stay:discharge") && !d.voided;
  const send =
    (path: string, message: string, method = "POST") =>
    async (body: Values): Promise<boolean> => {
      setNotice("");
      await api(`/api/deaths/${id}${path}`, { method, body });
      setNotice(message);
      await Promise.all([live.reload(), onChanged()]);
      return true;
    };
  const print = async (): Promise<void> => {
    setError(null);
    try {
      await printHtml(`/api/deaths/${id}/certificate`);
    } catch (e) {
      setError(e);
    }
  };
  const free = settings.places.filter((p) => p.active && !p.occupied);
  const place: FieldSpec = {
    key: "location",
    type: "choice",
    label: "deaths.location",
    options: free.map((p) => p.code),
    optionLabel: (code) => {
      const p = free.find((x) => x.code === code);
      return p ? `${code} · ${label(p.labelFr, p.labelAr)}` : code;
    },
    emptyLabel: "deaths.location.none",
  };
  const checks = settings.checks.filter((k) => k.active);
  const releaseFields: FieldSpec[] = [
    { key: "releasedTo", type: "line", label: "deaths.releasedTo", required: true },
    { key: "link", type: "line", label: "deaths.link" },
    { key: "document", type: "line", label: "deaths.document", required: true },
    ...(checks.length > 0
      ? [
          {
            key: "checks",
            type: "multi",
            label: "deaths.checks",
            options: checks.map((k) => k.code),
            optionLabel: (code: string) => {
              const k = checks.find((x) => x.code === code);
              return k ? label(k.labelFr, k.labelAr) : code;
            },
          } as const,
        ]
      : []),
  ];
  const flag = flagOf(d);
  const rows: [string, ReactNode][] = [
    ["deaths.identifier", d.person.identifier],
    ["reception.sex", d.person.sex && t(`reception.sex.${d.person.sex}`)],
    ["deaths.birth", d.person.birthDate && showBirth(d.person)],
    ["deaths.rank", d.person.birthRank],
    [
      still ? "deaths.bornAt" : d.timeKnown ? "deaths.diedAt" : "deaths.foundAt",
      showTime(d.diedAt),
    ],
    ["deaths.place", t(`deaths.place.${d.place}`)],
    [
      "deaths.legal",
      d.medicoLegal === null
        ? t("deaths.legal.unknown")
        : t(d.medicoLegal ? "common.yes" : "common.no"),
    ],
    [
      "deaths.authorization",
      d.authorization &&
        `${d.authorization.reference} · ${d.authorization.authority} · ${showDate(d.authorization.authorizedOn)}`,
    ],
    ["deaths.certifiedBy", `${d.certifiedBy ?? "—"} · ${showTime(d.certifiedAt)}`],
    ["deaths.receivedAt", c && `${showTime(c.receivedAt)} · ${c.receivedBy ?? "—"}`],
    ["deaths.location", c && !c.releasedAt && (c.location ?? t("deaths.location.none"))],
    ["deaths.belongings", c?.belongings],
    ["deaths.releasedAt", c?.releasedAt && `${showTime(c.releasedAt)} · ${c.releasedBy ?? "—"}`],
    ["deaths.releasedTo", [c?.releasedTo, c?.releasedToLink].filter(Boolean).join(" · ")],
    ["deaths.document", c?.releasedDocument],
  ];
  return (
    <div className="form" data-death-card={d.number} data-state={flag.key}>
      <div>
        <div className="row-top">
          <h2>{nameOf(d)}</h2>
          <span className={flag.className}>{t(`deaths.state.${flag.key}`)}</span>
        </div>
        <p className="muted code">{d.number}</p>
        <dl className="answers">
          {rows
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <div key={k}>
                <dt>{t(k)}</dt>
                <dd>{v}</dd>
              </div>
            ))}
        </dl>
      </div>
      {d.voided && (
        <Callout tone="warn">
          {t("deaths.voidedBy", {
            by: d.voidedBy ?? "—",
            at: d.voidedAt ? showTime(d.voidedAt) : "—",
            reason: d.voidReason ?? "",
          })}
        </Callout>
      )}
      {d.causes && (
        <div data-causes>
          <h3>{t("deaths.causes")}</h3>
          {d.causes.length === 0 && <p className="muted">{t("deaths.causes.none")}</p>}
          <ul className="plain">
            {d.causes.map((x) => (
              <li key={x.code}>
                <strong className="code">{x.code}</strong> {label(x.labelFr, x.labelAr)}
              </li>
            ))}
          </ul>
        </div>
      )}
      <ErrorBox error={error ?? live.error} />
      <Notice keep>{notice}</Notice>
      {!d.voided && (can("stay:discharge") || can("mortuary:manage")) && (
        <div className="actions">
          <button onClick={() => void print()} data-print-death>
            {t("deaths.print")}
          </button>
        </div>
      )}
      {!d.voided && d.blocker && !c?.releasedAt && (
        <div data-blocker={d.blocker}>
          <Callout tone="warn">{t(`deaths.blocker.${d.blocker}`)}</Callout>
        </div>
      )}

      {morgue && !c && (
        <Action
          id="receive"
          name={t("deaths.receive")}
          fields={[place, { key: "belongings", type: "text", label: "deaths.belongings" }]}
          onSend={send("/custody", t("deaths.received"))}
        />
      )}
      {morgue && c && !c.releasedAt && (
        <Action
          id="move"
          name={t("deaths.move")}
          fields={[place, REASON]}
          why={(v) => ((v["location"] || null) === c.location ? t("why.samePlace") : reasonWhy(v))}
          onSend={(body) =>
            send("/move", t("deaths.moved"))({ ...body, location: body["location"] ?? null })
          }
        />
      )}
      {morgue && d.blocker === "authorization_required" && (
        <Action
          id="authorize"
          name={t("deaths.authorize")}
          fields={[
            { key: "reference", type: "line", label: "deaths.auth.reference", required: true },
            { key: "authority", type: "line", label: "deaths.auth.authority", required: true },
            { key: "authorizedOn", type: "date", label: "deaths.auth.on", required: true },
          ]}
          onSend={send("/authorization", t("deaths.authorized"))}
        />
      )}
      {morgue && c && !c.releasedAt && (
        <Action
          id="release"
          name={t("deaths.release")}
          fields={releaseFields}
          help={t("deaths.release.help")}
          why={(v) =>
            d.blocker
              ? t(`deaths.blocker.${d.blocker}`)
              : checks.some((k) => !((v["checks"] as string[] | undefined) ?? []).includes(k.code))
                ? t("why.checks")
                : null
          }
          onSend={async (body) => {
            const question = t("deaths.release.confirm", {
              name: nameOf(d),
              to: String(body["releasedTo"]),
            });
            if (!(await confirmAction(question, t("deaths.release")))) return false;
            return send("/release", t("deaths.released"))(body);
          }}
        />
      )}
      {doctor && <Correct key={d.version} d={d} onSend={send("", t("deaths.corrected"), "PUT")} />}
      {can("death:void") && !d.voided && (
        <Action
          id="void"
          name={t("deaths.void")}
          danger
          help={t("deaths.void.help")}
          fields={[REASON, { key: "bedCode", type: "line", label: "deaths.void.bed" }]}
          why={reasonWhy}
          onSend={async (body) => {
            const question = t("deaths.void.confirm", { name: nameOf(d) });
            if (!(await confirmAction(question, t("deaths.void")))) return false;
            return send("/void", t("deaths.voided"))(body);
          }}
        />
      )}
      {d.stay && (
        <details data-stay-summary>
          <summary>{t("deaths.staySummary", { number: d.stay.number })}</summary>
          <Summary stayId={d.stay.id} />
        </details>
      )}

      <h3>{t("deaths.history")}</h3>
      <ul className="plain" data-events>
        {d.events.map((e, k) => (
          <li key={k}>
            <strong>{t(`deaths.event.${e.kind}`)}</strong>
            {e.note ? ` : ${e.note}` : ""}
            <br />
            <span className="muted">
              {showTime(e.at)} · {e.by ?? "—"}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Correct({
  d,
  onSend,
}: {
  d: Detail;
  onSend: (body: Values) => Promise<boolean>;
}): ReactNode {
  const still = d.kind === "stillbirth";
  const [f, setF] = useState<Values>({
    diedAt: new Date(Date.parse(d.diedAt) + 3 * 3_600_000).toISOString().slice(0, 16),
    place: d.place,
    medicoLegal: toInput({ key: "medicoLegal", type: "bool" }, d.medicoLegal),
  });
  const [unknownTime, setUnknownTime] = useState(!d.timeKnown);
  const [causes, setCauses] = useState<Diagnosis[]>(d.causes ?? []);
  const { error, run } = useRun();
  const fields = [...factFields(still), REASON];
  return (
    <details data-action="correct">
      <summary>{t("deaths.correct")}</summary>
      <div className="form">
        <Fields fields={fields} values={f} onChange={setF} wrong={invalidFields(error)} />
        {!still && <TimeUnknown checked={unknownTime} onChange={setUnknownTime} />}
        <Diagnoses title={t("deaths.causes")} list={causes} onChange={setCauses} />
        <ErrorBox error={error} />
        <div className="actions">
          <Btn
            className="primary"
            why={factsMissing(still, f) ?? reasonWhy(f)}
            onClick={() =>
              void run(async () => {
                await onSend({
                  diedAt: d.diedAt,
                  ...sendFacts(still, f),
                  reason: String(f["reason"]).trim(),
                  version: d.version,
                  timeKnown: !unknownTime,
                  causeCodes: causes.map((c) => c.code),
                });
              })
            }
          >
            {t("deaths.correct")}
          </Btn>
        </div>
      </div>
    </details>
  );
}

/* ------------------------------------------------------------------ déclarer sans séjour ni passage */

function Declare({ onDone }: { onDone: (message: string) => void }): ReactNode {
  const [unknown, setUnknown] = useState<UnknownPerson | null>(null);
  const [subject, setSubject] = useState<Subject | null>(null);
  const body = unknown && unknownBody(unknown);
  if (subject)
    return (
      <div className="card">
        <DeclareForm
          subject={subject}
          place="arrival"
          onCancel={() => setSubject(null)}
          onDone={async (message) => onDone(message)}
        />
      </div>
    );
  return (
    <div className="card stack" data-declare-search>
      <h2>{t("deaths.tab.declare")}</h2>
      <p className="muted">{t("deaths.declare.help")}</p>
      {!unknown && (
        <PatientSearch
          label={t("reception.search")}
          living
          onPick={(patientId, name) => setSubject({ patientId, name })}
        />
      )}
      {unknown && <UnknownFields value={unknown} onChange={setUnknown} />}
      <div className="actions">
        {unknown ? (
          <>
            <button onClick={() => setUnknown(null)}>{t("common.cancel")}</button>
            <Btn
              className="primary"
              why={body ? null : t("why.age")}
              onClick={() => body && setSubject({ unknown: body, name: t("deaths.unidentified") })}
              data-unknown-next
            >
              {t("deaths.continue")}
            </Btn>
          </>
        ) : (
          <button onClick={() => setUnknown({ sex: "", age: "", note: "" })} data-declare-unknown>
            {t("deaths.declare.unknown")}
          </button>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ réglages */

const LABEL_FIELDS: readonly FieldSpec[] = [
  { key: "code", type: "line", label: "deaths.set.code", required: true },
  { key: "labelFr", type: "line", label: "deaths.set.fr", required: true },
  { key: "labelAr", type: "line", label: "deaths.set.ar", required: true },
];
const CERTIFICATE_FIELDS: readonly FieldSpec[] = [
  { key: "textFr", type: "text", label: "deaths.set.textFr" },
  { key: "textAr", type: "text", label: "deaths.set.textAr" },
  { key: "validatedBy", type: "line", label: "deaths.set.validatedBy" },
  { key: "validatedOn", type: "date", label: "deaths.set.validatedOn" },
];

function SettingsPanel(): ReactNode {
  const live = useLiveFor(useCallback(() => api<Settings>("/api/mortuary/settings"), []));
  const { error, notice, run } = useRun(live.reload);
  const s = live.data;
  if (!s) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={6} />;
  const rules = can("catalog:manage");
  const section = (kind: "places" | "checks", rows: Settings["places"] | Labelled[]): ReactNode => {
    const editable = kind === "places" || rules;
    return (
      <div className="card stack" data-settings={kind}>
        <h2>{t(`deaths.set.${kind}`)}</h2>
        <p className="muted">{t(`deaths.set.${kind}.help`)}</p>
        {rows.length === 0 && <Empty icon="deaths">{t(`deaths.set.${kind}.none`)}</Empty>}
        <ul className="plain">
          {rows.map((r) => {
            const occupied = "occupied" in r && r.occupied === true;
            return (
              <li key={r.code} className="item" data-setting={r.code}>
                <span className="grow">
                  <strong className="code">{r.code}</strong> {label(r.labelFr, r.labelAr)}
                </span>
                {occupied && <span className="badge">{t("deaths.set.occupied")}</span>}
                {!r.active && <span className="flag">{t("deaths.set.inactive")}</span>}
                {editable && (
                  <Btn
                    className="ghost"
                    why={occupied ? t("why.placeOccupied") : null}
                    onClick={() =>
                      void run(async () => {
                        await api(`/api/mortuary/${kind}/${encodeURIComponent(r.code)}`, {
                          method: "PUT",
                          body: { labelFr: r.labelFr, labelAr: r.labelAr, active: !r.active },
                        });
                        return t("care.saved");
                      })
                    }
                  >
                    {t(r.active ? "deaths.set.retire" : "deaths.set.restore")}
                  </Btn>
                )}
              </li>
            );
          })}
        </ul>
        {editable && (
          <Action
            id={`add-${kind}`}
            name={t(`deaths.set.${kind}.add`)}
            fields={LABEL_FIELDS}
            why={(v) =>
              /^[A-Za-z0-9-]{1,20}$/.test(String(v["code"]).trim()) ? null : t("why.placeCode")
            }
            onSend={async ({ code, ...body }) => {
              await api(`/api/mortuary/${kind}/${encodeURIComponent(String(code))}`, {
                method: "PUT",
                body,
              });
              await live.reload();
              return true;
            }}
          />
        )}
      </div>
    );
  };
  return (
    <div className="stack">
      <ErrorBox error={error ?? live.error} />
      <Notice>{notice}</Notice>
      {section("places", s.places)}
      {section("checks", s.checks)}
      <div className="card stack" data-settings="certificate">
        <h2>{t("deaths.set.certificate")}</h2>
        <p className="muted">{t("deaths.set.certificate.help")}</p>
        {s.certificate.validatedBy ? (
          <p>
            {t("deaths.set.certificate.validated", {
              by: s.certificate.validatedBy,
              on: showDate(s.certificate.validatedOn),
            })}
          </p>
        ) : (
          <Callout tone="warn">{t("deaths.set.certificate.waiting")}</Callout>
        )}
        {rules && <Certificate saved={s.certificate} onSaved={live.reload} />}
      </div>
    </div>
  );
}

function Certificate({
  saved,
  onSaved,
}: {
  saved: Settings["certificate"];
  onSaved: () => Promise<void>;
}): ReactNode {
  return (
    <Action
      key={JSON.stringify(saved)}
      id="certificate"
      name={t("deaths.set.certificate.save")}
      fields={CERTIFICATE_FIELDS}
      initial={{ ...saved }}
      why={(v) =>
        Boolean(v["validatedBy"]) !== Boolean(v["validatedOn"])
          ? t("why.validation")
          : v["validatedBy"] && !(v["textFr"] && v["textAr"])
            ? t("why.certificateText")
            : null
      }
      onSend={async (body) => {
        await api("/api/mortuary/certificate", {
          method: "PUT",
          body: { textFr: null, textAr: null, validatedBy: null, validatedOn: null, ...body },
        });
        await onSaved();
        return true;
      }}
    />
  );
}
