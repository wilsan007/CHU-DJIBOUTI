import { writeAudit, writeAudits, type RequestContext } from "../../audit/audit.ts";
import { can, type Permission } from "../../auth/permissions.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { activeAllergiesOf } from "../clinical/service.ts";
import { requireWard, stayRef, wardStays } from "../hospitalization/service.ts";
import { birthText, patientSummaries, relatedPatientIdsOf } from "../identity/interface.ts";
import { paperTreatments } from "../inpatient/treatments.ts";
import { lastVitals } from "../nursing/service.ts";
import { activeOrdersOf } from "../orders/service.ts";
import { renderBlanks, renderWard, type BlankForm, type WardSheet } from "./forms.ts";
import type { Kind } from "./schemas.ts";

/**
 * Fiches papier de secours et pannes déclarées (P6-08). Ce module lit les dossiers par l'interface des autres modules et ne
 * garde que l'origine papier d'une saisie, jamais son contenu médical.
 */

/** Prises écrites d'avance sur les fiches d'une unité : une journée. Durée d'organisation, à confirmer par le CHU (Q51). */
export const WINDOW_HOURS = 24;

/** Ressaisir demande le même droit que faire l'acte en temps normal. */
export const KIND_PERMISSION: Record<Exclude<Kind, "void">, Permission> = {
  record: "clinical:write",
  administration: "inpatient:administer",
  prescription: "inpatient:prescribe",
  note: "inpatient:prescribe",
  bed: "stay:admit",
  admission: "billing:admit",
  order: "order:place",
  payment: "billing:pay",
};
export type SheetForm = "ward" | BlankForm;
/** Ce qui peut se trouver sur chaque fiche. */
export const FORM_KINDS: Record<SheetForm, readonly Kind[]> = {
  ward: ["record", "administration", "prescription", "note"],
  record: ["record", "administration", "prescription", "note"],
  admission: ["admission", "bed"],
  order: ["order"],
  receipt: ["payment"],
};
const manages = (ctx: RequestContext): boolean => can(ctx.user.roles, "downtime:manage");
export const mayEnter = (ctx: RequestContext, kind: Kind): boolean =>
  kind !== "void" && can(ctx.user.roles, KIND_PERMISSION[kind]);
/** Une fiche se prépare ou s'annule par ceux qui la ressaisiront, ou par la personne qui suit les pannes. */
export const mayUseForm = (ctx: RequestContext, form: SheetForm): boolean =>
  manages(ctx) || FORM_KINDS[form].some((k) => mayEnter(ctx, k));

/* ------------------------------------------------------------------ impression */

async function takeNumbers(
  tx: Tx,
  counter: "sheet" | "receipt",
  prefix: string,
  count: number,
): Promise<string[]> {
  const res = await tx.query<{ value: string }>(
    "update downtime.counters set value = value + $2 where name = $1 returning value",
    [counter, count],
  );
  const last = Number((res.rows[0] as { value: string }).value);
  return Array.from(
    { length: count },
    (_, i) => `${prefix}-${String(last - count + 1 + i).padStart(6, "0")}`,
  );
}

/** Fiches vierges numérotées : à préparer tant que le serveur répond, pour servir quand il ne répond plus. */
export async function printBlanks(
  db: Db,
  ctx: RequestContext,
  form: BlankForm,
  count: number,
): Promise<{ html: string; numbers: string[] }> {
  if (!mayUseForm(ctx, form))
    throw new DomainError("forbidden", "Cette fiche ne concerne pas votre travail.", 403);
  return withTransaction(db, async (tx) => {
    const numbers =
      form === "receipt"
        ? await takeNumbers(tx, "receipt", "RP", count)
        : await takeNumbers(tx, "sheet", "FS", count);
    await tx.query(
      `insert into downtime.sheets (number, form, printed_by, printed_by_name)
       select n, $2, $3, $4 from unnest($1::text[]) as n`,
      [numbers, form, ctx.user.id, ctx.user.name],
    );
    await writeAudit(tx, ctx, {
      action: "downtime.blank-print",
      entityType: "downtime_sheet",
      entityId: numbers[0] ?? null,
      detail: { form, count, from: numbers[0], to: numbers.at(-1) },
    });
    return { html: renderBlanks(form, numbers), numbers };
  });
}

