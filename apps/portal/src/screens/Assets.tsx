import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, type Me } from "../api.ts";
import { AssetFigures, departmentLabel, type AssetSummary, type Fault } from "../assets.tsx";
import { Fold, FLOORS, floorName } from "../beds.tsx";
import { RecordForm, inputs, showDate, showTime, type FieldSpec, type Values } from "../care.tsx";
import { label, t } from "../i18n.ts";
import { openScreen } from "../nav.ts";
import {
  Btn,
  Callout,
  confirmAction,
  Empty,
  ErrorBox,
  Notice,
  PageHead,
  SearchBox,
  Skeleton,
  Split,
  Tabs,
  useLive,
  useLiveFor,
} from "../ui.tsx";

interface Asset {
  code: string;
  label: string;
  category: string;
  departmentCode: string | null;
  floor: number | null;
  room: string | null;
  quantity: number;
  brand: string | null;
  serialNumber: string | null;
  acquiredOn: string | null;
  note: string | null;
  retired: boolean;
  down: number;
  faulty: number;
}
interface AssetFile extends Asset {
  faults: Fault[];
  removals: {
    quantity: number;
    reason: string;
    removedByName: string | null;
    removedAt: string;
  }[];
}
interface Department {
  code: string;
  nameFr: string;
  nameAr: string;
}

const CATEGORIES = ["furniture", "it", "vehicle", "other"];
const STATES = ["down", "faulty", "ok"];
const OUTCOMES = ["repaired", "unfounded", "scrapped"];
const HEADER = "code,nom,famille,service,etage,chambre,nombre,marque,numero_serie,achat,remarque";
const itemUrl = (code: string): string => `/api/assets/items/${encodeURIComponent(code)}`;
/** « Étage 2 · 204 » : seulement ce qui est connu. */
const place = (a: { floor: number | null; room: string | null }): string =>
  [a.floor === null ? null : floorName(a.floor), a.room].filter(Boolean).join(" · ");

/** Biens durables ordinaires du CHU (les appareils médicaux ont leur écran « Biomédical ») : où ils sont, leur état, leurs pannes. Tout agent signale ; le magasin gère. */
export function Assets({ me }: { me: Me }): ReactNode {
  const manage = me.permissions.includes("asset:manage");
  const biomedical = me.permissions.includes("biomedical:manage");
  const [tab, setTab] = useState<"list" | "faults" | "new">("list");
  const [picked, setPicked] = useState<string | null>(null);
  /** Change après chaque écriture : les listes ouvertes se relisent. */
  const [version, setVersion] = useState(0);
  const live = useLive(
    useCallback(async () => {
      const [summary, d] = await Promise.all([
        api<AssetSummary>("/api/assets/summary"),
        api<{ departments: Department[] }>("/api/assets/departments"),
      ]);
      return { summary, departments: d.departments };
    }, []),
    30_000,
  );
  const changed = async (): Promise<void> => {
    setVersion((v) => v + 1);
    await live.reload();
  };
  const open = (code: string): void => {
    setPicked(code);
    setTab("list");
  };
  const summary = live.data?.summary;
  const names = new Map<string, string>([
    ...(summary?.departments ?? []).flatMap((d): [string, string][] =>
      d.code === null ? [] : [[d.code, departmentLabel(d)]],
    ),
    ...(live.data?.departments ?? []).map((d): [string, string] => [
      d.code,
      label(d.nameFr, d.nameAr),
    ]),
  ]);
  const fields = assetFields(live.data?.departments ?? [], names);
  return (
    <section>
      <PageHead title={t("assets.title")} />
      <Tabs
        name={t("assets.title")}
        tabs={manage ? (["list", "faults", "new"] as const) : (["list", "faults"] as const)}
        current={tab}
        onPick={setTab}
        label={(x) => t(`assets.tab.${x}`, { n: summary?.openFaults ?? 0 })}
      />
      <p className="asset-medical">
        {t("assets.medical")}{" "}
        <button
          className="ghost"
          data-medical-fault
          onClick={() => openScreen(biomedical ? "biomedical" : "mySpace")}
        >
          {t(biomedical ? "nav.biomedical" : "assets.medical.report")}
        </button>
        <span data-ambulance-elsewhere>{t("assets.ambulance")}</span>
      </p>
      <ErrorBox error={live.error} />
      {!live.data && !live.error && <Skeleton rows={6} />}
      {summary && tab === "list" && (
        <Split
          picked={picked}
          list={
            <AssetList summary={summary} version={version} picked={picked} onPick={setPicked} />
          }
        >
          {picked ? (
            <AssetPanel
              key={picked}
              code={picked}
              version={version}
              manage={manage}
              fields={fields}
              names={names}
              onChange={changed}
            />
          ) : (
            <Empty icon="assets" big>
              {t("assets.pick")}
            </Empty>
          )}
        </Split>
      )}
      {summary && tab === "faults" && (
        <Faults version={version} manage={manage} names={names} onOpen={open} onChange={changed} />
      )}
      {summary && tab === "new" && (
        <div className="cols wide-first">
          <div className="card" data-new-asset>
            <h2>{t("assets.new")}</h2>
            <p className="muted">{t("assets.new.help")}</p>
            <RecordForm
              draftKey="asset:new"
              fields={[{ key: "code", label: "assets.code", type: "line" }, ...fields]}
              initial={() => ({ quantity: "1" })}
              submit={t("assets.create")}
              onSubmit={async (v) => {
                const made = await api<Asset>("/api/assets", { method: "POST", body: body(v) });
                await changed();
                return t("assets.created", { code: made.code });
              }}
            />
          </div>
          <Import onDone={changed} />
        </div>
      )}
    </section>
  );
}

