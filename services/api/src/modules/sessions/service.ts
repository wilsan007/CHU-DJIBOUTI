import type { RequestContext } from "../../audit/audit.ts";
import { toCsv } from "../../common/csv.ts";
import { formatLocal, localDate, localDays } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { appendEvent } from "../../events/outbox.ts";
import { isDeceased, relatedPatientIds, survivingPatient } from "../identity/interface.ts";
import { completeTicketIn, ticketContext, useTicketIn } from "../orders/service.ts";
import { usedUnits } from "./interface.ts";
import { insertSession } from "./programmes.ts";
import type {
  FinishInput,
  MeasureInput,
  MoveInput,
  SingleInput,
  StartInput,
  StationInput,
  StationStatusInput,
} from "./schemas.ts";
import {
  assertSlotFree,
  audit,
  describeProgrammes,
  describeSessions,
  lockProgramme,
  lockSession,
  lockStation,
  logOf,
  note,
  oneAtATime,
  PROGRAMME,
  requireActive,
  SESSION,
  STATION,
  toStation,
  unitsLeft,
  usableStation,
  type ProgrammeRow,
  type SessionRow,
  type SessionStatus,
  type StationRow,
} from "./shared.ts";

/** Séances (P5-03) : postes, installation, surveillance, fin, absences ; tableau du jour, registre et résumé. */

/* ------------------------------------------------------------------ postes */

async function assertNameFree(tx: Tx, name: string, exceptId: string | null): Promise<void> {
  const res = await tx.query(
    `select 1 from sessions.stations where lower(name) = lower($1) and status <> 'retired' and ($2::uuid is null or id <> $2)`,
    [name, exceptId],
  );
  if (res.rowCount) throw new DomainError("name_exists", "Un autre poste porte déjà ce nom.", 409);
}

export async function createStation(db: Db, ctx: RequestContext, input: StationInput) {
  return withTransaction(db, async (tx) => {
    await oneAtATime(tx);
    await assertNameFree(tx, input.name, null);
    const res = await tx.query<StationRow>(
      `insert into sessions.stations (kind, name, note, created_by, created_by_name) values ($1, $2, $3, $4, $5) returning ${STATION}`,
      [input.kind, input.name, input.note ?? null, ctx.user.id, ctx.user.name],
    );
    const row = res.rows[0] as StationRow;
    await note(tx, ctx, "station", row.id, "created", row.name);
    await audit(tx, ctx, "station.create", row.id, null, { name: row.name, kind: row.kind });
    return toStation(row);
  });
}

export async function updateStation(db: Db, ctx: RequestContext, id: string, input: StationInput) {
  return withTransaction(db, async (tx) => {
    await oneAtATime(tx);
    const before = await lockStation(tx, id);
    if (before.kind !== input.kind)
      throw new DomainError(
        "station_kind_fixed",
        "Le type d'un poste ne change pas : retirez-le et créez-en un autre.",
        409,
      );
    if (before.status !== "retired") await assertNameFree(tx, input.name, id);
    const res = await tx.query<StationRow>(
      `update sessions.stations set name = $2, note = $3 where id = $1 returning ${STATION}`,
      [id, input.name, input.note ?? null],
    );
    if (before.name !== input.name)
      await note(tx, ctx, "station", id, "renamed", `${before.name} → ${input.name}`);
    await audit(tx, ctx, "station.update", id, null, { from: before.name, to: input.name });
    return toStation(res.rows[0] as StationRow);
  });
}

/** Panne : les séances déjà placées restent visibles « à déplacer ». Retrait : seulement quand plus rien n'y est placé. */
export async function changeStationStatus(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: StationStatusInput,
) {
  return withTransaction(db, async (tx) => {
    await oneAtATime(tx);
    const station = await lockStation(tx, id);
    if (station.status === input.status)
      throw new DomainError("same_status", "Le poste est déjà dans cet état.", 409);
    const open = await tx.query<{ status: SessionStatus; n: number }>(
      `select status, count(*)::int as n from sessions.sessions
        where station_id = $1 and status in ('planned', 'in_progress') group by status`,
      [id],
    );
    const count = (s: SessionStatus): number => open.rows.find((r) => r.status === s)?.n ?? 0;
    if (count("in_progress") > 0)
      throw new DomainError(
        "session_running",
        "Une séance est en cours sur ce poste : changez-la de poste ou terminez-la.",
        409,
      );
    if (input.status === "retired" && count("planned") > 0)
      throw new DomainError(
        "station_planned",
        `${count("planned")} séance(s) sont placées sur ce poste : déplacez-les d'abord.`,
        409,
        { planned: count("planned") },
      );
    if (station.status === "retired") await assertNameFree(tx, station.name, id);
    const res = await tx.query<StationRow>(
      `update sessions.stations set status = $2, status_reason = $3 where id = $1 returning ${STATION}`,
      [id, input.status, input.status === "in_service" ? null : input.reason],
    );
    await note(tx, ctx, "station", id, input.status, input.reason);
    await audit(tx, ctx, "station.status", id, null, { from: station.status, to: input.status });
    return { ...toStation(res.rows[0] as StationRow), toMove: count("planned") };
  });
}

