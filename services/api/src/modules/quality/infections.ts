import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { localDate } from "../../common/time.ts";
import { DomainError, notFound } from "../../errors.ts";
import { stayPlaces, stayRef } from "../hospitalization/service.ts";
import { patientSummaries } from "../identity/interface.ts";
import type { InfectionInput, Isolation } from "./schemas.ts";

/**
 * Infections et isolements des patients hospitalisés (P5-02). Médecins et infirmiers les notent dans le séjour ; la cellule qualité les suit.
 * Le logiciel ne déduit rien : ni origine, ni type d'isolement, ni durée.
 */

interface InfectionRow {
  id: string;
  stay_id: string;
  patient_id: string;
  site: string;
  site_note: string | null;
  germ: string | null;
  detected_on: string;
  hospital_acquired: boolean | null;
  isolation: Isolation | null;
  isolated_at: Date | null;
  note: string | null;
  resolved_on: string | null;
  voided_at: Date | null;
  void_reason: string | null;
  recorded_by: string;
  recorded_by_name: string | null;
  recorded_at: Date;
}
const COLS = `id, stay_id, patient_id, site, site_note, germ, detected_on::text as detected_on, hospital_acquired, isolation, isolated_at,
  note, resolved_on::text as resolved_on, voided_at, void_reason, recorded_by, recorded_by_name, recorded_at`;

const audit = (
  tx: Tx,
  ctx: RequestContext,
  action: string,
  r: Pick<InfectionRow, "id" | "patient_id" | "stay_id">,
  detail: Record<string, unknown> = {},
) =>
  writeAudit(tx, ctx, {
    action: `quality.infection.${action}`,
    entityType: "infection",
    entityId: r.id,
    patientId: r.patient_id,
    detail: { stayId: r.stay_id, ...detail },
  });
const event = (tx: Tx, ctx: RequestContext, id: string, kind: string, note: string | null) =>
  tx.query(
    `insert into quality.infection_events (infection_id, kind, note, recorded_by, recorded_by_name) values ($1, $2, $3, $4, $5)`,
    [id, kind, note, ctx.user.id, ctx.user.name],
  );

async function lock(tx: Tx, id: string): Promise<InfectionRow> {
  const res = await tx.query<InfectionRow>(
    `select ${COLS} from quality.infections where id = $1 for update`,
    [id],
  );
  const row = res.rows[0];
  if (!row) throw notFound("Infection");
  if (row.voided_at) throw new DomainError("voided", "Cette fiche est annulée.", 409);
  return row;
}
const requireCurrent = (r: InfectionRow): void => {
  if (r.resolved_on)
    throw new DomainError("infection_resolved", "Cette infection est notée comme terminée.", 409);
};

/** Le patient a-t-il bien été dans un lit ? Une infection découverte après la sortie se note encore sur son séjour. */
async function assertDates(
  tx: Tx,
  stayId: string,
  input: InfectionInput,
): Promise<{ patientId: string }> {
  const stay = await stayRef(tx, stayId);
  if (!stay.admittedAt || stay.status === "cancelled")
    throw new DomainError("stay_not_admitted", "Ce patient n'a pas été admis dans un lit.", 409);
  // Seule contradiction certaine : une infection « acquise à l'hôpital » découverte avant l'entrée.
  if (input.hospitalAcquired && input.detectedOn < localDate(stay.admittedAt))
    throw new DomainError(
      "before_admission",
      "Une infection découverte avant l'admission n'a pas été acquise pendant ce séjour.",
      409,
    );
  return { patientId: stay.patientId };
}

const values = (i: InfectionInput) => [
  i.site,
  i.siteNote ?? null,
  i.germ ?? null,
  i.detectedOn,
  i.hospitalAcquired ?? null,
  i.note ?? null,
];

export async function recordInfection(
  db: Db,
  ctx: RequestContext,
  stayId: string,
  input: InfectionInput & { isolation?: Isolation | null | undefined },
) {
  return withTransaction(db, async (tx) => {
    const { patientId } = await assertDates(tx, stayId, input);
    const res = await tx.query<InfectionRow>(
      `insert into quality.infections (site, site_note, germ, detected_on, hospital_acquired, note, stay_id, patient_id, isolation,
         isolated_at, recorded_by, recorded_by_name)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, case when $9::text is null then null else now() end, $10, $11) returning ${COLS}`,
      [...values(input), stayId, patientId, input.isolation ?? null, ctx.user.id, ctx.user.name],
    );
    const row = res.rows[0] as InfectionRow;
    await event(tx, ctx, row.id, "recorded", null);
    if (row.isolation) await event(tx, ctx, row.id, "isolated", row.isolation);
    await audit(tx, ctx, "record", row, { isolated: row.isolation !== null });
    return one(tx, row.id);
  });
}