/** Fiches préremplies de l'unité : une page de garde et une fiche numérotée par patient au lit. */
export async function printWard(
  db: Db,
  ctx: RequestContext,
  ward: string,
): Promise<{ html: string; numbers: string[]; printedAt: string; until: string }> {
  return withTransaction(db, async (tx) => {
    await requireWard(tx, ward);
    const at = new Date();
    const until = new Date(at.getTime() + WINDOW_HOURS * 3_600_000);
    const stays = await wardStays(tx, ward);
    if (stays.length === 0)
      throw new DomainError("ward_empty", "Aucun patient au lit dans cette unité.", 409);
    const stayIds = stays.map((s) => s.id);
    // Un dossier fusionné garde ses allergies et ses demandes : on lit tous les dossiers de la même personne.
    const related = await relatedPatientIdsOf(
      tx,
      stays.map((s) => s.patientId),
    );
    const everyone = [...new Set([...related.values()].flat())];
    const allergies = await activeAllergiesOf(
      tx,
      stays.map((s) => s.patientId),
    );
    const orders = await activeOrdersOf(tx, everyone);
    const treatments = await paperTreatments(tx, stayIds, at, until);
    const vitals = await lastVitals(tx, stayIds);
    const numbers = await takeNumbers(tx, "sheet", "FS", stays.length);
    const sheets = stays.map((s, i): WardSheet => {
      const same = related.get(s.patientId) ?? [s.patientId];
      const plan = treatments.get(s.id);
      return {
        number: numbers[i] as string,
        stayNumber: s.number,
        bed: s.bedCode ?? "",
        patient: s.patient?.name ?? "—",
        identifier: s.patient?.identifier ?? "",
        birth: s.patient ? birthText(s.patient) : "",
        sex: s.patient?.sex ?? null,
        allergies: allergies.get(s.patientId) ?? [],
        vitals: vitals.get(s.id) ?? [],
        doses: plan?.doses ?? [],
        asNeeded: plan?.asNeeded ?? [],
        orders: same.flatMap((id) => orders.get(id) ?? []),
      };
    });
    await tx.query(
      `insert into downtime.sheets (number, form, ward, stay_id, patient_id, printed_by, printed_by_name, printed_at)
       select n, 'ward', $4, s, p, $5, $6, $7 from unnest($1::text[], $2::uuid[], $3::uuid[]) as x (n, s, p)`,
      [numbers, stayIds, stays.map((s) => s.patientId), ward, ctx.user.id, ctx.user.name, at],
    );
    // Une ligne par patient : « qui a vu ce dossier » trouve aussi les copies sur papier.
    await writeAudits(
      tx,
      ctx,
      stays.map((s, i) => ({
        action: "downtime.ward-print",
        entityType: "stay",
        entityId: s.id,
        patientId: s.patientId,
        detail: { sheet: numbers[i], ward },
      })),
    );
    return {
      html: renderWard({ ward, at, until, by: ctx.user.name, sheets }),
      numbers,
      printedAt: at.toISOString(),
      until: until.toISOString(),
    };
  });
}

/** Dernière impression de chaque unité : une unité oubliée se voit. */
export async function lastPrints(db: Db) {
  const res = await db.query<{
    ward: string;
    printed_at: Date;
    printed_by_name: string | null;
  }>(
    `select distinct on (ward) ward, printed_at, printed_by_name from downtime.sheets
      where ward is not null order by ward, printed_at desc`,
  );
  return res.rows.map((r) => ({
    ward: r.ward,
    printedAt: r.printed_at.toISOString(),
    by: r.printed_by_name,
  }));
}

/* ------------------------------------------------------------------ pannes */