/* ------------------------------------------------------------------ séance */

async function sessionIn(tx: Tx | Db, id: string) {
  const res = await tx.query<SessionRow>(`select ${SESSION} from sessions.sessions where id = $1`, [
    id,
  ]);
  const row = res.rows[0];
  if (!row) throw notFound("Séance");
  const programmes = await tx.query<ProgrammeRow>(
    `select ${PROGRAMME} from sessions.programmes where id = $1`,
    [row.programme_id],
  );
  const measures = await tx.query<{
    measured_at: Date;
    systolic: number | null;
    diastolic: number | null;
    pulse: number | null;
    temperature: string | null;
    note: string | null;
    recorded_by: string;
    recorded_by_name: string | null;
  }>(
    `select measured_at, systolic, diastolic, pulse, temperature, note, recorded_by, recorded_by_name
         from sessions.measures where session_id = $1 order by measured_at, id`,
    [id],
  );
  const [session] = await describeSessions(tx, [row]);
  const [programme] = await describeProgrammes(tx, programmes.rows);
  const units = await unitsLeft(tx, row.patient_id, row.act_code);
  return {
    ...(session as NonNullable<typeof session>),
    programme: programme as NonNullable<typeof programme>,
    unitsLeft: units.left,
    awaiting: units.awaiting,
    measures: measures.rows.map((m) => ({
      at: m.measured_at.toISOString(),
      systolic: m.systolic,
      diastolic: m.diastolic,
      pulse: m.pulse,
      temperature: m.temperature === null ? null : Number(m.temperature),
      note: m.note,
      by: m.recorded_by_name ?? m.recorded_by,
    })),
    log: await logOf(tx, id),
  };
}

export async function getSession(db: Db, ctx: RequestContext, id: string) {
  const session = await sessionIn(db, id);
  await audit(db, ctx, "session.read", id, session.patient?.id ?? null);
  return session;
}

const STATE: Record<SessionStatus, string> = {
  planned: "n'a pas commencé",
  in_progress: "est en cours",
  done: "est terminée",
  absent: "est notée « absent »",
  cancelled: "est annulée",
};
function expectStatus(s: SessionRow, ...wanted: SessionStatus[]): void {
  if (!wanted.includes(s.status))
    throw new DomainError("wrong_status", `Cette séance ${STATE[s.status]}.`, 409, {
      status: s.status,
    });
}

const act = (
  db: Db,
  id: string,
  ctx: RequestContext,
  run: (tx: Tx, session: SessionRow) => Promise<void>,
) =>
  withTransaction(db, async (tx) => {
    await oneAtATime(tx);
    await run(tx, await lockSession(tx, id));
    return sessionIn(tx, id);
  });

const slotOf = (startsAt: string, minutes: number) => {
  const start = new Date(startsAt);
  return { startsAt: start, endsAt: new Date(start.getTime() + minutes * 60_000) };
};
function requireFuture(startsAt: Date): void {
  // La séance du jour, décidée au dernier moment, se place encore après l'heure.
  if (localDate(startsAt) < localDate(new Date()))
    throw new DomainError("past_day", "Une séance ne se place pas un jour passé.", 400);
}

export async function addSession(
  db: Db,
  ctx: RequestContext,
  programmeId: string,
  input: SingleInput,
) {
  return withTransaction(db, async (tx) => {
    await oneAtATime(tx);
    const p = await lockProgramme(tx, programmeId);
    requireActive(p);
    const patient = await survivingPatient(tx, p.patient_id);
    await usableStation(tx, input.stationId, p.kind);
    const slot = slotOf(input.startsAt, input.durationMinutes);
    requireFuture(slot.startsAt);
    await assertSlotFree(tx, {
      stationId: input.stationId,
      patientIds: await relatedPatientIds(tx, patient.id),
      ...slot,
    });
    const id = await insertSession(
      tx,
      ctx,
      p,
      patient.id,
      input.stationId,
      slot.startsAt,
      slot.endsAt,
    );
    await audit(tx, ctx, "session.plan", id, patient.id);
    return sessionIn(tx, id);
  });
}

