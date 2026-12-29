import { useCallback, useState, type ReactNode } from "react";
import { api, can, type Me } from "../api.ts";
import {
  CarerSelect,
  DayPicker,
  localDay,
  localStamp,
  localTime,
  periodBody,
  PeriodFields,
  printHtml,
  showDay,
  today,
  useCarers,
  useRun,
  validPeriod,
  WithReason,
  type Period,
} from "../inpatient.tsx";
import { label, t } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import {
  Capped,
  Allergies,
  Btn,
  Callout,
  confirmAction,
  Empty,
  ErrorBox,
  Notice,
  PageHead,
  PatientBand,
  Skeleton,
  Split,
  Tabs,
  useDraft,
  useLive,
  Deceased,
} from "../ui.tsx";
import { ItemPicker, type Item } from "./StockParts.tsx";

const TEAM_ROLES = [
  "surgeon",
  "anaesthetist",
  "assistant",
  "scrub_nurse",
  "circulating_nurse",
] as const;
type TeamRole = (typeof TEAM_ROLES)[number];
const CATEGORIES: Record<TeamRole, readonly string[]> = {
  surgeon: ["physician"],
  anaesthetist: ["physician", "nurse"],
  assistant: ["physician", "nurse", "midwife", "care_assistant"],
  scrub_nurse: ["nurse", "midwife"],
  circulating_nurse: ["nurse", "midwife", "care_assistant"],
};

export interface Operation {
  id: string;
  number: string;
  emergency: boolean;
  roomCode: string | null;
  startsAt: string | null;
  endsAt: string | null;
  status: "to_schedule" | "scheduled" | "in_progress" | "done" | "cancelled";
  cancelReason: string | null;
  patient: { name: string; identifier: string; deceasedAt?: string | null } | null;
  acts: { code: string; labelFr: string; labelAr: string; quantity: number }[];
  team: { userId: string; name: string; role: TeamRole; conflict: string | null }[];
}
interface Tray {
  code: string;
  labelFr: string;
  labelAr: string;
  status: string;
  sterileUntil: string | null;
  cycleNumber: string | null;
  expired: boolean;
}
interface Detail extends Operation {
  overrideReason: string | null;
  noTrayReason: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  allergies: { label: string }[];
  trays: Tray[];
  checklist: {
    phase: "sign_in" | "time_out" | "sign_out";
    items: { code: string; labelFr: string; labelAr: string }[];
    validated: boolean;
    completedBy: string | null;
    completedAt: string | null;
  }[];
  materials: {
    id: string;
    label: string;
    itemCode: string;
    quantity: number;
    usage: "anaesthesia" | "surgery";
    depot: string;
    missing: number;
    addedBy: string | null;
    voidedAt: string | null;
    voidReason: string | null;
  }[];
  reports: { kind: ReportKind; text: string; signedBy: string | null; signedAt: string }[];
}
const PARTS = ["team", "checks", "materials", "reports"] as const;
type Part = (typeof PARTS)[number];
type ReportKind = "surgery" | "anaesthesia";
type Run = ReturnType<typeof useRun>["run"];

export const operationTitle = (o: Pick<Operation, "acts">): string =>
  o.acts.map((a) => label(a.labelFr, a.labelAr)).join(", ");
const sterile = (x: Tray): boolean => x.status === "sterile" && !x.expired;

