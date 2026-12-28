import { useCallback, useState, type ReactNode } from "react";
import { api } from "../api.ts";
import { showDay, today, useRun } from "../inpatient.tsx";
import { label, t } from "../i18n.ts";
import { Btn, Callout, ErrorBox, Notice, Skeleton, useLive } from "../ui.tsx";

interface Room {
  code: string;
  labelFr: string;
  labelAr: string;
  active: boolean;
}
interface CheckItem {
  code: string;
  phase: "sign_in" | "time_out" | "sign_out";
  position: number;
  labelFr: string;
  labelAr: string;
  active: boolean;
  validatedBy: string | null;
  validatedOn: string | null;
}
type Run = ReturnType<typeof useRun>["run"];

/** Réglages du bloc : salles et liste de contrôle, avec la validation médicale de la liste. */
export function TheatreSettings(): ReactNode {
  const live = useLive(
    useCallback(async () => {
      const [rooms, items] = await Promise.all([
        api<{ rooms: Room[] }>("/api/theatre/rooms"),
        api<{ items: CheckItem[] }>("/api/theatre/checklist-items"),
      ]);
      return { rooms: rooms.rooms, items: items.items };
    }, []),
  );
  const { error, notice, run } = useRun(live.reload);
  const [v, setV] = useState({ by: "", on: today() });
  if (!live.data) return live.error ? <ErrorBox error={live.error} /> : <Skeleton />;
  const pending = live.data.items.filter((i) => i.active && !i.validatedBy).length;
  return (
    <div className="stack" data-theatre-settings>
      <ErrorBox error={error ?? live.error} />
      <Notice>{notice}</Notice>
      <div className="card">
        <h2>{t("theatre.rooms")}</h2>
        {live.data.rooms.map((r) => (
          <RoomRow key={`${r.code}${r.labelFr}${r.labelAr}${r.active}`} room={r} run={run} />
        ))}
        <h3>{t("theatre.newRoom")}</h3>
        <RoomRow key={live.data.rooms.length} room={null} run={run} />
      </div>
      <div className="card">
        <h2>{t("theatre.checklist")}</h2>
        {pending > 0 && <Callout tone="warn">{t("theatre.pending", { n: pending })}</Callout>}
        {(["sign_in", "time_out", "sign_out"] as const).map((phase) => {
          const items = live.data?.items.filter((i) => i.phase === phase) ?? [];
          return (
            <fieldset key={phase} className="order-group">
              <legend>{t(`theatre.phase.${phase}`)}</legend>
              {items.map((i) => (
                <ItemRow
                  key={`${i.code}${i.labelFr}${i.labelAr}${i.active}`}
                  item={i}
                  phase={phase}
                  position={i.position}
                  run={run}
                />
              ))}
              <ItemRow
                key={`new${items.length}`}
                item={null}
                phase={phase}
                position={Math.min(100, Math.max(0, ...items.map((i) => i.position)) + 1)}
                run={run}
              />
            </fieldset>
          );
        })}
        <h3>{t("theatre.validate")}</h3>
        <div className="inline">
          <label>
            {t("theatre.validatedBy")}
            <input value={v.by} onChange={(e) => setV({ ...v, by: e.target.value })} />
          </label>
          <label>
            {t("plan.date")}
            <input
              type="date"
              max={today()}
              value={v.on}
              onChange={(e) => setV({ ...v, on: e.target.value })}
            />
          </label>
          <Btn
            className="primary"
            why={v.by.trim().length < 2 || !v.on ? t("why.fields") : null}
            onClick={() =>
              void run(async () => {
                await api("/api/theatre/checklist-items/validate", {
                  method: "POST",
                  body: { validatedBy: v.by.trim(), validatedOn: v.on },
                });
                setV({ by: "", on: today() });
                return t("theatre.validated");
              })
            }
          >
            {t("theatre.validate")}
          </Btn>
        </div>
      </div>
    </div>
  );
}