export async function correctInfection(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: InfectionInput,
) {
  return withTransaction(db, async (tx) => {
    const row = await lock(tx, id);
    await assertDates(tx, row.stay_id, input);
    if (row.resolved_on && row.resolved_on < input.detectedOn)
      throw new DomainError("date_order", "La découverte suit la date de fin déjà notée.", 409);
    const before = [
      row.site,
      row.site_note,
      row.germ,
      row.detected_on,
      row.hospital_acquired,
      row.note,
    ];
    const names = ["site", "siteNote", "germ", "detectedOn", "hospitalAcquired", "note"];
    const changed = names.filter((_, k) => values(input)[k] !== before[k]);
    if (changed.length === 0) return one(tx, id);
    await tx.query(
      `update quality.infections set site = $1, site_note = $2, germ = $3, detected_on = $4, hospital_acquired = $5, note = $6 where id = $7`,
      [...values(input), id],
    );
    await event(tx, ctx, id, "corrected", changed.join(","));
    await audit(tx, ctx, "correct", row, { fields: changed });
    return one(tx, id);
  });
}

export async function setIsolation(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: { isolation: Isolation | null; reason?: string | null | undefined },
) {
  return withTransaction(db, async (tx) => {
    const row = await lock(tx, id);
    requireCurrent(row);
    if (row.isolation === input.isolation)
      throw new DomainError("same_isolation", "L'isolement est déjà celui-ci.", 409);
    await tx.query(
      `update quality.infections set isolation = $2,
         isolated_at = case when $2::text is null then null else coalesce(isolated_at, now()) end where id = $1`,
      [id, input.isolation],
    );
    await event(
      tx,
      ctx,
      id,
      input.isolation ? "isolated" : "isolation_ended",
      input.isolation ?? input.reason ?? null,
    );
    await audit(tx, ctx, "isolation", row, { active: input.isolation !== null });
    return one(tx, id);
  });
}

/** Fin de l'infection : l'isolement qui en dépend est levé en même temps. */
export async function resolveInfection(db: Db, ctx: RequestContext, id: string, day: string) {
  return withTransaction(db, async (tx) => {
    const row = await lock(tx, id);
    requireCurrent(row);
    if (day < row.detected_on)
      throw new DomainError("date_order", "La fin précède la découverte.", 409);
    await tx.query(
      "update quality.infections set resolved_on = $2, isolation = null, isolated_at = null where id = $1",
      [id, day],
    );
    if (row.isolation) await event(tx, ctx, id, "isolation_ended", null);
    await event(tx, ctx, id, "resolved", day);
    await audit(tx, ctx, "resolve", row);
    return one(tx, id);
  });
}

export async function voidInfection(db: Db, ctx: RequestContext, id: string, reason: string) {
  return withTransaction(db, async (tx) => {
    const row = await lock(tx, id);
    await tx.query(
      `update quality.infections set voided_at = now(), void_reason = $2, isolation = null, isolated_at = null where id = $1`,
      [id, reason],
    );
    await event(tx, ctx, id, "voided", reason);
    await audit(tx, ctx, "void", row);
    return one(tx, id);
  });
}

/* ------------------------------------------------------------------ lire */