interface OutageRow {
  id: string;
  started_at: Date;
  ended_at: Date;
  note: string | null;
  declared_by_name: string | null;
  declared_at: Date;
  closed_at: Date | null;
  closed_by_name: string | null;
  closing_note: string | null;
}
const toOutage = (r: OutageRow) => ({
  id: r.id,
  startedAt: r.started_at.toISOString(),
  endedAt: r.ended_at.toISOString(),
  note: r.note,
  declaredBy: r.declared_by_name,
  declaredAt: r.declared_at.toISOString(),
  closedAt: r.closed_at?.toISOString() ?? null,
  closedBy: r.closed_by_name,
  closingNote: r.closing_note,
});

const overlapping = (error: unknown): unknown =>
  (error as { constraint?: string }).constraint === "outages_no_overlap"
    ? new DomainError(
        "outage_overlaps",
        "Une panne est déjà déclarée à ces heures : utilisez-la, ou corrigez ses heures.",
        409,
      )
    : error;

/** Deux déclarations au même instant se suivent : la seconde reçoit « déjà déclarée », jamais un interblocage de la base. */
const lockOutages = (tx: Tx) =>
  tx.query("select pg_advisory_xact_lock(hashtextextended('downtime:outages', 0))");

export async function listOutages(db: Db) {
  const res = await db.query<OutageRow>(
    "select * from downtime.outages order by started_at desc limit 100",
  );
  return res.rows.map(toOutage);
}

export async function declareOutage(
  db: Db,
  ctx: RequestContext,
  input: { startedAt: string; endedAt: string; note?: string | undefined },
) {
  try {
    return await withTransaction(db, async (tx) => {
      await lockOutages(tx);
      const res = await tx.query<OutageRow>(
        `insert into downtime.outages (started_at, ended_at, note, declared_by, declared_by_name)
         values ($1, $2, $3, $4, $5) returning *`,
        [input.startedAt, input.endedAt, input.note ?? null, ctx.user.id, ctx.user.name],
      );
      const row = res.rows[0] as OutageRow;
      await writeAudit(tx, ctx, {
        action: "downtime.declare",
        entityType: "outage",
        entityId: row.id,
        detail: { startedAt: input.startedAt, endedAt: input.endedAt },
      });
      return toOutage(row);
    });
  } catch (error) {
    throw overlapping(error);
  }
}

/** Panne encore ouverte. `update` : seule à la modifier ; sinon les ressaisies avancent ensemble et la clôture attend. */
export async function openOutage(tx: Tx, id: string, update = false): Promise<OutageRow> {
  const res = await tx.query<OutageRow>(
    `select * from downtime.outages where id = $1 for ${update ? "update" : "share"}`,
    [id],
  );
  const row = res.rows[0];
  if (!row) throw notFound("Panne");
  if (row.closed_at)
    throw new DomainError(
      "outage_closed",
      "La ressaisie de cette panne est terminée. Demandez à l'administrateur de la rouvrir.",
      409,
    );
  return row;
}

/** Heures mal déclarées : elles se corrigent, sans laisser une saisie déjà faite en dehors de la panne. */
export async function changeTimes(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: { startedAt: string; endedAt: string },
) {
  try {
    return await withTransaction(db, async (tx) => {
      await lockOutages(tx);
      const before = await openOutage(tx, id, true);
      const outside = await tx.query(
        `select 1 from downtime.entries where outage_id = $1 and status <> 'abandoned' and kind <> 'void'
           and (occurred_at < $2 or occurred_at > $3) limit 1`,
        [id, input.startedAt, input.endedAt],
      );
      if (outside.rowCount)
        throw new DomainError(
          "entries_outside",
          "Des saisies déjà faites sortiraient de ces heures.",
          409,
        );
      const res = await tx.query<OutageRow>(
        "update downtime.outages set started_at = $2, ended_at = $3 where id = $1 returning *",
        [id, input.startedAt, input.endedAt],
      );
      await writeAudit(tx, ctx, {
        action: "downtime.times",
        entityType: "outage",
        entityId: id,
        detail: {
          before: [before.started_at.toISOString(), before.ended_at.toISOString()],
          after: [input.startedAt, input.endedAt],
        },
      });
      return toOutage(res.rows[0] as OutageRow);
    });
  } catch (error) {
    throw overlapping(error);
  }
}