const body = (v: Values): Values => ({
  ...v,
  ...(v.floor === undefined ? {} : { floor: Number(v.floor) }),
});

const assetFields = (
  departments: readonly Department[],
  names: ReadonlyMap<string, string>,
): FieldSpec[] => [
  { key: "label", label: "assets.label", type: "line", required: true },
  {
    key: "category",
    label: "assets.category",
    type: "choice",
    options: CATEGORIES,
    optionPrefix: "assets.category.",
    required: true,
  },
  {
    key: "departmentCode",
    label: "assets.department",
    type: "choice",
    options: departments.map((d) => d.code),
    optionLabel: (code) => names.get(code) ?? code,
    emptyLabel: "assets.noDepartment",
  },
  {
    key: "floor",
    label: "assets.floor",
    type: "choice",
    options: FLOORS,
    optionLabel: (f) => floorName(Number(f)),
    emptyLabel: "beds.floor.none",
  },
  { key: "room", label: "assets.room", type: "line" },
  { key: "quantity", label: "assets.quantity", type: "number", required: true },
  { key: "brand", label: "assets.brand", type: "line" },
  { key: "serialNumber", label: "assets.serialNumber", type: "line" },
  { key: "acquiredOn", label: "assets.acquiredOn", type: "date" },
  { key: "note", label: "assets.note", type: "text" },
];

/* ------------------------------------------------------------------ liste */

