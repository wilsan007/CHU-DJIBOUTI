import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { can } from "../../auth/permissions.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { findDocument } from "../billing/service.ts";
import { admitToBedIn, stayRef } from "../hospitalization/service.ts";
import { addNoteIn } from "../inpatient/rounds.ts";
import { administerIn, orderStay, prescribeIn } from "../inpatient/treatments.ts";
import { addRecordIn } from "../nursing/service.ts";
import { findOrder } from "../orders/service.ts";
import type { EntryInput, Kind } from "./schemas.ts";
import {
  FORM_KINDS,
  mayEnter,
  mayUseForm,
  openOutage,
  toEntry,
  type EntryRow,
  type SheetForm,
} from "./service.ts";

/**
 * Ressaisie après une panne. Un soin est enregistré par le module concerné, dans la même transaction que l'origine papier :
 * ses contrôles (droits, alertes, dose prévue, lit libre, valeur impossible) s'appliquent tous. Une admission, une demande ou un
 * paiement se fait dans l'écran habituel : la fiche est d'abord prise par une personne, puis reliée au numéro obtenu.
 */

const forbidden = (): DomainError =>
  new DomainError("forbidden", "Vous n'avez pas le droit de ressaisir cette ligne.", 403);

/** Verrou de la fiche, puis contrôle de la ligne. Deux personnes avec la même fiche : la seconde sait qui l'a déjà fait. */
async function requireFreeLine(
  tx: Tx,
  ctx: RequestContext,
  sheet: string,
  line: number,
  kind: Kind,
  stayId: string | null,
): Promise<void> {
  await tx.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`downtime:${sheet}`]);
  const found = await tx.query<{ form: SheetForm; stay_id: string | null }>(
    "select form, stay_id from downtime.sheets where number = $1",
    [sheet],
  );
  const known = found.rows[0];
  if (!known && !sheet.startsWith("M-")) throw notFound("Fiche");
  if (kind === "void") {
    if (known ? !mayUseForm(ctx, known.form) : !can(ctx.user.roles, "downtime:use"))
      throw forbidden();
  } else if (known && !FORM_KINDS[known.form].includes(kind))
    throw new DomainError("sheet_wrong_form", "Cette fiche ne sert pas à cette saisie.", 400);
  if (known?.stay_id && stayId && known.stay_id !== stayId)
    throw new DomainError("sheet_other_patient", "Cette fiche est celle d'un autre patient.", 409);
  const used = await tx.query<EntryRow>(
    "select * from downtime.entries where sheet_number = $1 and status <> 'abandoned' order by line",
    [sheet],
  );
  if (used.rows.some((e) => e.kind === "void"))
    throw new DomainError("sheet_void", "Cette fiche a été annulée.", 409);
  const twin = kind === "void" ? used.rows[0] : used.rows.find((e) => e.line === line);
  if (twin)
    throw new DomainError(
      "line_already_entered",
      twin.status === "started"
        ? `${twin.recorded_by_name ?? "Une autre personne"} a déjà commencé la ligne ${twin.line} de cette fiche.`
        : `La ligne ${twin.line} de cette fiche est déjà ressaisie, par ${twin.recorded_by_name ?? "une autre personne"}.`,
      409,
      { line: twin.line, status: twin.status },
    );
}