/** Déplace une séance à venir. En cours : seulement un changement de poste (panne), l'heure ne se réécrit pas. */
export const moveSession = (db: Db, ctx: RequestContext, id: string, input: MoveInput) =>
  act(db, id, ctx, async (tx, s) => {
    expectStatus(s, "planned", "in_progress");
    const p = await lockProgramme(tx, s.programme_id);
    const running = s.status === "in_progress";
    if (running && (input.startsAt || input.durationMinutes))
      throw new DomainError(
        "already_started",
        "Cette séance est en cours : seul son poste peut changer.",
        409,
      );
    const from = await lockStation(tx, s.station_id);
    const to =
      input.stationId === s.station_id && running
        ? from
        : await usableStation(tx, input.stationId, p.kind);
    const startsAt = input.startsAt ?? s.starts_at.toISOString();
    const minutes =
      input.durationMinutes ?? Math.round((s.ends_at.getTime() - s.starts_at.getTime()) / 60_000);
    const slot = slotOf(startsAt, minutes);
    if (
      to.id === s.station_id &&
      slot.startsAt.getTime() === s.starts_at.getTime() &&
      slot.endsAt.getTime() === s.ends_at.getTime()
    )
      throw new DomainError("nothing_changed", "Ni le poste ni l'heure ne changent.", 409);
    if (!running) requireFuture(slot.startsAt);
    if (running) await assertStationIdle(tx, to, s.id);
    await assertSlotFree(
      tx,
      {
        stationId: to.id,
        patientIds: await relatedPatientIds(tx, s.patient_id),
        ...slot,
      },
      s.id,
    );
    await tx.query(
      "update sessions.sessions set station_id = $2, starts_at = $3, ends_at = $4 where id = $1",
      [s.id, to.id, slot.startsAt, slot.endsAt],
    );
    const at = (d: Date): string => {
      const f = formatLocal(d);
      return `${f.date} ${f.time}`;
    };
    await note(
      tx,
      ctx,
      "session",
      s.id,
      "moved",
      `${from.name} ${at(s.starts_at)} → ${to.name} ${at(slot.startsAt)} · ${input.reason}`,
    );
    await audit(tx, ctx, "session.move", s.id, s.patient_id, { from: from.name, to: to.name });
  });

/** Une séance qui déborde occupe son poste, même après l'heure prévue. */
async function assertStationIdle(tx: Tx, station: StationRow, exceptId: string): Promise<void> {
  const res = await tx.query<{ number: string }>(
    "select number from sessions.sessions where station_id = $1 and status = 'in_progress' and id <> $2",
    [station.id, exceptId],
  );
  if (res.rows[0])
    throw new DomainError(
      "station_occupied",
      `${station.name} est encore occupé par la séance ${res.rows[0].number}.`,
      409,
      { number: res.rows[0].number },
    );
}

/** Installation du patient. Il faut une séance payée (ou prise en charge, ou libérée en urgence vitale par un médecin). */
export const startSession = (db: Db, ctx: RequestContext, id: string, input: StartInput) =>
  act(db, id, ctx, async (tx, s) => {
    expectStatus(s, "planned");
    const at = input.at ? new Date(input.at) : new Date();
    if (localDate(at) !== localDate(s.starts_at))
      throw new DomainError(
        "other_day",
        "Cette séance est prévue un autre jour : déplacez-la d'abord.",
        409,
      );
    if (await isDeceased(tx, s.patient_id))
      throw new DomainError("patient_deceased", "Le décès de ce patient est déclaré.", 409);
    const p = await lockProgramme(tx, s.programme_id);
    const station = await usableStation(tx, s.station_id, p.kind);
    await assertStationIdle(tx, station, s.id);
    const elsewhere = await tx.query<{ number: string }>(
      "select number from sessions.sessions where patient_id = any($1::uuid[]) and status = 'in_progress'",
      [await relatedPatientIds(tx, s.patient_id)],
    );
    if (elsewhere.rows[0])
      throw new DomainError(
        "patient_busy",
        `Ce patient est déjà en séance (${elsewhere.rows[0].number}).`,
        409,
      );
    const units = await unitsLeft(tx, s.patient_id, s.act_code);
    const paid = units.orders.find((o) => o.left > 0 && o.ticketId);
    if (!paid?.ticketId)
      throw new DomainError(
        "payment_required",
        units.awaiting > 0
          ? "Les séances demandées ne sont pas encore payées à la caisse."
          : "Aucune séance payée ne reste pour ce patient : demandez-en à la caisse.",
        409,
        { awaiting: units.awaiting },
      );
    await useTicketIn(tx, ctx, paid.ticketId);
    await tx.query(
      `update sessions.sessions set status = 'in_progress', ticket_id = $2, started_at = $3, started_by = $4,
         started_by_name = $5, weight_before = $6 where id = $1`,
      [s.id, paid.ticketId, at, ctx.user.id, ctx.user.name, input.weightBefore ?? null],
    );
    await note(tx, ctx, "session", s.id, "started");
    await audit(tx, ctx, "session.start", s.id, s.patient_id, { order: paid.orderNumber });
  });