async function describe(tx: Tx | Db, rows: InfectionRow[]) {
  const patients = await patientSummaries(
    tx,
    rows.map((r) => r.patient_id),
  );
  const places = await stayPlaces(
    tx,
    rows.map((r) => r.stay_id),
  );
  const events = await tx.query<{
    infection_id: string;
    kind: string;
    note: string | null;
    recorded_by: string;
    recorded_by_name: string | null;
    recorded_at: Date;
  }>(
    `select infection_id, kind, note, recorded_by, recorded_by_name, recorded_at from quality.infection_events
      where infection_id = any($1::uuid[]) order by id`,
    [rows.map((r) => r.id)],
  );
  return rows.map((r) => {
    const place = places.get(r.stay_id);
    const patient = patients.get(r.patient_id);
    return {
      id: r.id,
      stayId: r.stay_id,
      stayNumber: place?.number ?? null,
      bedCode: place?.inBed ? place.bedCode : null,
      ward: place?.ward ?? null,
      inBed: place?.inBed ?? false,
      patient: patient ? { name: patient.name, identifier: patient.identifier } : null,
      site: r.site,
      siteNote: r.site_note,
      germ: r.germ,
      detectedOn: r.detected_on,
      hospitalAcquired: r.hospital_acquired,
      isolation: r.isolation,
      isolatedAt: r.isolated_at?.toISOString() ?? null,
      note: r.note,
      resolvedOn: r.resolved_on,
      voidedAt: r.voided_at?.toISOString() ?? null,
      voidReason: r.void_reason,
      recordedByName: r.recorded_by_name ?? r.recorded_by,
      recordedAt: r.recorded_at.toISOString(),
      events: events.rows
        .filter((e) => e.infection_id === r.id)
        .map((e) => ({
          kind: e.kind,
          note: e.note,
          by: e.recorded_by_name ?? e.recorded_by,
          at: e.recorded_at.toISOString(),
        })),
    };
  });
}
async function one(tx: Tx, id: string) {
  const res = await tx.query<InfectionRow>(`select ${COLS} from quality.infections where id = $1`, [
    id,
  ]);
  return (await describe(tx, res.rows))[0];
}

export async function stayInfections(db: Db, stayId: string) {
  await stayRef(db, stayId);
  const res = await db.query<InfectionRow>(
    `select ${COLS} from quality.infections where stay_id = $1 order by voided_at is not null, detected_on desc, recorded_at desc`,
    [stayId],
  );
  return describe(db, res.rows);
}

/** Cellule qualité : lecture tracée, elle montre des noms et des diagnostics. */
export async function listInfections(
  db: Db,
  ctx: RequestContext,
  f: { state: "current" | "all"; from?: string | undefined; to?: string | undefined },
) {
  const res = await db.query<InfectionRow>(
    `select ${COLS} from quality.infections
      where voided_at is null and ($1 = 'all' or resolved_on is null)
        and ($2::date is null or detected_on >= $2) and ($3::date is null or detected_on <= $3)
      order by detected_on desc, recorded_at desc limit 500`,
    [f.state, f.from ?? null, f.to ?? null],
  );
  const all = await describe(db, res.rows);
  // « En cours » : le patient est encore dans son lit.
  const infections = f.state === "current" ? all.filter((i) => i.inBed) : all;
  await writeAudit(db, ctx, {
    action: "quality.infection.list",
    entityType: "infection",
    detail: { count: infections.length },
  });
  return infections;
}

/** Tableau des lits : quel séjour est en isolement, et lequel. Ni germe, ni site. */
export async function currentIsolations(db: Db) {
  const res = await db.query<{ stay_id: string; kinds: Isolation[] }>(
    `select stay_id, array_agg(distinct isolation order by isolation) as kinds from quality.infections
      where isolation is not null group by stay_id`,
  );
  const places = await stayPlaces(
    db,
    res.rows.map((r) => r.stay_id),
  );
  return res.rows
    .filter((r) => places.get(r.stay_id)?.inBed)
    .map((r) => ({ stayId: r.stay_id, kinds: r.kinds }));
}

/** Séances : dossiers en isolement et lequel, pour les patients hospitalisés. Ni germe, ni site. */
export async function isolatedPatients(db: Db | Tx): Promise<Map<string, Isolation[]>> {
  const res = await db.query<{ stay_id: string; patient_id: string; kinds: Isolation[] }>(
    `select stay_id, patient_id, array_agg(distinct isolation order by isolation) as kinds
       from quality.infections where isolation is not null group by stay_id, patient_id`,
  );
  if (res.rows.length === 0) return new Map();
  const places = await stayPlaces(
    db,
    res.rows.map((r) => r.stay_id),
  );
  const people = await patientSummaries(
    db,
    res.rows.map((r) => r.patient_id),
  );
  return new Map(
    res.rows
      .filter((r) => places.get(r.stay_id)?.inBed)
      .map((r) => [people.get(r.patient_id)?.id ?? r.patient_id, r.kinds]),
  );
}

export async function infectionCounts(db: Db, from: string, to: string) {
  const res = await db.query<{
    total: number;
    acquired: number;
    undetermined: number;
  }>(
    `select count(*)::int as total, (count(*) filter (where hospital_acquired))::int as acquired,
            (count(*) filter (where hospital_acquired is null))::int as undetermined
       from quality.infections where voided_at is null and detected_on between $1 and $2`,
    [from, to],
  );
  const r = res.rows[0] as (typeof res.rows)[number];
  return { ...r, isolatedNow: (await currentIsolations(db)).length };
}