/**
 * Reçus provisoires manquants : numéros imprimés, entre le premier et le dernier utilisés pendant cette panne, que personne
 * n'a ressaisis ni annulés. De l'argent peut être derrière chacun.
 */
async function missingReceipts(tx: Tx | Db, outageId: string): Promise<string[]> {
  const res = await tx.query<{ number: string }>(
    `with used as (
       select min(sheet_number) as low, max(sheet_number) as high from downtime.entries
        where outage_id = $1 and status <> 'abandoned' and sheet_number like 'RP-%')
     select s.number from downtime.sheets s, used
      where s.form = 'receipt' and s.number > used.low and s.number < used.high
        and not exists (select 1 from downtime.entries e where e.sheet_number = s.number and e.status <> 'abandoned')
      order by s.number limit 200`,
    [outageId],
  );
  return res.rows.map((r) => r.number);
}

export async function closeOutage(db: Db, ctx: RequestContext, id: string, note?: string) {
  return withTransaction(db, async (tx) => {
    await openOutage(tx, id, true);
    const started = await tx.query<{ sheet_number: string }>(
      "select sheet_number from downtime.entries where outage_id = $1 and status = 'started' order by sheet_number",
      [id],
    );
    if (started.rowCount)
      throw new DomainError(
        "entries_open",
        `${started.rowCount} fiche(s) commencée(s) : terminez-les ou libérez-les avant de clore.`,
        409,
        { sheets: started.rows.map((r) => r.sheet_number) },
      );
    const missing = await missingReceipts(tx, id);
    if (missing.length > 0 && !note)
      throw new DomainError(
        "receipts_missing",
        `Reçus provisoires ni ressaisis ni annulés : ${missing.join(", ")}. Cherchez-les, ou expliquez.`,
        409,
        { sheets: missing },
      );
    const res = await tx.query<OutageRow>(
      `update downtime.outages set closed_at = now(), closed_by = $2, closed_by_name = $3, closing_note = $4
        where id = $1 returning *`,
      [id, ctx.user.id, ctx.user.name, note ?? null],
    );
    await writeAudit(tx, ctx, {
      action: "downtime.close",
      entityType: "outage",
      entityId: id,
      detail: { missingReceipts: missing },
    });
    return toOutage(res.rows[0] as OutageRow);
  });
}

/** Une fiche retrouvée après la clôture : la ressaisie reprend, avec un motif gardé dans l'audit. */
export async function reopenOutage(db: Db, ctx: RequestContext, id: string, reason: string) {
  return withTransaction(db, async (tx) => {
    const res = await tx.query<OutageRow>(
      `update downtime.outages set closed_at = null, closed_by = null, closed_by_name = null
        where id = $1 and closed_at is not null returning *`,
      [id],
    );
    const row = res.rows[0];
    if (!row) {
      const known = await tx.query("select 1 from downtime.outages where id = $1", [id]);
      if (!known.rowCount) throw notFound("Panne");
      throw new DomainError("outage_open", "La ressaisie de cette panne est déjà ouverte.", 409);
    }
    await writeAudit(tx, ctx, {
      action: "downtime.reopen",
      entityType: "outage",
      entityId: id,
      detail: { reason },
    });
    return toOutage(row);
  });
}

/* ------------------------------------------------------------------ lectures */

interface EntryRow {
  id: string;
  outage_id: string;
  sheet_number: string;
  line: number;
  kind: Kind;
  status: "started" | "done" | "abandoned";
  occurred_at: Date;
  paper_amount: number | null;
  entity_type: string | null;
  entity_id: string | null;
  reference: string | null;
  stay_id: string | null;
  patient_id: string | null;
  note: string | null;
  recorded_by: string;
  recorded_by_name: string | null;
  recorded_at: Date;
}
export const toEntry = (r: EntryRow) => ({
  id: r.id,
  outageId: r.outage_id,
  sheet: r.sheet_number,
  line: r.line,
  kind: r.kind,
  status: r.status,
  occurredAt: r.occurred_at.toISOString(),
  amount: r.paper_amount,
  reference: r.reference,
  note: r.note,
  recordedBy: { id: r.recorded_by, name: r.recorded_by_name },
  recordedAt: r.recorded_at.toISOString(),
});
export type { EntryRow };