interface Made {
  type: string;
  id: string;
  reference: string | null;
}
/** Enregistre le soin dans son module, à l'heure réelle écrite sur la fiche. */
async function perform(
  tx: Tx,
  ctx: RequestContext,
  input: Extract<EntryInput, { stayId: string }>,
): Promise<Made> {
  const at = new Date(input.occurredAt);
  switch (input.kind) {
    case "record": {
      const r = await addRecordIn(tx, ctx, input.stayId, {
        ...input.record,
        observedAt: input.occurredAt,
      });
      return { type: "nursing_record", id: r.id, reference: null };
    }
    case "administration": {
      if ((await orderStay(tx, input.orderId)) !== input.stayId)
        throw new DomainError(
          "order_other_patient",
          "Cette prescription est celle d'un autre séjour.",
          409,
        );
      const a = await administerIn(tx, ctx, input.orderId, {
        scheduledFor: input.scheduledFor,
        outcome: input.outcome,
        doseGiven: input.doseGiven,
        reason: input.reason,
        givenAt: input.occurredAt,
      });
      return { type: "administration", id: a.id, reference: null };
    }
    case "prescription": {
      // Le début est l'heure réelle de la prescription : les prises données ensuite sur papier sont alors prévues.
      const o = await prescribeIn(tx, ctx, input.stayId, {
        ...input.treatment,
        startsAt: input.occurredAt,
      });
      return { type: "treatment_order", id: o.id, reference: null };
    }
    case "note": {
      const n = await addNoteIn(tx, ctx, input.stayId, { text: input.text, observedAt: at });
      return { type: "progress_note", id: n.id, reference: null };
    }
    case "bed": {
      const s = await admitToBedIn(tx, ctx, input.stayId, input.bedCode, at);
      return { type: "stay", id: s.id, reference: s.number };
    }
  }
}

export async function enter(db: Db, ctx: RequestContext, input: EntryInput) {
  if (input.kind !== "void" && !mayEnter(ctx, input.kind)) throw forbidden();
  return withTransaction(db, async (tx) => {
    const outage = await openOutage(tx, input.outageId);
    const isVoid = input.kind === "void";
    const at = isVoid ? outage.started_at : new Date(input.occurredAt);
    if (at < outage.started_at || at > outage.ended_at)
      throw new DomainError(
        "outside_outage",
        "Cette heure n'est pas dans la panne déclarée : vérifiez l'heure, ou corrigez les heures de la panne.",
        400,
      );
    const stayId = "stayId" in input ? input.stayId : null;
    const line = isVoid ? 1 : input.line;
    await requireFreeLine(tx, ctx, input.sheet, line, input.kind, stayId);
    const made = "stayId" in input ? await perform(tx, ctx, input) : null;
    const patientId = stayId ? (await stayRef(tx, stayId)).patientId : null;
    const status = made || isVoid ? "done" : "started";
    const res = await tx.query<EntryRow>(
      `insert into downtime.entries (outage_id, sheet_number, line, kind, status, occurred_at, paper_amount, entity_type,
         entity_id, reference, stay_id, patient_id, note, recorded_by, recorded_by_name, finished_at, finished_by, finished_by_name)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
         case when $5 = 'started' then null else now() end, case when $5 = 'started' then null else $14 end,
         case when $5 = 'started' then null else $15 end)
       returning *`,
      [
        input.outageId,
        input.sheet,
        line,
        input.kind,
        status,
        at,
        input.kind === "payment" ? input.amount : null,
        made?.type ?? null,
        made?.id ?? null,
        made?.reference ?? null,
        stayId,
        patientId,
        isVoid ? input.reason : null,
        ctx.user.id,
        ctx.user.name,
      ],
    );
    const row = res.rows[0] as EntryRow;
    await writeAudit(tx, ctx, {
      action: isVoid ? "downtime.void" : made ? "downtime.enter" : "downtime.take",
      entityType: "downtime_entry",
      entityId: row.id,
      patientId,
      detail: {
        outageId: row.outage_id,
        sheet: row.sheet_number,
        line,
        kind: row.kind,
        occurredAt: at.toISOString(),
        ...(made ? { made: { type: made.type, id: made.id } } : {}),
      },
    });
    return toEntry(row);
  });
}

