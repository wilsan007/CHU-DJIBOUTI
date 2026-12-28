import { useCallback, useEffect, useState, type ReactNode } from "react";
import { DayName, DayPicker, hour } from "../agenda.tsx";
import { api, can, saveCsv } from "../api.ts";
import { todayLocal } from "../care.tsx";
import { t } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import {
  KINDS,
  SessionList,
  type Kind,
  type Session,
  type SessionFlags,
  type Station,
} from "../sessions.tsx";
import {
  Btn,
  Callout,
  Empty,
  ErrorBox,
  PageHead,
  Skeleton,
  Split,
  Tabs,
  useLiveFor,
} from "../ui.tsx";
import { SessionCard } from "./SessionCard.tsx";
import { Programmes } from "./SessionProgrammes.tsx";
import { Stations } from "./SessionStations.tsx";

/** P5-03 : dialyse et chimiothérapie. Le jour, poste par poste ; les programmes ; les postes ; le registre. */

type BoardSession = Session & SessionFlags;
interface Board {
  date: string;
  stations: Station[];
  sessions: BoardSession[];
}
const TABS = ["day", "programmes", "stations", "register"] as const;

export function Sessions(): ReactNode {
  const [tab, setTab] = useState<(typeof TABS)[number]>("day");
  const [date, setDate] = useState(todayLocal);
  const [picked, setPicked] = useState<string | null>(null);
  const [programme, setProgramme] = useState<string | null>(null);
  const live = useLiveFor(
    useCallback(() => api<Board>(`/api/sessions/board?date=${date}`), [date]),
    10_000,
  );
  const openSession = (id: string): void => {
    setPicked(id);
    setTab("day");
  };
  const openProgramme = (id: string | null): void => {
    setProgramme(id);
    setTab("programmes");
  };
  const board = live.data;
  return (
    <section>
      <PageHead title={t("nav.sessions")} sub={t("ses.sub")}>
        {can("session:prescribe") && (
          <button className="primary" onClick={() => openProgramme("new")} data-new-programme>
            <Icon name="plus" size={18} />
            {t("ses.programme.new")}
          </button>
        )}
      </PageHead>
      <Tabs
        name={t("nav.sessions")}
        tabs={TABS}
        current={tab}
        onPick={(x) => {
          setPicked(null);
          setProgramme(null);
          setTab(x);
        }}
        label={(x) => t(`ses.tab.${x}`)}
      />
      <div className="stack">
        <ErrorBox error={live.error} />
        {tab === "day" && (
          <>
            <DayPicker
              date={date}
              onChange={(d) => {
                setPicked(null);
                setDate(d);
              }}
            />
            <Day board={board} picked={picked} onPick={setPicked}>
              {picked ? (
                <SessionCard
                  key={picked}
                  id={picked}
                  stations={board?.stations ?? []}
                  onChanged={live.reload}
                  onProgramme={openProgramme}
                />
              ) : (
                <Empty icon="sessions" big>
                  {t("ses.pick")}
                </Empty>
              )}
            </Day>
          </>
        )}
        {tab === "programmes" && (
          <Programmes
            stations={board?.stations ?? []}
            picked={programme}
            onPick={setProgramme}
            onSession={openSession}
            onChanged={live.reload}
          />
        )}
        {tab === "stations" && (
          <Stations stations={board?.stations ?? null} onChanged={live.reload} />
        )}
        {tab === "register" && <Register stations={board?.stations ?? []} />}
      </div>
    </section>
  );
}

function Day({
  board,
  picked,
  onPick,
  children,
}: {
  board: Board | null;
  picked: string | null;
  onPick: (id: string) => void;
  children: ReactNode;
}): ReactNode {
  const [kind, setKind] = useState<Kind | "all">("all");
  const sessions = (board?.sessions ?? []).filter((s) => kind === "all" || s.kind === kind);
  const stations = (board?.stations ?? []).filter(
    (s) => s.status !== "retired" && (kind === "all" || s.kind === kind),
  );
  const late = sessions.filter((s) => s.late);
  const today = sessions.filter((s) => !s.late);
  const left = today.filter((s) => s.status === "planned").length;
  return (
    <>
      <div className="segmented" role="radiogroup" aria-label={t("ses.kind")}>
        {(["all", ...KINDS] as const).map((k) => (
          <label key={k}>
            <input
              type="radio"
              name="session-kind"
              value={k}
              checked={kind === k}
              onChange={() => setKind(k)}
            />
            {t(`ses.kind.${k}`)}
          </label>
        ))}
      </div>
      {board && (
        <div className="card" data-station-map>
          <h2>{t("ses.map")}</h2>
          {stations.length === 0 ? (
            <p className="muted">{t(can("session:plan") ? "ses.map.none" : "ses.map.noneRead")}</p>
          ) : (
            <div className="bedmap">
              {stations.map((s) => (
                <StationBox
                  key={s.id}
                  station={s}
                  sessions={sessions.filter((x) => x.station.id === s.id)}
                  today={board.date === todayLocal()}
                  onPick={onPick}
                />
              ))}
            </div>
          )}
        </div>
      )}
      <Split
        picked={picked}
        list={
          <>
            {late.length > 0 && (
              <>
                <h2>
                  {t("ses.late")} <span className="badge go">{late.length}</span>
                </h2>
                <p className="muted">{t("ses.late.help")}</p>
                <SessionList sessions={late} picked={picked} onPick={onPick} dated />
              </>
            )}
            <h2>
              {board ? <DayName date={board.date} /> : t("ses.tab.day")}{" "}
              {board && (
                <span className="badge" title={t("ses.leftToday")}>
                  {left}/{today.filter((s) => s.status !== "cancelled").length}
                </span>
              )}
            </h2>
            {!board && <Skeleton rows={4} />}
            {board && today.length === 0 && <Empty icon="sessions">{t("ses.none")}</Empty>}
            <SessionList sessions={today} picked={picked} onPick={onPick} />
          </>
        }
      >
        {children}
      </Split>
    </>
  );
}