/** Démarrée par erreur : la séance redevient à faire et l'unité payée est rendue. */
export const undoStart = (db: Db, ctx: RequestContext, id: string, reason: string) =>
  act(db, id, ctx, async (tx, s) => {
    expectStatus(s, "in_progress");
    await tx.query(
      `update sessions.sessions set status = 'planned', ticket_id = null, started_at = null, started_by = null,
         started_by_name = null, weight_before = null where id = $1`,
      [s.id],
    );
    const before = s.weight_before ? ` · ${s.weight_before} kg` : "";
    await note(tx, ctx, "session", s.id, "start_undone", `${reason}${before}`);
    await audit(tx, ctx, "session.undo-start", s.id, s.patient_id);
  });

export const addMeasure = (db: Db, ctx: RequestContext, id: string, m: MeasureInput) =>
  act(db, id, ctx, async (tx, s) => {
    expectStatus(s, "in_progress");
    const at = m.at ? new Date(m.at) : new Date();
    if (at < (s.started_at as Date))
      throw new DomainError("before_start", "L'heure précède le début de la séance.", 400);
    await tx.query(
      `insert into sessions.measures (session_id, measured_at, systolic, diastolic, pulse, temperature, note, recorded_by, recorded_by_name)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        s.id,
        at,
        m.systolic ?? null,
        m.diastolic ?? null,
        m.pulse ?? null,
        m.temperature ?? null,
        m.note ?? null,
        ctx.user.id,
        ctx.user.name,
      ],
    );
    await audit(tx, ctx, "session.measure", s.id, s.patient_id);
  });

/** Fin : compte rendu obligatoire. Le ticket de caisse se termine avec sa dernière séance payée. */
export const finishSession = (db: Db, ctx: RequestContext, id: string, input: FinishInput) =>
  act(db, id, ctx, async (tx, s) => {
    expectStatus(s, "in_progress");
    const at = input.at ? new Date(input.at) : new Date();
    if (at < (s.started_at as Date))
      throw new DomainError("before_start", "L'heure précède le début de la séance.", 400);
    const last = await tx.query<{ at: Date | null }>(
      "select max(measured_at) as at from sessions.measures where session_id = $1",
      [s.id],
    );
    if (last.rows[0]?.at && at < last.rows[0].at)
      throw new DomainError(
        "before_measure",
        "Une mesure a été notée après cette heure de fin.",
        400,
      );
    await tx.query(
      `update sessions.sessions set status = 'done', finished_at = $2, finished_by = $3, finished_by_name = $4,
         weight_after = $5, report = $6, interrupt_reason = $7 where id = $1`,
      [
        s.id,
        at,
        ctx.user.id,
        ctx.user.name,
        input.weightAfter ?? null,
        input.report,
        input.interruptReason ?? null,
      ],
    );
    await note(
      tx,
      ctx,
      "session",
      s.id,
      input.interruptReason ? "interrupted" : "finished",
      input.interruptReason ?? null,
    );
    const ticketId = s.ticket_id as string;
    const c = await ticketContext(tx, ticketId);
    await audit(tx, ctx, "session.finish", s.id, s.patient_id, { ticketCode: c.ticket.code });
    await appendEvent(tx, ctx, {
      type: "TreatmentSessionCompleted",
      patientId: s.patient_id,
      payload: {
        sessionId: s.id,
        sessionNumber: s.number,
        ticketId,
        actCode: s.act_code,
        departmentCode: c.ticket.departmentCode,
      },
    });
    const done = await usedUnits(tx, [ticketId], true);
    if (
      c.ticket.status === "in_progress" &&
      c.items.every((i) => (done.get(`${ticketId} ${i.actCode}`) ?? 0) >= i.quantity)
    )
      await completeTicketIn(tx, ctx, ticketId);
  });

export const markAbsent = (db: Db, ctx: RequestContext, id: string, reason: string) =>
  act(db, id, ctx, async (tx, s) => {
    expectStatus(s, "planned");
    if (s.starts_at.getTime() > Date.now())
      throw new DomainError(
        "not_yet",
        "L'heure de la séance n'est pas passée : annulez-la ou déplacez-la.",
        409,
      );
    await close(tx, ctx, s, "absent", reason);
  });
export const cancelSession = (db: Db, ctx: RequestContext, id: string, reason: string) =>
  act(db, id, ctx, async (tx, s) => {
    expectStatus(s, "planned");
    await close(tx, ctx, s, "cancelled", reason);
  });
async function close(
  tx: Tx,
  ctx: RequestContext,
  s: SessionRow,
  status: "absent" | "cancelled",
  reason: string,
): Promise<void> {
  await tx.query("update sessions.sessions set status = $2, close_reason = $3 where id = $1", [
    s.id,
    status,
    reason,
  ]);
  await note(tx, ctx, "session", s.id, status, reason);
  await audit(tx, ctx, `session.${status}`, s.id, s.patient_id);
}

/** Le patient arrive en retard, ou « absent » était une erreur : la séance revient si son poste est encore libre. */
export const reinstate = (db: Db, ctx: RequestContext, id: string) =>
  act(db, id, ctx, async (tx, s) => {
    expectStatus(s, "absent");
    requireActive(await lockProgramme(tx, s.programme_id));
    await assertSlotFree(
      tx,
      {
        stationId: s.station_id,
        patientIds: await relatedPatientIds(tx, s.patient_id),
        startsAt: s.starts_at,
        endsAt: s.ends_at,
      },
      s.id,
    );
    await tx.query(
      "update sessions.sessions set status = 'planned', close_reason = null where id = $1",
      [s.id],
    );
    await note(tx, ctx, "session", s.id, "reinstated");
    await audit(tx, ctx, "session.reinstate", s.id, s.patient_id);
  });

/** Remarque ajoutée à tout moment, même après la fin : le compte rendu signé, lui, ne change pas. */
export const addNote = (db: Db, ctx: RequestContext, id: string, text: string) =>
  act(db, id, ctx, async (tx, s) => {
    await note(tx, ctx, "session", s.id, "note", text);
    await audit(tx, ctx, "session.note", s.id, s.patient_id);
  });

/* ------------------------------------------------------------------ tableau du jour, registre, résumé */

/** Le jour choisi ; pour aujourd'hui, aussi ce qui est resté sans suite les jours d'avant. */
export async function board(db: Db, date: string) {
  const today = date === localDate(new Date());
  const [stations, rows] = await Promise.all([
    db.query<StationRow>(
      `select ${STATION} from sessions.stations order by kind desc, lower(name)`,
    ),
    db.query<SessionRow>(
      `select ${SESSION} from sessions.sessions
        where ${localDays("starts_at", "$1")}
           or ($2 and status in ('planned', 'in_progress') and starts_at < now() - interval '1 hour'
               and not ${localDays("starts_at", "$1")})
        order by starts_at, number limit 500`,
      [date, today],
    ),
  ]);
  const programmes = await db.query<ProgrammeRow>(
    `select ${PROGRAMME} from sessions.programmes where id = any($1::uuid[])`,
    [rows.rows.map((r) => r.programme_id)],
  );
  const [sessions, described] = await Promise.all([
    describeSessions(db, rows.rows),
    describeProgrammes(db, programmes.rows),
  ]);
  const byId = new Map(described.map((p) => [p.id, p]));
  const waiting = [
    ...new Map(
      rows.rows
        .filter((r) => r.status === "planned")
        .map((r) => [`${r.patient_id} ${r.act_code}`, r]),
    ).entries(),
  ];
  const left = new Map(
    await Promise.all(
      waiting.map(
        async ([key, r]) => [key, await unitsLeft(db, r.patient_id, r.act_code)] as const,
      ),
    ),
  );
  return {
    date,
    stations: stations.rows.map(toStation),
    sessions: sessions.map((s, i) => {
      const r = rows.rows[i] as SessionRow;
      const units = left.get(`${r.patient_id} ${r.act_code}`);
      return {
        ...s,
        report: undefined,
        isolation: byId.get(s.programmeId)?.isolation ?? [],
        late: localDate(r.starts_at) !== date,
        // Vide quand la question ne se pose plus (séance commencée ou close).
        paid: r.status === "planned" && units ? units.left > 0 : null,
        awaiting: units?.awaiting ?? 0,
      };
    }),
  };
}

const LIMIT = 1000;
async function registerRows(db: Db, from: string, to: string) {
  const res = await db.query<SessionRow>(
    `select ${SESSION} from sessions.sessions where ${localDays("starts_at", "$1", "$2")}
      order by starts_at, number limit ${LIMIT + 1}`,
    [from, to],
  );
  return { rows: res.rows.slice(0, LIMIT), more: res.rows.length > LIMIT };
}
export async function register(db: Db, from: string, to: string) {
  const { rows, more } = await registerRows(db, from, to);
  return {
    sessions: (await describeSessions(db, rows)).map((s) => ({ ...s, report: undefined })),
    more,
  };
}

/** Fichier pour les statistiques : ni nom, ni numéro de dossier, ni compte rendu. */
export async function exportRegister(db: Db, ctx: RequestContext, from: string, to: string) {
  const { rows, more } = await registerRows(db, from, to);
  if (more)
    throw new DomainError(
      "too_many",
      `Plus de ${LIMIT} séances sur cette période : choisissez une période plus courte.`,
      409,
    );
  const sessions = await describeSessions(db, rows);
  await audit(db, ctx, "register.export", `${from}..${to}`, null, { count: rows.length });
  const time = (iso: string | null): string => {
    if (!iso) return "";
    const f = formatLocal(new Date(iso));
    return `${f.date} ${f.time}`;
  };
  return toCsv([
    ["numero", "type", "poste", "prevue", "etat", "debut", "fin", "minutes", "interrompue"],
    ...sessions.map((s) => [
      s.number,
      s.kind === "dialysis" ? "dialyse" : "chimiothérapie",
      s.station.name,
      time(s.startsAt),
      {
        planned: "prévue",
        in_progress: "en cours",
        done: "terminée",
        absent: "absent",
        cancelled: "annulée",
      }[s.status],
      time(s.startedAt),
      time(s.finishedAt),
      s.startedAt && s.finishedAt
        ? Math.round((Date.parse(s.finishedAt) - Date.parse(s.startedAt)) / 60_000)
        : "",
      s.interruptReason ? "oui" : "",
    ]),
  ]);
}

/** Direction : des nombres par activité, aucun nom. */
export async function summary(db: Db, from: string, to: string) {
  const res = await db.query<{
    kind: string;
    stations: number;
    down: number;
    patients: number;
    planned: number;
    done: number;
    interrupted: number;
    absent: number;
    cancelled: number;
    median_minutes: number | null;
  }>(
    `select k.kind,
       (select count(*) from sessions.stations t where t.kind = k.kind and t.status = 'in_service')::int as stations,
       (select count(*) from sessions.stations t where t.kind = k.kind and t.status = 'out_of_service')::int as down,
       (select count(*) from sessions.programmes p where p.kind = k.kind and p.status = 'active')::int as patients,
       (count(s.id) filter (where s.status in ('planned', 'in_progress')))::int as planned,
       (count(s.id) filter (where s.status = 'done'))::int as done,
       (count(s.id) filter (where s.interrupt_reason is not null))::int as interrupted,
       (count(s.id) filter (where s.status = 'absent'))::int as absent,
       (count(s.id) filter (where s.status = 'cancelled'))::int as cancelled,
       round(percentile_cont(0.5) within group (order by extract(epoch from s.finished_at - s.started_at) / 60)
         filter (where s.status = 'done'))::int as median_minutes
     from unnest(array['dialysis', 'chemotherapy']) as k(kind)
     left join sessions.programmes g on g.kind = k.kind
     left join sessions.sessions s on s.programme_id = g.id and ${localDays("s.starts_at", "$1", "$2")}
     group by k.kind order by k.kind desc`,
    [from, to],
  );
  return {
    from,
    to,
    kinds: res.rows.map(({ median_minutes, ...r }) => ({ ...r, medianMinutes: median_minutes })),
  };
}
