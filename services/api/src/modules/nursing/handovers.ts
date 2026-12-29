import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { stayRef } from "../hospitalization/service.ts";

/** Relève entre équipes : écrite par la personne qui part, reçue par une autre. Ajout seul, comme tout le dossier de soins. */
interface Row {
  id: string;
  stay_id: string;
  patient_id: string;
  situation: string;
  watch: string | null;
  todo: string | null;
  given_at: Date;
  given_by: string;
  given_by_name: string | null;
  corrects: string | null;
  correction_reason: string | null;
  superseded: boolean;
  received_at: Date | null;
  received_by: string | null;
  received_by_name: string | null;
}
const toHandover = (r: Row) => ({
  id: r.id,
  situation: r.situation,
  watch: r.watch,
  todo: r.todo,
  givenAt: r.given_at.toISOString(),
  givenBy: { id: r.given_by, name: r.given_by_name },
  corrects: r.corrects,
  correctionReason: r.correction_reason,
  superseded: r.superseded,
  received: r.received_at
    ? { at: r.received_at.toISOString(), by: { id: r.received_by, name: r.received_by_name } }
    : null,
});
export type Handover = ReturnType<typeof toHandover>;

const rowsOf = async (tx: Tx | Db, column: "stay_id" | "id", value: string): Promise<Row[]> =>
  (
    await tx.query<Row>(
      `select h.*, exists (select 1 from nursing.handovers c where c.corrects = h.id) as superseded,
              r.received_at, r.received_by, r.received_by_name
         from nursing.handovers h left join nursing.handover_receipts r on r.handover_id = h.id
        where h.${column} = $1 order by h.given_at desc limit 200`,
      [value],
    )
  ).rows;

/** Écrire, corriger et recevoir passent l'un après l'autre : on ne reçoit pas un texte en train d'être remplacé. */
const lock = (tx: Tx, stayId: string): Promise<unknown> =>
  tx.query("select pg_advisory_xact_lock(hashtext($1))", [`icu-handover:${stayId}`]);

export async function listHandovers(
  db: Db,
  ctx: RequestContext,
  stayId: string,
): Promise<Handover[]> {
  return withTransaction(db, async (tx) => {
    const stay = await stayRef(tx, stayId);
    const rows = await rowsOf(tx, "stay_id", stayId);
    await writeAudit(tx, ctx, {
      action: "nursing.handover-read",
      entityType: "stay",
      entityId: stayId,
      patientId: stay.patientId,
    });
    return rows.map(toHandover);
  });
}

export async function giveHandover(
  db: Db,
  ctx: RequestContext,
  stayId: string,
  input: {
    situation: string;
    watch?: string | undefined;
    todo?: string | undefined;
    corrects?: string | undefined;
    correctionReason?: string | undefined;
  },
): Promise<Handover> {
  return withTransaction(db, async (tx) => {
    const stay = await stayRef(tx, stayId);
    if (stay.status !== "admitted" && stay.status !== "discharge_pending")
      throw new DomainError("stay_not_admitted", "Ce patient n'est pas hospitalisé.", 409);
    await lock(tx, stayId);
    if (input.corrects) {
      const old = (await rowsOf(tx, "id", input.corrects))[0];
      if (!old || old.stay_id !== stayId) throw notFound("Relève");
      if (old.superseded)
        throw new DomainError("already_corrected", "Cette relève a déjà été corrigée.", 409);
    }
    const res = await tx.query<{ id: string }>(
      `insert into nursing.handovers
         (stay_id, patient_id, situation, watch, todo, given_by, given_by_name, corrects, correction_reason)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
      [
        stayId,
        stay.patientId,
        input.situation,
        input.watch ?? null,
        input.todo ?? null,
        ctx.user.id,
        ctx.user.name,
        input.corrects ?? null,
        input.correctionReason ?? null,
      ],
    );
    const id = (res.rows[0] as { id: string }).id;
    await writeAudit(tx, ctx, {
      action: input.corrects ? "nursing.handover-correct" : "nursing.handover-give",
      entityType: "stay",
      entityId: stayId,
      patientId: stay.patientId,
      detail: { handoverId: id },
    });
    return toHandover((await rowsOf(tx, "id", id))[0] as Row);
  });
}

export async function receiveHandover(db: Db, ctx: RequestContext, id: string): Promise<Handover> {
  return withTransaction(db, async (tx) => {
    const found = (await rowsOf(tx, "id", id))[0];
    if (!found) throw notFound("Relève");
    await lock(tx, found.stay_id);
    const row = (await rowsOf(tx, "id", id))[0] as Row;
    if (row.superseded)
      throw new DomainError(
        "handover_replaced",
        "Cette relève a été corrigée : lisez et recevez la nouvelle.",
        409,
      );
    if (row.received_at)
      throw new DomainError("already_received", "Cette relève est déjà reçue.", 409);
    if (row.given_by === ctx.user.id)
      throw new DomainError(
        "same_person",
        "La relève se reçoit par une autre personne que celle qui l'a écrite.",
        409,
      );
    await tx.query(
      "insert into nursing.handover_receipts (handover_id, received_by, received_by_name) values ($1, $2, $3)",
      [id, ctx.user.id, ctx.user.name],
    );
    await writeAudit(tx, ctx, {
      action: "nursing.handover-receive",
      entityType: "stay",
      entityId: row.stay_id,
      patientId: row.patient_id,
      detail: { handoverId: id },
    });
    return toHandover((await rowsOf(tx, "id", id))[0] as Row);
  });
}