function AssetList({
  summary,
  version,
  picked,
  onPick,
}: {
  summary: AssetSummary;
  version: number;
  picked: string | null;
  onPick: (code: string) => void;
}): ReactNode {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [state, setState] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const timer = setTimeout(() => setQuery(q.trim()), 250);
    return () => clearTimeout(timer);
  }, [q]);
  const filter = new URLSearchParams({
    ...(query && { q: query }),
    ...(category && { category }),
    ...(state && { state }),
  }).toString();
  const toggle = (id: string): void => {
    const next = new Set(open);
    if (!next.delete(id)) next.add(id);
    setOpen(next);
  };
  const rows = { version, picked, onPick };
  return (
    <div className="stack">
      <h2 className="visually-hidden">{t("assets.tab.list")}</h2>
      <div className="asset-filters">
        <SearchBox
          aria-label={t("assets.search")}
          value={q}
          maxLength={100}
          onChange={(e) => setQ(e.target.value)}
        />
        <select
          aria-label={t("assets.category")}
          value={category}
          onChange={(e) => setCategory(e.target.value)}
        >
          <option value="">{t("assets.category.all")}</option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {t(`assets.category.${c}`)}
            </option>
          ))}
        </select>
        <select
          aria-label={t("assets.state")}
          value={state}
          onChange={(e) => setState(e.target.value)}
        >
          <option value="">{t("assets.state.all")}</option>
          {STATES.map((s) => (
            <option key={s} value={s}>
              {t(`assets.state.${s}`)}
            </option>
          ))}
        </select>
      </div>
      {filter ? (
        <AssetRows filter={filter} {...rows} />
      ) : summary.departments.length === 0 ? (
        <Empty icon="assets">{t("assets.none")}</Empty>
      ) : (
        <div className="bed-tree" data-asset-tree>
          <AssetFigures n={summary} />
          {[...summary.departments]
            .sort((a, b) =>
              a.code === null
                ? 1
                : b.code === null
                  ? -1
                  : departmentLabel(a).localeCompare(departmentLabel(b)),
            )
            .map((d) => {
              const id = d.code ?? "-";
              return (
                <Fold
                  key={id}
                  id={id}
                  name={departmentLabel(d)}
                  taken={d.down}
                  total={d.total}
                  level="ward"
                  open={open.has(id)}
                  onToggle={() => toggle(id)}
                  figures={<AssetFigures n={d} />}
                >
                  <AssetRows filter={`department=${encodeURIComponent(id)}`} {...rows} />
                </Fold>
              );
            })}
        </div>
      )}
    </div>
  );
}

