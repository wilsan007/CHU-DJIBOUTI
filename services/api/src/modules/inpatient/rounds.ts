import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { localDays } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { requireWard, stayRef, wardStays } from "../hospitalization/service.ts";
import { engage, finishEngagement, release, requireCarer } from "../staff/engagements.ts";
import { pendingDoses } from "./treatments.ts";

const DEPARTMENT = "HOSP";
/** Garde-fou de saisie : au-delà, la date de fin est une erreur de frappe. */
const MAX_HOURS = 12;

interface RoundRow {
  id: string;
  ward: string;
  doctor_id: string;
  doctor_name: string;
  nurse_id: string | null;
  nurse_name: string | null;
  starts_at: Date;
  ends_at: Date;
  status: "planned" | "done" | "cancelled";
  closing_note: string | null;
}
const toRound = (r: RoundRow) => ({
  id: r.id,
  ward: r.ward,
  doctor: { id: r.doctor_id, name: r.doctor_name },
  nurse: r.nurse_id ? { id: r.nurse_id, name: r.nurse_name } : null,
  startsAt: r.starts_at.toISOString(),
  endsAt: r.ends_at.toISOString(),
  status: r.status,
  closingNote: r.closing_note,
});

/* ------------------------------------------------------------------ tournées */

/** Tournées du jour ; celle qui passe minuit se voit la veille et le lendemain. */
export async function listRounds(db: Db, date: string) {
  const res = await db.query<RoundRow>(
    `select * from inpatient.rounds where ${localDays("starts_at", "$1")} or ${localDays("ends_at", "$1")} order by starts_at, ward`,
    [date],
  );
  return res.rows.map(toRound);
}

/** Une tournée réserve le médecin et l'infirmier : la base refuse si l'un des deux est déjà prévu ailleurs. */
export async function planRound(
  db: Db,
  ctx: RequestContext,
  input: {
    ward: string;
    doctorId: string;
    nurseId?: string | undefined;
    startsAt: string;
    endsAt: string;
  },
) {
  return withTransaction(db, async (tx) => {
    await requireWard(tx, input.ward);
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (endsAt <= startsAt || endsAt.getTime() - startsAt.getTime() > MAX_HOURS * 3_600_000)
      throw new DomainError("bad_dates", "Vérifiez les heures de début et de fin.", 400);
    if (endsAt <= new Date())
      throw new DomainError("in_the_past", "Cette tournée est déjà passée.", 400);
    const doctor = await requireCarer(tx, input.doctorId, ["physician"]);
    const nurse = input.nurseId
      ? await requireCarer(tx, input.nurseId, ["nurse", "midwife", "care_assistant"])
      : null;
    const res = await tx.query<RoundRow>(
      `insert into inpatient.rounds (ward, doctor_id, doctor_name, nurse_id, nurse_name, starts_at, ends_at, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning *`,
      [
        input.ward,
        doctor.userId,
        doctor.name,
        nurse?.userId ?? null,
        nurse?.name ?? null,
        startsAt,
        endsAt,
        ctx.user.id,
      ],
    );
    const round = res.rows[0] as RoundRow;
    // Toujours dans le même ordre : deux plannings simultanés s'attendent au lieu de se bloquer l'un l'autre.
    for (const userId of [doctor.userId, ...(nurse ? [nurse.userId] : [])].sort())
      await engage(tx, {
        userId,
        kind: "round",
        departmentCode: DEPARTMENT,
        startsAt,
        endsAt,
        refType: "round",
        refId: round.id,
      });
    await writeAudit(tx, ctx, {
      action: "inpatient.round-plan",
      entityType: "round",
      entityId: round.id,
      detail: { ward: input.ward, doctor: doctor.userId, nurse: nurse?.userId ?? null },
    });
    return toRound(round);
  });
}