/** Fiche commencée, verrouillée : seule la personne qui l'a prise (ou celle qui suit les pannes) y touche. */
async function lockStarted(tx: Tx, ctx: RequestContext, id: string): Promise<EntryRow> {
  const res = await tx.query<EntryRow>("select * from downtime.entries where id = $1 for update", [
    id,
  ]);
  const row = res.rows[0];
  if (!row) throw notFound("Ressaisie");
  if (row.recorded_by !== ctx.user.id && !can(ctx.user.roles, "downtime:manage"))
    throw new DomainError("forbidden", "Cette fiche a été commencée par une autre personne.", 403);
  if (row.status !== "started")
    throw new DomainError("entry_finished", "Cette fiche est déjà terminée ou libérée.", 409);
  return row;
}

async function find(tx: Tx, kind: Kind, reference: string) {
  if (kind === "order") {
    const o = await findOrder(tx, reference);
    return o && { ...o, type: "service_order", amount: null };
  }
  const d = await findDocument(tx, kind === "payment" ? "receipt" : "admission", reference);
  return d && { ...d, type: kind === "payment" ? "payment" : "invoice" };
}

/** Relie la fiche à ce qui vient d'être fait dans l'écran habituel. Un même numéro ne sert qu'à une fiche. */
export async function link(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: { reference: string; note?: string | undefined },
) {
  try {
    return await withTransaction(db, async (tx) => {
      const row = await lockStarted(tx, ctx, id);
      const outage = await openOutage(tx, row.outage_id);
      const target = await find(tx, row.kind, input.reference);
      if (!target)
        throw new DomainError(
          "unknown_reference",
          "Aucun enregistrement ne porte ce numéro : relisez-le.",
          404,
        );
      if (target.at < outage.started_at)
        throw new DomainError(
          "reference_too_old",
          "Cet enregistrement a été fait avant la panne : ce n'est pas celui de cette fiche.",
          409,
        );
      if (
        target.amount !== null &&
        row.paper_amount !== null &&
        target.amount !== row.paper_amount &&
        !input.note
      )
        throw new DomainError(
          "amount_differs",
          `Le reçu papier porte ${row.paper_amount} FDJ et le système ${target.amount} FDJ : corrigez, ou expliquez l'écart.`,
          409,
          { paper: row.paper_amount, system: target.amount },
        );
      const res = await tx.query<EntryRow>(
        `update downtime.entries set status = 'done', entity_type = $2, entity_id = $3, reference = $4, patient_id = $5,
           note = $6, finished_at = now(), finished_by = $7, finished_by_name = $8 where id = $1 returning *`,
        [
          id,
          target.type,
          target.id,
          input.reference,
          target.patientId,
          input.note ?? null,
          ctx.user.id,
          ctx.user.name,
        ],
      );
      await writeAudit(tx, ctx, {
        action: "downtime.link",
        entityType: "downtime_entry",
        entityId: id,
        patientId: target.patientId,
        detail: { sheet: row.sheet_number, kind: row.kind, reference: input.reference },
      });
      return toEntry(res.rows[0] as EntryRow);
    });
  } catch (error) {
    if ((error as { constraint?: string }).constraint === "entries_entity_idx")
      throw new DomainError("reference_used", "Ce numéro est déjà relié à une autre fiche.", 409);
    throw error;
  }
}

/** Rend une fiche prise par erreur : une autre personne peut alors la ressaisir. */
export async function abandon(db: Db, ctx: RequestContext, id: string, reason: string) {
  return withTransaction(db, async (tx) => {
    const row = await lockStarted(tx, ctx, id);
    await openOutage(tx, row.outage_id);
    const res = await tx.query<EntryRow>(
      `update downtime.entries set status = 'abandoned', note = $2, finished_at = now(), finished_by = $3, finished_by_name = $4
        where id = $1 returning *`,
      [id, reason, ctx.user.id, ctx.user.name],
    );
    await writeAudit(tx, ctx, {
      action: "downtime.release",
      entityType: "downtime_entry",
      entityId: id,
      detail: { sheet: row.sheet_number, kind: row.kind },
    });
    return toEntry(res.rows[0] as EntryRow);
  });
}