function AssetRows({
  filter,
  version,
  picked,
  onPick,
}: {
  filter: string;
  version: number;
  picked: string | null;
  onPick: (code: string) => void;
}): ReactNode {
  const live = useLiveFor(
    useCallback(
      // `version` ne part pas dans la demande : il oblige seulement à relire après une écriture.
      () => (void version, api<{ assets: Asset[]; more: boolean }>(`/api/assets?${filter}`)),
      [filter, version],
    ),
    30_000,
  );
  if (!live.data) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={3} />;
  if (live.data.assets.length === 0) return <p className="muted">{t("assets.noneHere")}</p>;
  return (
    <>
      <ErrorBox error={live.error} />
      <ul className="asset-list">
        {live.data.assets.map((a) => (
          <li key={a.code}>
            <button
              className={a.code === picked ? "row active" : "row"}
              aria-current={a.code === picked ? "true" : undefined}
              onClick={() => onPick(a.code)}
              data-asset={a.code}
            >
              <span className="row-top">
                <strong>
                  {a.label}
                  {a.quantity > 1 && <bdi dir="ltr">{` × ${a.quantity}`}</bdi>}
                </strong>
                <State a={a} />
              </span>
              <span className="muted">
                {[a.code, t(`assets.category.${a.category}`), place(a)].filter(Boolean).join(" · ")}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {live.data.more && <p className="muted">{t("assets.more")}</p>}
    </>
  );
}

/** État d'une ligne. Pour un lot, on dit combien sont touchés ; pour un bien seul, le mot suffit. */
function State({ a }: { a: Asset }): ReactNode {
  if (a.retired) return <span className="flag">{t("assets.retired")}</span>;
  if (a.down === 0 && a.faulty === 0) return <span className="flag">{t("assets.state.ok")}</span>;
  const word = (key: "down" | "faulty"): string =>
    a.quantity > 1 ? t(`assets.count.${key}`, { n: a[key] }) : t(`assets.state.${key}`);
  return (
    <span className="row-flags">
      {a.down > 0 && <span className="flag down">{word("down")}</span>}
      {a.faulty > 0 && <span className="flag">{word("faulty")}</span>}
    </span>
  );
}

/* ------------------------------------------------------------------ fiche */

function AssetPanel({
  code,
  version,
  manage,
  fields,
  names,
  onChange,
}: {
  code: string;
  version: number;
  manage: boolean;
  fields: FieldSpec[];
  names: ReadonlyMap<string, string>;
  onChange: () => Promise<void>;
}): ReactNode {
  const live = useLive(
    useCallback(() => (void version, api<AssetFile>(itemUrl(code))), [code, version]),
    30_000,
  );
  const [notice, setNotice] = useState("");
  const a = live.data;
  if (!a) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={5} />;
  const refresh = async (done = ""): Promise<void> => {
    setNotice(done);
    await Promise.all([live.reload(), onChange()]);
  };
  const facts: [string, ReactNode][] = [
    ["assets.category", t(`assets.category.${a.category}`)],
    [
      "assets.department",
      a.departmentCode === null
        ? t("assets.noDepartment")
        : (names.get(a.departmentCode) ?? a.departmentCode),
    ],
    ["assets.place", place(a)],
    ["assets.quantity", a.retired ? "" : a.quantity],
    ["assets.brand", a.brand],
    ["assets.serialNumber", a.serialNumber && <bdi dir="ltr">{a.serialNumber}</bdi>],
    ["assets.acquiredOn", a.acquiredOn && showDate(a.acquiredOn)],
    ["assets.note", a.note],
  ];
  // Un service fermé depuis n'est plus proposé : il reste pourtant celui du bien tant qu'on ne le change pas.
  const editable = fields.map((f) =>
    f.key === "departmentCode" && a.departmentCode && !f.options?.includes(a.departmentCode)
      ? { ...f, options: [...(f.options ?? []), a.departmentCode] }
      : f,
  );
  const openFaults = a.faults.filter((f) => f.status !== "closed");
  const past = a.faults.filter((f) => f.status === "closed");
  return (
    <div className="stack" data-asset-file={a.code}>
      <ErrorBox error={live.error} />
      <Notice>{notice}</Notice>
      <div className="card">
        <h2>
          {a.label} <span className="code">{a.code}</span> <State a={a} />
        </h2>
        <dl className="asset-facts">
          {facts
            .filter(([, value]) => value)
            .map(([key, value]) => (
              <div key={key}>
                <dt>{t(key)}</dt>
                <dd>{value}</dd>
              </div>
            ))}
        </dl>
      </div>
      <div className="card">
        <h3>{t("assets.faults")}</h3>
        {openFaults.length === 0 && (
          <p className="muted">
            {t(past.length === 0 ? "assets.faults.noneEver" : "assets.faults.none")}
          </p>
        )}
        {openFaults.map((f) => (
          <FaultCard key={f.id} f={f} manage={manage} onChange={refresh} />
        ))}
        {past.length > 0 && (
          <details className="setting">
            <summary>{t("assets.faults.closed")}</summary>
            {past.map((f) => (
              <FaultCard key={f.id} f={f} manage={false} onChange={refresh} />
            ))}
          </details>
        )}
      </div>
      {!a.retired && (
        <div className="card" data-report-fault>
          <h3>{t("assets.report")}</h3>
          <RecordForm
            draftKey={`assetFault:${a.code}`}
            fields={[
              {
                key: "description",
                label: "assets.fault.description",
                type: "text",
                required: true,
              },
              {
                key: "blocking",
                label: "assets.fault.blocking",
                type: "choice",
                options: ["true", "false"],
                optionPrefix: "assets.fault.blocking.",
                required: true,
              },
              ...(a.quantity > 1
                ? [
                    {
                      key: "quantity",
                      label: "assets.fault.quantity",
                      type: "number" as const,
                      required: true,
                    },
                  ]
                : []),
            ]}
            initial={() => (a.quantity > 1 ? { quantity: "1" } : {})}
            submit={t("assets.report.go")}
            onSubmit={async (v) => {
              const made = await api<{ number: string }>(`${itemUrl(a.code)}/faults`, {
                method: "POST",
                body: { ...v, blocking: v.blocking === "true" },
              });
              await refresh();
              return t("assets.report.done", { number: made.number });
            }}
          />
        </div>
      )}
      {manage && !a.retired && (
        <div className="card">
          <details className="setting" data-edit-asset>
            <summary>{t("assets.edit")}</summary>
            <RecordForm
              draftKey={`asset:${a.code}`}
              fields={editable}
              initial={() =>
                inputs(editable, {
                  ...a,
                  floor: a.floor === null ? null : String(a.floor),
                } as unknown as Values)
              }
              submit={t("common.save")}
              onSubmit={async (v) => {
                await api(itemUrl(a.code), { method: "PUT", body: body(v) });
                await refresh();
                return t("cat.saved");
              }}
            />
          </details>
          <details className="setting" data-remove-asset>
            <summary>{t("assets.remove")}</summary>
            <p className="muted">{t("assets.remove.help")}</p>
            <RecordForm
              draftKey={`assetRemoval:${a.code}`}
              fields={[
                { key: "quantity", label: "assets.quantity", type: "number", required: true },
                { key: "reason", label: "assets.remove.reason", type: "line", required: true },
              ]}
              initial={() => ({ quantity: a.quantity === 1 ? "1" : "" })}
              submit={t("assets.remove")}
              onSubmit={async (v) => {
                const sure = await confirmAction(
                  t("assets.remove.confirm", { label: a.label, n: String(v.quantity) }),
                  t("assets.remove"),
                );
                if (!sure) return null;
                await api(`${itemUrl(a.code)}/remove`, { method: "POST", body: v });
                await refresh();
                return t("assets.remove.done");
              }}
            />
          </details>
        </div>
      )}
      {a.removals.length > 0 && (
        <div className="card">
          <h3>{t("assets.removals")}</h3>
          <ul>
            {a.removals.map((r) => (
              <li key={r.removedAt}>
                {t("assets.removal", {
                  n: r.quantity,
                  who: r.removedByName ?? "—",
                  when: showTime(r.removedAt),
                  reason: r.reason,
                })}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ pannes */

function FaultCard({
  f,
  manage,
  onChange,
  where,
  onOpen,
}: {
  f: Fault;
  manage: boolean;
  /** Après une écriture : la fiche peut changer de place, donc c'est la liste qui annonce la réussite. */
  onChange: (done: string) => Promise<void>;
  /** Dans la liste générale : quel bien, et où. */
  where?: string;
  onOpen?: () => void;
}): ReactNode {
  const [error, setError] = useState<unknown>(null);
  const start = async (): Promise<void> => {
    setError(null);
    try {
      await api(`/api/assets/faults/${f.id}/start`, { method: "POST" });
      await onChange(t("assets.fault.startDone", { number: f.number }));
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="fault" data-fault={f.number} data-status={f.status}>
      <div className="fault-head">
        {onOpen && (
          <button className="ghost" onClick={onOpen} data-open-asset={f.assetCode}>
            {f.label}
          </button>
        )}
        <span className="code">{f.number}</span>
        <span className={f.blocking && f.status !== "closed" ? "flag down" : "flag"}>
          {t(f.blocking ? "assets.state.down" : "assets.state.faulty")}
          {f.quantity > 1 && <bdi dir="ltr">{` × ${f.quantity}`}</bdi>}
        </span>
        <span className="flag">
          {f.status === "closed" && f.outcome
            ? t(`assets.outcome.${f.outcome}`)
            : t(`assets.fault.${f.status}`)}
        </span>
      </div>
      {where && <p className="muted">{where}</p>}
      <p>{f.description}</p>
      <p className="muted">
        {t("assets.fault.by", { who: f.reportedByName ?? "—", when: showTime(f.reportedAt) })}
      </p>
      {f.startedAt && (
        <p className="muted">
          {t("assets.fault.started", { who: f.startedByName ?? "—", when: showTime(f.startedAt) })}
        </p>
      )}
      {f.closedAt && (
        <p className="muted">
          {t("assets.fault.ended", {
            who: f.closedByName ?? "—",
            when: showTime(f.closedAt),
            note: f.closingNote ?? "",
          })}
        </p>
      )}
      <ErrorBox error={error} />
      {manage && f.status === "open" && (
        <div className="actions">
          <Btn onClick={() => void start()} data-start-fault>
            {t("assets.fault.start")}
          </Btn>
        </div>
      )}
      {manage && f.status !== "closed" && (
        <details className="setting" data-close-fault>
          <summary>{t("assets.fault.close")}</summary>
          <RecordForm
            draftKey={`faultClose:${f.id}`}
            fields={[
              {
                key: "outcome",
                label: "assets.outcome",
                type: "choice",
                options: OUTCOMES,
                optionPrefix: "assets.outcome.",
                required: true,
              },
              { key: "note", label: "assets.closingNote", type: "line", required: true },
            ]}
            initial={() => ({})}
            submit={t("assets.fault.close")}
            onSubmit={async (v) => {
              if (
                v.outcome === "scrapped" &&
                !(await confirmAction(
                  t("assets.scrap.confirm", { label: f.label, n: f.quantity }),
                  t("assets.outcome.scrapped"),
                ))
              )
                return null;
              await api(`/api/assets/faults/${f.id}/close`, { method: "POST", body: v });
              const done = t("assets.fault.closeDone", { number: f.number });
              await onChange(done);
              return done;
            }}
          />
        </details>
      )}
    </div>
  );
}

function Faults({
  version,
  manage,
  names,
  onOpen,
  onChange,
}: {
  version: number;
  manage: boolean;
  names: ReadonlyMap<string, string>;
  onOpen: (code: string) => void;
  onChange: () => Promise<void>;
}): ReactNode {
  const live = useLive(
    useCallback(async () => {
      void version;
      const [open, closed] = await Promise.all([
        api<{ faults: Fault[] }>("/api/assets/faults"),
        api<{ faults: Fault[] }>("/api/assets/faults?closed=true"),
      ]);
      return { open: open.faults, closed: closed.faults };
    }, [version]),
    30_000,
  );
  const [notice, setNotice] = useState("");
  if (!live.data) return live.error ? <ErrorBox error={live.error} /> : <Skeleton rows={5} />;
  const card = (f: Fault): ReactNode => (
    <FaultCard
      key={f.id}
      f={f}
      manage={manage}
      where={[
        f.departmentCode === null
          ? t("assets.noDepartment")
          : (names.get(f.departmentCode) ?? f.departmentCode),
        place(f),
      ]
        .filter(Boolean)
        .join(" · ")}
      onOpen={() => onOpen(f.assetCode)}
      onChange={async (done) => {
        setNotice(done);
        await Promise.all([live.reload(), onChange()]);
      }}
    />
  );
  return (
    <div className="stack" data-faults>
      <ErrorBox error={live.error} />
      <Notice>{notice}</Notice>
      <div className="card">
        <h2 className="visually-hidden">{t("assets.faults")}</h2>
        {live.data.open.length === 0 ? <Empty>{t("assets.faults.none")}</Empty> : null}
        {live.data.open.map(card)}
      </div>
      <details className="card setting" data-closed-faults>
        <summary>{t("assets.faults.closed")}</summary>
        {live.data.closed.length === 0 ? (
          <p className="muted">{t("assets.faults.closedNone")}</p>
        ) : (
          live.data.closed.map(card)
        )}
      </details>
    </div>
  );
}

/* ------------------------------------------------------------------ import */

interface Report {
  total: number;
  imported: number;
  rejected: { line: number; code: string; errors: string[] }[];
}

/** Premier inventaire : les lignes justes entrent, les autres sont montrées avec leur raison. */
function Import({ onDone }: { onDone: () => Promise<void> }): ReactNode {
  const [csv, setCsv] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [report, setReport] = useState<Report | null>(null);
  const run = async (): Promise<void> => {
    setError(null);
    setReport(null);
    try {
      const r = await api<Report>("/api/assets/import", { method: "POST", csv });
      setReport(r);
      if (r.rejected.length === 0) setCsv("");
      await onDone();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="card form" data-import-assets>
      <h2>{t("assets.import")}</h2>
      <label>
        {t("assets.import.hint", { header: HEADER })}
        <textarea rows={8} dir="ltr" value={csv} onChange={(e) => setCsv(e.target.value)} />
      </label>
      <ErrorBox error={error} />
      {report && (
        <Callout tone={report.rejected.length > 0 ? "warn" : "info"}>
          <strong>{t("assets.import.done", { n: report.imported, total: report.total })}</strong>
          {report.rejected.length > 0 && (
            <ul>
              {report.rejected.map((r) => (
                <li key={r.line}>
                  {t("assets.import.rejected", {
                    line: r.line,
                    code: r.code,
                    errors: r.errors.join(" ; "),
                  })}
                </li>
              ))}
            </ul>
          )}
        </Callout>
      )}
      <Btn className="primary" why={!csv.trim() ? t("why.csv") : null} onClick={() => void run()}>
        {t("assets.import.go")}
      </Btn>
    </div>
  );
}