/** Une panne et ses ressaisies. Chacun voit celles qu'il pourrait faire ; la personne qui suit les pannes les voit toutes. */
export async function getOutage(db: Db, ctx: RequestContext, id: string) {
  const found = await db.query<OutageRow>("select * from downtime.outages where id = $1", [id]);
  const row = found.rows[0];
  if (!row) throw notFound("Panne");
  const res = await db.query<EntryRow>(
    "select * from downtime.entries where outage_id = $1 order by recorded_at desc limit 1000",
    [id],
  );
  const visible = res.rows.filter(
    (e) => manages(ctx) || e.recorded_by === ctx.user.id || mayEnter(ctx, e.kind),
  );
  const people = await patientSummaries(
    db,
    visible.flatMap((e) => (e.patient_id ? [e.patient_id] : [])),
  );
  const cash = manages(ctx) || can(ctx.user.roles, "billing:pay");
  return {
    ...toOutage(row),
    entries: visible.map((e) => {
      const p = e.patient_id ? people.get(e.patient_id) : undefined;
      return { ...toEntry(e), patient: p ? { name: p.name, identifier: p.identifier } : null };
    }),
    missingReceipts: cash ? await missingReceipts(db, id) : [],
  };
}

/** Fiche retrouvée par son numéro, et ses lignes déjà ressaisies : à lire avant de ressaisir. */
export async function getSheet(db: Db, ctx: RequestContext, number: string) {
  const res = await db.query<{
    number: string;
    form: SheetForm;
    ward: string | null;
    stay_id: string | null;
    printed_at: Date;
  }>("select number, form, ward, stay_id, printed_at from downtime.sheets where number = $1", [
    number,
  ]);
  const sheet = res.rows[0] ?? null;
  if (!sheet && !number.startsWith("M-")) throw notFound("Fiche");
  if (sheet && !mayUseForm(ctx, sheet.form))
    throw new DomainError("forbidden", "Cette fiche ne concerne pas votre travail.", 403);
  const used = await db.query<EntryRow>(
    "select * from downtime.entries where sheet_number = $1 and status <> 'abandoned' order by line",
    [number],
  );
  const stay =
    sheet?.stay_id && can(ctx.user.roles, "stay:read") ? await stayRef(db, sheet.stay_id) : null;
  const person = stay ? (await patientSummaries(db, [stay.patientId])).get(stay.patientId) : null;
  return {
    number,
    form: sheet?.form ?? null,
    kinds: (sheet ? FORM_KINDS[sheet.form] : (Object.keys(KIND_PERMISSION) as Kind[])).filter((k) =>
      mayEnter(ctx, k),
    ),
    printedAt: sheet?.printed_at.toISOString() ?? null,
    stay: stay
      ? {
          id: stay.id,
          number: stay.number,
          bedCode: stay.bedCode,
          patient: person ? { name: person.name, identifier: person.identifier } : null,
        }
      : null,
    lines: used.rows.map((e) => ({
      line: e.line,
      kind: e.kind,
      status: e.status,
      by: e.recorded_by_name,
      at: e.recorded_at.toISOString(),
    })),
  };
}

/** Soins de ce séjour ressaisis après une panne : la feuille de soins le dit à côté de chacun. */
export async function stayMarks(db: Db, stayId: string) {
  const res = await db.query<EntryRow>(
    "select * from downtime.entries where stay_id = $1 and status = 'done' and entity_id is not null",
    [stayId],
  );
  return res.rows.map((e) => ({
    entityId: e.entity_id,
    kind: e.kind,
    sheet: e.sheet_number,
    line: e.line,
    occurredAt: e.occurred_at.toISOString(),
    recordedAt: e.recorded_at.toISOString(),
  }));
}