/** Un poste : qui l'occupe maintenant, ou le prochain patient. */
function StationBox({
  station,
  sessions,
  today,
  onPick,
}: {
  station: Station;
  sessions: BoardSession[];
  today: boolean;
  onPick: (id: string) => void;
}): ReactNode {
  const running = sessions.find((s) => s.status === "in_progress");
  const next = sessions.filter((s) => s.status === "planned" && !s.late);
  const shown = running ?? next[0];
  const over = running && Date.parse(running.endsAt) < Date.now();
  return (
    <div className={running ? "bed taken" : "bed"} data-station={station.name}>
      <h3>{station.name}</h3>
      {station.status === "out_of_service" && (
        <p>
          <span className="flag abnormal">{t("ses.station.out_of_service")}</span>{" "}
          <span className="muted">{station.statusReason}</span>
        </p>
      )}
      {shown ? (
        <button className="ghost" onClick={() => onPick(shown.id)} data-status={shown.status}>
          {shown.patient?.name ?? "—"}
        </button>
      ) : (
        station.status === "in_service" && <p className="muted">{t("ses.station.free")}</p>
      )}
      {running ? (
        <p>
          {t("ses.until", { at: hour(running.endsAt) })}
          {over && <span className="flag abnormal">{t("ses.over")}</span>}
        </p>
      ) : (
        next.length > 0 && (
          <p className="muted">
            {hour((next[0] as BoardSession).startsAt)}
            {next.length > 1 ? ` · ${t("ses.more", { n: next.length - 1 })}` : ""}
          </p>
        )
      )}
      {!today && next.length === 0 && !running && sessions.length > 0 && (
        <p className="muted">{t("ses.count.n", { n: sessions.length })}</p>
      )}
    </div>
  );
}

function Register({ stations }: { stations: Station[] }): ReactNode {
  const [from, setFrom] = useState(todayLocal);
  const [to, setTo] = useState(todayLocal);
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const bad = !from || !to || from > to;
  const live = useLiveFor(
    useCallback(
      async () =>
        bad
          ? null
          : api<{ sessions: Session[]; more: boolean }>(
              `/api/sessions/register?from=${from}&to=${to}`,
            ),
      [from, to, bad],
    ),
    30_000,
  );
  useEffect(() => setPicked(null), [from, to]);
  const sessions = live.data?.sessions ?? [];
  return (
    <Split
      picked={picked}
      list={
        <div className="stack" data-register>
          <div className="fields">
            <label>
              {t("appt.from")}
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} data-from />
            </label>
            <label>
              {t("appt.to")}
              <input type="date" value={to} onChange={(e) => setTo(e.target.value)} data-to />
            </label>
          </div>
          <div className="actions">
            <Btn
              why={
                bad ? t("why.period") : sessions.length === 0 ? t("why.noSessionToExport") : null
              }
              onClick={() => {
                setError(null);
                saveCsv(
                  `/api/sessions/register?from=${from}&to=${to}&format=csv`,
                  `seances-${from}-${to}.csv`,
                ).catch(setError);
              }}
              data-export
            >
              {t("amb.export")}
            </Btn>
          </div>
          <ErrorBox error={error ?? live.error} />
          {!bad && !live.data && !live.error && <Skeleton rows={4} />}
          {live.data && sessions.length === 0 && (
            <Empty icon="sessions">{t("ses.register.none")}</Empty>
          )}
          {live.data?.more && <Callout tone="warn">{t("ses.register.more")}</Callout>}
          <SessionList sessions={sessions} picked={picked} onPick={setPicked} dated />
        </div>
      }
    >
      {picked ? (
        <SessionCard key={picked} id={picked} stations={stations} onChanged={live.reload} />
      ) : (
        <Empty icon="sessions" big>
          {t("ses.pick")}
        </Empty>
      )}
    </Split>
  );
}