function Labels({
  value,
  onChange,
}: {
  value: { fr: string; ar: string };
  onChange: (v: { fr: string; ar: string }) => void;
}): ReactNode {
  return (
    <>
      <input
        aria-label={t("steri.labelFr")}
        placeholder={t("steri.labelFr")}
        value={value.fr}
        onChange={(e) => onChange({ ...value, fr: e.target.value })}
      />
      <input
        aria-label={t("steri.labelAr")}
        placeholder={t("steri.labelAr")}
        dir="rtl"
        lang="ar"
        value={value.ar}
        onChange={(e) => onChange({ ...value, ar: e.target.value })}
      />
    </>
  );
}

function RoomRow({ room, run }: { room: Room | null; run: Run }): ReactNode {
  const [code, setCode] = useState(room?.code ?? "");
  const [text, setText] = useState({ fr: room?.labelFr ?? "", ar: room?.labelAr ?? "" });
  const save = (active: boolean): Promise<boolean> =>
    run(async () => {
      await api(`/api/theatre/rooms/${encodeURIComponent(code.trim())}`, {
        method: "PUT",
        body: { labelFr: text.fr.trim(), labelAr: text.ar.trim(), active },
      });
      return t("theatre.saved");
    });
  const changed = text.fr !== room?.labelFr || text.ar !== room?.labelAr;
  return (
    <div className="inline" data-room={room?.code ?? "new"}>
      {room ? (
        <span className="code">{room.code}</span>
      ) : (
        <input
          aria-label={t("steri.code")}
          placeholder={t("steri.code")}
          dir="ltr"
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
        />
      )}
      <Labels value={text} onChange={setText} />
      <Btn
        why={
          !code.trim() || text.fr.trim().length < 2 || text.ar.trim().length < 2
            ? t("why.fields")
            : room && !changed
              ? t("why.nothingChanged")
              : null
        }
        onClick={() => void save(room?.active ?? true)}
      >
        {t("common.save")}
      </Btn>
      {room && (
        <button className="ghost" onClick={() => void save(!room.active)}>
          {t(room.active ? "theatre.closeRoom" : "theatre.openRoom")}
        </button>
      )}
    </div>
  );
}

function ItemRow({
  item,
  phase,
  position,
  run,
}: {
  item: CheckItem | null;
  phase: CheckItem["phase"];
  position: number;
  run: Run;
}): ReactNode {
  const [edit, setEdit] = useState(false);
  const [text, setText] = useState({ fr: item?.labelFr ?? "", ar: item?.labelAr ?? "" });
  const save = (active: boolean): Promise<boolean> =>
    run(async () => {
      const code = item?.code ?? `L-${Date.now().toString(36).toUpperCase()}`;
      await api(`/api/theatre/checklist-items/${encodeURIComponent(code)}`, {
        method: "PUT",
        body: { phase, position, labelFr: text.fr.trim(), labelAr: text.ar.trim(), active },
      });
      return t("theatre.saved");
    });
  if (!edit)
    return item ? (
      <div className="item" data-check-item={item.code}>
        <span className={item.active ? "grow" : "grow struck"}>
          {label(item.labelFr, item.labelAr)}
        </span>
        <span className={item.validatedBy ? "flag ok" : "badge unpaid"}>
          {item.validatedBy
            ? `${item.validatedBy} · ${showDay(item.validatedOn ?? "")}`
            : t("theatre.notValidated")}
        </span>
        <button className="ghost" onClick={() => setEdit(true)}>
          {t("theatre.editItem")}
        </button>
        <button className="ghost" onClick={() => void save(!item.active)}>
          {t(item.active ? "common.remove" : "steri.restore")}
        </button>
      </div>
    ) : (
      <button className="ghost" onClick={() => setEdit(true)}>
        {t("theatre.newItem")}
      </button>
    );
  return (
    <div className="inline">
      <Labels value={text} onChange={setText} />
      <Btn
        why={text.fr.trim().length < 2 || text.ar.trim().length < 2 ? t("why.fields") : null}
        onClick={() => void save(true)}
      >
        {t("common.save")}
      </Btn>
      <button className="ghost" onClick={() => setEdit(false)}>
        {t("common.cancel")}
      </button>
    </div>
  );
}
