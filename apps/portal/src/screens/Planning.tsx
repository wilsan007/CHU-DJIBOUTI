import { useCallback, useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { addDays, DayPicker, instantAt, localTime, today } from "../inpatient.tsx";
import { t } from "../i18n.ts";
import { Empty, ErrorBox, SearchBox, Skeleton, useLive } from "../ui.tsx";

interface Entry {
  userId: string | null;
  name: string;
  kind: string;
  departmentCode: string;
  startsAt: string;
  endsAt: string;
}

/**
 * Planning commun d'un jour : gardes, rendez-vous, tournées, interventions, séances. La base refuse tout chevauchement ;
 * cet écran montre ce qui occupe chaque personne, sans aucun nom de patient. `mine` : seulement mes activités.
 */
export function Planning({ mine }: { mine?: boolean }): ReactNode {
  const [date, setDate] = useState(today());
  const [q, setQ] = useState("");
  const live = useLive(
    useCallback(async () => {
      const p = new URLSearchParams({
        from: instantAt(date, "00:00"),
        to: instantAt(addDays(date, 1), "00:00"),
        ...(mine ? { mine: "true" } : {}),
      });
      return (await api<{ items: Entry[] }>(`/api/staff/planning?${p.toString()}`)).items;
    }, [date, mine]),
    30_000,
  );
  const people = new Map<string, Entry[]>();
  for (const e of live.data ?? [])
    if (e.name.toLowerCase().includes(q.trim().toLowerCase()))
      people.set(e.userId ?? e.name, [...(people.get(e.userId ?? e.name) ?? []), e]);
  return (
    <div className="card stack" data-planning={mine ? "mine" : "all"}>
      <h2>{t(mine ? "plan.mine" : "plan.all")}</h2>
      <p className="muted">{t("plan.rule")}</p>
      <DayPicker date={date} onChange={setDate} />
      {!mine && (
        <SearchBox aria-label={t("plan.search")} value={q} onChange={(e) => setQ(e.target.value)} />
      )}
      <ErrorBox error={live.error} />
      {!live.data && !live.error && <Skeleton rows={3} />}
      {live.data && people.size === 0 && <Empty icon="mySpace">{t("plan.empty")}</Empty>}
      <ul className="plain">
        {[...people.entries()].map(([id, list]) => (
          <li key={id} className="item" data-person>
            {!mine && <strong className="grow">{list[0]?.name}</strong>}
            <span className="chips">
              {list.map((e) => (
                <span
                  key={`${e.kind}${e.startsAt}`}
                  className={e.kind.startsWith("shift_") ? "badge" : "badge go"}
                >
                  {localTime(e.startsAt)}–{localTime(e.endsAt)} · {t(`plan.kind.${e.kind}`)} ·{" "}
                  {e.departmentCode}
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