async function lockRound(tx: Tx, id: string): Promise<RoundRow> {
  const res = await tx.query<RoundRow>("select * from inpatient.rounds where id = $1 for update", [
    id,
  ]);
  const row = res.rows[0];
  if (!row) throw notFound("Tournée");
  if (row.status !== "planned")
    throw new DomainError("round_closed", "Cette tournée est déjà terminée ou annulée.", 409);
  return row;
}

/** Patients de l'unité, vus ou non pendant cette tournée, avec les prises en attente. */
async function patientsOf(tx: Tx | Db, round: RoundRow) {
  const stays = await wardStays(tx, round.ward);
  const ids = stays.map((s) => s.id);
  const seen = await tx.query<{ stay_id: string; at: Date }>(
    `select stay_id, max(recorded_at) as at from inpatient.progress_notes
      where round_id = $1 and stay_id = any($2::uuid[]) group by stay_id`,
    [round.id, ids],
  );
  const seenAt = new Map(seen.rows.map((r) => [r.stay_id, r.at.toISOString()]));
  const doses = await pendingDoses(tx, ids);
  return stays.map((s) => ({
    stayId: s.id,
    number: s.number,
    bedCode: s.bedCode,
    bedLabel: s.bedLabel,
    status: s.status,
    patient: s.patient,
    seenAt: seenAt.get(s.id) ?? null,
    activeTreatments: doses.get(s.id)?.active ?? 0,
    lateDoses: doses.get(s.id)?.waiting ?? 0,
  }));
}

export async function getRound(db: Db, ctx: RequestContext, id: string) {
  return withTransaction(db, async (tx) => {
    const res = await tx.query<RoundRow>("select * from inpatient.rounds where id = $1", [id]);
    const row = res.rows[0];
    if (!row) throw notFound("Tournée");
    await writeAudit(tx, ctx, {
      action: "inpatient.round-open",
      entityType: "round",
      entityId: id,
    });
    return { ...toRound(row), patients: await patientsOf(tx, row) };
  });
}

/** Fin de tournée : un patient non vu ne passe pas inaperçu, il faut écrire pourquoi. */
export async function finishRound(db: Db, ctx: RequestContext, id: string, note?: string) {
  return withTransaction(db, async (tx) => {
    const row = await lockRound(tx, id);
    const unseen = (await patientsOf(tx, row)).filter((p) => !p.seenAt);
    if (unseen.length > 0 && !note)
      throw new DomainError(
        "patients_not_seen",
        `${unseen.length} patient(s) sans note de tournée : écrivez pourquoi avant de terminer.`,
        409,
        { beds: unseen.map((p) => p.bedCode) },
      );
    return close(tx, ctx, row, "done", note ?? null);
  });
}

export async function cancelRound(db: Db, ctx: RequestContext, id: string, reason: string) {
  return withTransaction(db, async (tx) =>
    close(tx, ctx, await lockRound(tx, id), "cancelled", reason),
  );
}

async function close(
  tx: Tx,
  ctx: RequestContext,
  row: RoundRow,
  status: "done" | "cancelled",
  note: string | null,
) {
  const res = await tx.query<RoundRow>(
    `update inpatient.rounds set status = $2, closing_note = $3, closed_by = $4, closed_at = now()
      where id = $1 returning *`,
    [row.id, status, note, ctx.user.id],
  );
  if (status === "cancelled") await release(tx, "round", row.id);
  else await finishEngagement(tx, "round", row.id);
  await writeAudit(tx, ctx, {
    action: status === "done" ? "inpatient.round-finish" : "inpatient.round-cancel",
    entityType: "round",
    entityId: row.id,
  });
  return toRound(res.rows[0] as RoundRow);
}

/* ------------------------------------------------------------------ notes d'évolution */

interface NoteRow {
  id: string;
  round_id: string | null;
  text: string;
  observed_at: Date;
  recorded_at: Date;
  recorded_by: string;
  recorded_by_name: string | null;
  corrects: string | null;
  correction_reason: string | null;
  superseded: boolean;
}
const toNote = (r: NoteRow) => ({
  id: r.id,
  roundId: r.round_id,
  text: r.text,
  observedAt: r.observed_at.toISOString(),
  recordedAt: r.recorded_at.toISOString(),
  recordedBy: { id: r.recorded_by, name: r.recorded_by_name },
  corrects: r.corrects,
  correctionReason: r.correction_reason,
  superseded: r.superseded,
});