/** Bloc opératoire : programme du jour, équipe libre, contrôles, matériel déduit du stock, comptes rendus. */
export function Theatre({ me }: { me: Me }): ReactNode {
  const [date, setDate] = useState(today());
  const [picked, setPicked] = useState<string | null>(null);
  const live = useLive(
    useCallback(
      async () =>
        (await api<{ operations: Operation[] }>(`/api/theatre/operations?date=${date}`)).operations,
      [date],
    ),
    8000,
  );
  const group = (title: string, list: Operation[]): ReactNode =>
    list.length > 0 && (
      <>
        <h2>
          {title} <span className="badge">{list.length}</span>
        </h2>
        <ul className="list">
          {list.map((o) => (
            <li key={o.id}>
              <button
                className={picked === o.id ? "row active" : "row"}
                data-operation={o.status}
                onClick={() => setPicked(o.id)}
              >
                <span className="row-top">
                  <strong>{o.patient?.name}</strong>
                  <Deceased at={o.patient?.deceasedAt} />
                  <span className="code">{o.number}</span>
                </span>
                <span>{operationTitle(o)}</span>
                <span className="row-flags">
                  {o.emergency && <span className="flag critical">{t("theatre.emergency")}</span>}
                  <span className={o.status === "in_progress" ? "badge go" : "badge"}>
                    {t(`theatre.status.${o.status}`)}
                  </span>
                  {o.startsAt && o.endsAt && (
                    <span className="muted">
                      {o.roomCode} · {localTime(o.startsAt)}–{localTime(o.endsAt)}
                    </span>
                  )}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </>
    );
  const list = live.data ?? [];
  return (
    <section>
      <PageHead title={t("theatre.title")} sub={t("theatre.intro")} />
      <Split
        picked={picked}
        list={
          <>
            <DayPicker date={date} onChange={setDate} />
            <ErrorBox error={live.error} />
            <Capped list="operations" count={live.data?.length} />
            {!live.data && !live.error && <Skeleton />}
            {live.data?.length === 0 && <Empty icon="theatre">{t("theatre.empty")}</Empty>}
            {group(
              t("theatre.group.running"),
              list.filter((o) => o.status === "in_progress"),
            )}
            {group(
              t("theatre.group.waiting"),
              list.filter((o) => o.status === "to_schedule"),
            )}
            {group(
              t("theatre.group.day"),
              list.filter((o) => o.status !== "in_progress" && o.status !== "to_schedule"),
            )}
          </>
        }
      >
        {picked ? (
          <OperationPanel key={picked} id={picked} me={me} onChanged={live.reload} />
        ) : (
          <Empty icon="theatre" big>
            {t("theatre.pick")}
          </Empty>
        )}
      </Split>
    </section>
  );
}

function OperationPanel({
  id,
  me,
  onChanged,
}: {
  id: string;
  me: Me;
  onChanged: () => Promise<void>;
}): ReactNode {
  const live = useLive(
    useCallback(() => api<Detail>(`/api/theatre/operations/${id}`), [id]),
    10_000,
  );
  const [editing, setEditing] = useState(false);
  /** Partie choisie ; sans choix, celle qui sert à cette étape de l'opération. */
  const [chosen, setChosen] = useState<Part | null>(null);
  const { error, notice, run } = useRun(async () => {
    await live.reload();
    await onChanged();
  });
  const o = live.data;
  if (!o) return live.error ? <ErrorBox error={live.error} /> : <Skeleton />;
  const post = (action: string, body: unknown): Promise<unknown> =>
    api(`/api/theatre/operations/${id}/${action}`, { method: "POST", body });
  const manage = can("theatre:manage");
  const step = (phase: string) => o.checklist.find((c) => c.phase === phase);
  const ready = Boolean(step("sign_in")?.completedAt && step("time_out")?.completedAt);
  const badTrays = o.trays.filter((x) => !sterile(x));
  const planned = o.status !== "to_schedule" && !editing;
  const parts = PARTS.filter(
    (p) =>
      p === "team" || (o.status !== "cancelled" && (p !== "reports" || o.status !== "scheduled")),
  );
  const part =
    chosen && parts.includes(chosen)
      ? chosen
      : o.status === "in_progress"
        ? "materials"
        : o.status === "done"
          ? "reports"
          : "team";
  return (
    <div className="form" data-operation-panel={o.status}>
      <PatientBand
        name={o.patient?.name}
        id={o.patient?.identifier}
        deceasedAt={o.patient?.deceasedAt}
        meta={[
          o.number,
          o.roomCode,
          o.startsAt && o.endsAt ? `${localStamp(o.startsAt)}–${localTime(o.endsAt)}` : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      >
        <span className="badge go">{t(`theatre.status.${o.status}`)}</span>
        <Allergies list={o.allergies} />
      </PatientBand>
      <h2>{operationTitle(o)}</h2>
      {o.emergency && <Callout tone="warn">{t("theatre.emergencyHint")}</Callout>}
      {o.overrideReason && (
        <p className="warn">{t("theatre.overridden", { reason: o.overrideReason })}</p>
      )}
      {o.cancelReason && <p className="muted">{o.cancelReason}</p>}
      <ErrorBox error={error ?? live.error} />
      <Notice>{notice}</Notice>

      {(o.status === "to_schedule" || editing) && manage && (
        <Schedule
          op={o}
          onSubmit={(body) =>
            run(async () => {
              await post("schedule", body);
              setEditing(false);
              return t("theatre.scheduled");
            })
          }
          onCancel={editing ? () => setEditing(false) : null}
        />
      )}

      {planned && parts.length > 1 && (
        <Tabs
          all
          name={t("theatre.parts")}
          tabs={parts}
          current={part}
          onPick={setChosen}
          label={(x) => t(`theatre.part.${x}`)}
        />
      )}

      {planned && (
        <Panel shown={part === "team"}>
          <h3>{t("theatre.team")}</h3>
          <ul className="plain" data-team>
            {o.team.map((m) => (
              <li key={m.userId} className="item">
                <span className="grow">
                  {m.name} <span className="muted">· {t(`theatre.role.${m.role}`)}</span>
                </span>
                {m.conflict && <span className="flag critical">{m.conflict}</span>}
              </li>
            ))}
          </ul>
          <h3>{t("theatre.trays")}</h3>
          {o.trays.length === 0 && <p className="muted">{o.noTrayReason ?? t("theatre.noTray")}</p>}
          <ul className="plain" data-trays>
            {o.trays.map((x) => (
              <li key={x.code} className="item">
                <span className="grow">
                  <span className="code">{x.code}</span> {label(x.labelFr, x.labelAr)}
                </span>
                {x.cycleNumber && <span className="muted code">{x.cycleNumber}</span>}
                <span
                  className={
                    o.status !== "scheduled" ? "badge" : sterile(x) ? "flag ok" : "flag critical"
                  }
                >
                  {x.expired ? t("steri.expired") : t(`steri.status.${x.status}`)}
                </span>
              </li>
            ))}
          </ul>
          {o.status === "scheduled" && manage && (
            <div className="actions">
              <button data-reschedule onClick={() => setEditing(true)}>
                {t("theatre.edit")}
              </button>
              <WithReason
                danger
                action={t("theatre.postpone")}
                onConfirm={(reason) =>
                  run(async () => {
                    await post("postpone", { reason });
                    return t("theatre.postponed");
                  })
                }
              />
            </div>
          )}
        </Panel>
      )}

      {planned && o.status !== "cancelled" && (
        <Panel shown={part === "checks"}>
          <h3>{t("theatre.checklist")}</h3>
          {o.checklist.some((c) => !c.validated) && (
            <Callout tone="warn">{t("theatre.toValidate")}</Callout>
          )}
          {o.checklist.map((c) => (
            <Checklist
              key={c.phase}
              step={c}
              open={manage && o.status === (c.phase === "sign_out" ? "in_progress" : "scheduled")}
              onSign={(codes) =>
                run(async () => {
                  await post("checklist", { phase: c.phase, codes });
                  return t("theatre.signed");
                })
              }
            />
          ))}
          {o.status === "scheduled" && manage && (
            <div className="actions">
              <Btn
                className="primary"
                data-start
                why={
                  badTrays.length > 0
                    ? t("theatre.why.trays", { list: badTrays.map((x) => x.code).join(", ") })
                    : o.trays.length === 0 && !o.noTrayReason
                      ? t("theatre.why.noTray")
                      : !ready
                        ? t("theatre.why.checklist")
                        : null
                }
                onClick={() =>
                  void run(async () => {
                    if (!(await confirmAction(t("theatre.confirmStart"), t("theatre.start"))))
                      return undefined;
                    await post("start", {});
                    return t("theatre.started");
                  })
                }
              >
                {t("theatre.start")}
              </Btn>
              {o.emergency && !ready && badTrays.length === 0 && can("order:emergency") && (
                <WithReason
                  danger
                  action={t("theatre.startEmergency")}
                  label={t("theatre.overrideWhy")}
                  onConfirm={(overrideReason) =>
                    run(async () => {
                      await post("start", { overrideReason });
                      return t("theatre.started");
                    })
                  }
                />
              )}
            </div>
          )}
          {o.status === "in_progress" && manage && (
            <Finish
              signed={Boolean(step("sign_out")?.completedAt)}
              onFinish={() =>
                run(async () => {
                  await post("finish", { materialsConfirmed: true });
                  setChosen("reports");
                  return t("theatre.finished");
                })
              }
            />
          )}
        </Panel>
      )}

      {planned && o.status !== "cancelled" && (
        <Panel shown={part === "materials"}>
          <Materials op={o} run={run} editable={manage} />
        </Panel>
      )}

      {(o.status === "in_progress" || o.status === "done") && (
        <Panel shown={part === "reports"}>
          <h3>{t("theatre.reports")}</h3>
          {(["surgery", "anaesthesia"] as const).map((kind) => (
            <Report
              key={kind}
              op={o}
              kind={kind}
              mine={o.team.some(
                (m) =>
                  m.userId === me.id &&
                  m.role === (kind === "surgery" ? "surgeon" : "anaesthetist"),
              )}
              run={run}
            />
          ))}
        </Panel>
      )}
    </div>
  );
}

/** Partie de l'opération. Cachée, elle reste montée : les cases cochées et la saisie en cours ne se perdent pas. */
function Panel({ shown, children }: { shown: boolean; children: ReactNode }): ReactNode {
  return (
    <div hidden={!shown}>
      <div className="stack">{children}</div>
    </div>
  );
}

interface ScheduleBody {
  roomCode: string;
  startsAt: string;
  endsAt: string;
  team: { userId: string; role: TeamRole }[];
  trays: string[];
  noTrayReason?: string;
  overrideReason?: string;
}

function Schedule({
  op,
  onSubmit,
  onCancel,
}: {
  op: Detail;
  onSubmit: (body: ScheduleBody) => Promise<boolean>;
  onCancel: (() => void) | null;
}): ReactNode {
  const settings = useLive(
    useCallback(async () => {
      const [rooms, trays] = await Promise.all([
        api<{ rooms: { code: string; labelFr: string; labelAr: string; active: boolean }[] }>(
          "/api/theatre/rooms",
        ),
        api<{ trays: Tray[] }>("/api/sterilization/trays"),
      ]);
      return {
        rooms: rooms.rooms.filter((r) => r.active),
        trays: trays.trays.filter((x) => x.status !== "retired"),
      };
    }, []),
  );
  const [room, setRoom] = useState(op.roomCode ?? "");
  const [period, setPeriod] = useState<Period>({
    date: op.startsAt ? localDay(op.startsAt) : today(),
    from: op.startsAt ? localTime(op.startsAt) : "",
    to: op.endsAt ? localTime(op.endsAt) : "",
  });
  const [team, setTeam] = useState<Partial<Record<TeamRole, string>>>(() =>
    Object.fromEntries(op.team.map((m) => [m.role, m.userId])),
  );
  const [trays, setTrays] = useState<string[]>(op.trays.map((x) => x.code));
  const [without, setWithout] = useState(op.noTrayReason !== null);
  const [noTray, setNoTray] = useState(op.noTrayReason ?? "");
  const [override, setOverride] = useState(op.overrideReason ?? "");
  const { carers, error } = useCarers("operation", "BLOC", period, op.id);
  const mayOverride = op.emergency && can("order:emergency");
  const chosen = TEAM_ROLES.flatMap((role) => {
    const userId = team[role];
    return userId ? [{ userId, role }] : [];
  });
  const busy = chosen.filter((m) => carers.find((c) => c.userId === m.userId)?.busy);
  const pickedTrays = (settings.data?.trays ?? []).filter((x) => trays.includes(x.code));
  const notReady = pickedTrays.filter((x) => !sterile(x));
  const tooLate = pickedTrays.filter(
    (x) => sterile(x) && x.sterileUntil !== null && x.sterileUntil < period.date,
  );
  const twice = new Set(chosen.map((m) => m.userId)).size !== chosen.length;
  const why = !room
    ? t("theatre.why.room")
    : !validPeriod(period)
      ? t("plan.why.period")
      : !team.surgeon
        ? t("theatre.why.surgeon")
        : twice
          ? t("theatre.why.twice")
          : busy.length > 0 && (!mayOverride || override.trim().length < 10)
            ? mayOverride
              ? t("theatre.why.override")
              : t("plan.why.person")
            : trays.length === 0 && (!without || noTray.trim().length < 3)
              ? t("theatre.why.noTray")
              : null;
  return (
    <div className="block form" data-schedule>
      <h3>{t("theatre.schedule")}</h3>
      <label>
        {t("theatre.room")}
        <select value={room} onChange={(e) => setRoom(e.target.value)}>
          <option value="">{t("plan.choose")}</option>
          {settings.data?.rooms.map((r) => (
            <option key={r.code} value={r.code}>
              {label(r.labelFr, r.labelAr)}
            </option>
          ))}
        </select>
      </label>
      <PeriodFields value={period} onChange={setPeriod} />
      <p className="muted">{t("plan.rule")}</p>
      <div className="care-grid">
        {TEAM_ROLES.map((role) => (
          <CarerSelect
            key={role}
            label={t(`theatre.role.${role}`)}
            carers={carers}
            categories={CATEGORIES[role]}
            value={team[role] ?? ""}
            onChange={(userId) => setTeam({ ...team, [role]: userId })}
            allowBusy={mayOverride}
          />
        ))}
      </div>
      {mayOverride && busy.length > 0 && (
        <label>
          {t("theatre.overrideWhy")}
          <input value={override} onChange={(e) => setOverride(e.target.value)} />
        </label>
      )}
      <fieldset className="order-group">
        <legend>{t("theatre.trays")}</legend>
        {settings.data?.trays.length === 0 && <p className="muted">{t("theatre.noTrays")}</p>}
        <ul className="checks two">
          {settings.data?.trays.map((x) => (
            <li key={x.code}>
              <label>
                <input
                  type="checkbox"
                  checked={trays.includes(x.code)}
                  onChange={(e) => {
                    setWithout(false);
                    setTrays(
                      e.target.checked ? [...trays, x.code] : trays.filter((c) => c !== x.code),
                    );
                  }}
                />
                <span className="grow">
                  {x.code} · {label(x.labelFr, x.labelAr)}
                </span>
                <span className={sterile(x) ? "flag ok" : "badge"}>
                  {x.expired ? t("steri.expired") : t(`steri.status.${x.status}`)}
                </span>
              </label>
            </li>
          ))}
        </ul>
        {notReady.length > 0 && (
          <p className="warn" role="status" data-tray-warning>
            {t("theatre.trayNotSterile", { list: notReady.map((x) => x.code).join(", ") })}
          </p>
        )}
        {tooLate.map((x) => (
          <p key={x.code} className="warn" role="status" data-tray-warning>
            {t("theatre.trayExpires", { code: x.code, date: showDay(x.sterileUntil ?? "") })}
          </p>
        ))}
        <label className="checks">
          <input
            type="checkbox"
            checked={without}
            data-without-tray
            onChange={(e) => {
              setWithout(e.target.checked);
              if (e.target.checked) setTrays([]);
            }}
          />
          {t("theatre.withoutTray")}
        </label>
      </fieldset>
      {without && (
        <label>
          {t("theatre.noTrayWhy")}
          <input value={noTray} data-no-tray onChange={(e) => setNoTray(e.target.value)} />
        </label>
      )}
      <ErrorBox error={error ?? settings.error} />
      <div className="actions">
        <Btn
          className="primary"
          why={why}
          data-save-schedule
          onClick={() =>
            void onSubmit({
              roomCode: room,
              ...periodBody(period),
              team: chosen,
              trays,
              ...(trays.length === 0 ? { noTrayReason: noTray.trim() } : {}),
              ...(mayOverride && busy.length > 0 ? { overrideReason: override.trim() } : {}),
            })
          }
        >
          {t("theatre.scheduleSave")}
        </Btn>
        {onCancel && (
          <button className="ghost" onClick={onCancel}>
            {t("common.cancel")}
          </button>
        )}
      </div>
    </div>
  );
}

function Checklist({
  step,
  open,
  onSign,
}: {
  step: Detail["checklist"][number];
  open: boolean;
  onSign: (codes: string[]) => Promise<boolean>;
}): ReactNode {
  const [checked, setChecked] = useState<string[]>([]);
  const left = step.items.filter((i) => !checked.includes(i.code)).length;
  return (
    <fieldset className="order-group" data-checklist={step.phase}>
      <legend>{t(`theatre.phase.${step.phase}`)}</legend>
      <ul className="checks">
        {step.items.map((i) => (
          <li key={i.code}>
            <label>
              <input
                type="checkbox"
                disabled={!open || step.completedAt !== null}
                checked={step.completedAt !== null || checked.includes(i.code)}
                onChange={(e) =>
                  setChecked(
                    e.target.checked ? [...checked, i.code] : checked.filter((c) => c !== i.code),
                  )
                }
              />
              <span className="grow">{label(i.labelFr, i.labelAr)}</span>
            </label>
          </li>
        ))}
      </ul>
      {step.completedAt ? (
        <p className="muted">
          {t("theatre.signedBy", {
            name: step.completedBy ?? "",
            at: localStamp(step.completedAt),
          })}
        </p>
      ) : (
        open && (
          <Btn
            why={left > 0 ? t("theatre.why.items", { n: left }) : null}
            onClick={() => void onSign(checked)}
          >
            {t("theatre.sign")}
          </Btn>
        )
      )}
    </fieldset>
  );
}

/** Médicaments et matériel : chaque ligne ajoutée sort du stock tout de suite. */
function Materials({ op, run, editable }: { op: Detail; run: Run; editable: boolean }): ReactNode {
  const [item, setItem] = useState<Item | null>(null);
  const [quantity, setQuantity] = useState("1");
  const [usage, setUsage] = useState<"anaesthesia" | "surgery">("surgery");
  const open = editable && (op.status === "scheduled" || op.status === "in_progress");
  const n = Number(quantity);
  const url = `/api/theatre/operations/${op.id}/materials`;
  return (
    <div className="stack" data-materials>
      <h3>{t("theatre.materials")}</h3>
      <p className="muted">{t("theatre.materialsHint")}</p>
      <ul className="plain">
        {op.materials.map((m) => (
          <li key={m.id} className="item" data-material={m.voidedAt ? "voided" : "used"}>
            <span className={m.voidedAt ? "grow struck" : "grow"}>
              <strong>{m.label}</strong> × {m.quantity}
              <br />
              <span className="muted">
                {t(`theatre.usage.${m.usage}`)} · {m.depot} · {m.addedBy}
                {m.voidReason ? ` · ${m.voidReason}` : ""}
              </span>
            </span>
            {m.missing > 0 && !m.voidedAt && (
              <span className="flag critical">{t("stay.dose.missing", { n: m.missing })}</span>
            )}
            {!m.voidedAt && open && (
              <WithReason
                danger
                action={t("theatre.void")}
                onConfirm={(reason) =>
                  run(async () => {
                    await api(`${url}/${m.id}/void`, { method: "POST", body: { reason } });
                    return t("theatre.voided");
                  })
                }
              />
            )}
          </li>
        ))}
      </ul>
      {open && (
        <div className="block form">
          {item ? (
            <p className="item" data-picked-item={item.code}>
              <strong className="grow">{label(item.labelFr, item.labelAr)}</strong>
              <button className="ghost" onClick={() => setItem(null)}>
                {t("common.remove")}
              </button>
            </p>
          ) : (
            <ItemPicker onPick={setItem} />
          )}
          <div className="care-grid">
            <label>
              {t("stock.quantity")}
              <input
                inputMode="numeric"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
              />
            </label>
            <label>
              {t("theatre.usage")}
              <select
                value={usage}
                onChange={(e) => setUsage(e.target.value as "anaesthesia" | "surgery")}
              >
                <option value="surgery">{t("theatre.usage.surgery")}</option>
                <option value="anaesthesia">{t("theatre.usage.anaesthesia")}</option>
              </select>
            </label>
          </div>
          <Btn
            data-add-material
            why={
              !item ? t("theatre.why.item") : !Number.isInteger(n) || n < 1 ? t("why.number") : null
            }
            onClick={() =>
              void run(async () => {
                const m = await api<{ missing: number }>(url, {
                  method: "POST",
                  body: { itemCode: item?.code, quantity: n, usage },
                });
                setItem(null);
                setQuantity("1");
                return m.missing > 0
                  ? t("stay.dose.missing", { n: m.missing })
                  : t("theatre.materialAdded");
              })
            }
          >
            {t("theatre.addMaterial")}
          </Btn>
        </div>
      )}
    </div>
  );
}

function Finish({
  signed,
  onFinish,
}: {
  signed: boolean;
  onFinish: () => Promise<boolean>;
}): ReactNode {
  const [reviewed, setReviewed] = useState(false);
  return (
    <div className="block form">
      <label className="checks">
        <input
          type="checkbox"
          checked={reviewed}
          data-reviewed
          onChange={(e) => setReviewed(e.target.checked)}
        />
        {t("theatre.reviewed")}
      </label>
      <Btn
        className="primary"
        data-finish
        why={!signed ? t("theatre.why.signOut") : !reviewed ? t("theatre.why.reviewed") : null}
        onClick={() => void onFinish()}
      >
        {t("theatre.finish")}
      </Btn>
    </div>
  );
}

function Report({
  op,
  kind,
  mine,
  run,
}: {
  op: Detail;
  kind: ReportKind;
  mine: boolean;
  run: Run;
}): ReactNode {
  const [text, setText] = useDraft<string>(`operation:${op.id}:${kind}`);
  const done = op.reports.find((r) => r.kind === kind);
  const url = `/api/theatre/operations/${op.id}/reports`;
  return (
    <div className="block" data-report={kind}>
      <h4>{t(`theatre.report.${kind}`)}</h4>
      {done ? (
        <>
          <p dir="auto" className="prose">
            {done.text}
          </p>
          <div className="actions">
            <span className="muted grow">
              {t("theatre.signedBy", { name: done.signedBy ?? "", at: localStamp(done.signedAt) })}
            </span>
            <button onClick={() => void run(() => printHtml(`${url}/${kind}/print`))}>
              <Icon name="print" size={18} />
              {t("stay.print")}
            </button>
          </div>
        </>
      ) : mine ? (
        <div className="form">
          <textarea
            rows={5}
            aria-label={t(`theatre.report.${kind}`)}
            value={text ?? ""}
            onChange={(e) => setText(e.target.value || null)}
          />
          <Btn
            className="primary"
            why={(text ?? "").trim().length < 10 ? t("why.text", { n: 10 }) : null}
            onClick={() =>
              void run(async () => {
                if (!(await confirmAction(t("theatre.confirmReport"), t("theatre.signReport"))))
                  return undefined;
                await api(url, { method: "POST", body: { kind, text: (text ?? "").trim() } });
                setText(null);
                return t("theatre.reportSigned");
              })
            }
          >
            {t("theatre.signReport")}
          </Btn>
        </div>
      ) : (
        <p className="muted">{t(`theatre.reportWaiting.${kind}`)}</p>
      )}
    </div>
  );
}