export async function listNotes(db: Db, ctx: RequestContext, stayId: string) {
  return withTransaction(db, async (tx) => {
    const stay = await stayRef(tx, stayId);
    const res = await tx.query<NoteRow>(
      `select n.*, exists (select 1 from inpatient.progress_notes c where c.corrects = n.id) as superseded
         from inpatient.progress_notes n where n.stay_id = $1
        order by n.observed_at desc, n.recorded_at desc limit 500`,
      [stayId],
    );
    await writeAudit(tx, ctx, {
      action: "inpatient.notes-read",
      entityType: "stay",
      entityId: stayId,
      patientId: stay.patientId,
    });
    return res.rows.map(toNote);
  });
}

export interface NoteInput {
  text: string;
  roundId?: string | undefined;
  corrects?: string | undefined;
  correctionReason?: string | undefined;
  /** Heure réelle d'une note écrite sur papier pendant une panne ; absente : maintenant. */
  observedAt?: Date | undefined;
}

export async function addNote(db: Db, ctx: RequestContext, stayId: string, input: NoteInput) {
  return withTransaction(db, (tx) => addNoteIn(tx, ctx, stayId, input));
}

/** Même chose dans la transaction de l'appelant (ressaisie après une panne). */
export async function addNoteIn(tx: Tx, ctx: RequestContext, stayId: string, input: NoteInput) {
  try {
    {
      const stay = await stayRef(tx, stayId);
      if (stay.status !== "admitted" && stay.status !== "discharge_pending")
        throw new DomainError("stay_not_admitted", "Ce patient n'est pas hospitalisé.", 409);
      if (input.roundId) {
        const round = await lockRound(tx, input.roundId);
        if (!(await wardStays(tx, round.ward)).some((s) => s.id === stayId))
          throw new DomainError("not_in_round", "Ce patient n'est pas dans cette unité.", 400);
      }
      let observedAt = input.observedAt ?? new Date();
      if (observedAt.getTime() > Date.now() + 5 * 60_000)
        throw new DomainError("observed_in_future", "L'heure de la note est dans le futur.", 400);
      if (input.observedAt && stay.admittedAt && observedAt < stay.admittedAt)
        throw new DomainError(
          "observed_before_stay",
          "L'heure de la note précède l'entrée au lit.",
          400,
        );
      if (input.corrects) {
        const old = await tx.query<{ observed_at: Date }>(
          "select observed_at from inpatient.progress_notes where id = $1 and stay_id = $2",
          [input.corrects, stayId],
        );
        if (!old.rows[0]) throw notFound("Note");
        observedAt = old.rows[0].observed_at;
      }
      const res = await tx.query<NoteRow>(
        `insert into inpatient.progress_notes
           (stay_id, patient_id, round_id, text, observed_at, recorded_by, recorded_by_name, corrects, correction_reason)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning *, false as superseded`,
        [
          stayId,
          stay.patientId,
          input.roundId ?? null,
          input.text,
          observedAt,
          ctx.user.id,
          ctx.user.name,
          input.corrects ?? null,
          input.correctionReason ?? null,
        ],
      );
      const row = res.rows[0] as NoteRow;
      await writeAudit(tx, ctx, {
        action: input.corrects ? "inpatient.note-correct" : "inpatient.note",
        entityType: "stay",
        entityId: stayId,
        patientId: stay.patientId,
        detail: { noteId: row.id, roundId: row.round_id },
      });
      return toNote(row);
    }
  } catch (error) {
    if ((error as { constraint?: string }).constraint === "progress_notes_corrects_key")
      throw new DomainError("already_corrected", "Cette note a déjà été corrigée.", 409);
    throw error;
  }
}
