import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { groupBy } from "../../common/group.ts";
import { addDays, localDate, localToUtc } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { icuItems, icuSettings, type IcuItem, type IcuSection } from "../catalog/icu.ts";
import { stayPassages, stayRef } from "../hospitalization/service.ts";
import { dosesBetween } from "../inpatient/treatments.ts";
import { recordsOf } from "./service.ts";

/**
 * Surveillance rapprochée (P4-06) : entrées et sorties, réglages des appareils, dispositifs posés. Ajout seul : une correction
 * est une nouvelle ligne qui remplace l'ancienne, jamais effacée. Aucun score n'est calculé.
 */

const DAY_MS = 86_400_000;
/** Bilans rappelés sous la feuille : la journée affichée et les six précédentes. */
const BALANCE_DAYS = 7;
const MEASURES = ["ventilation", "monitoring", "score"] as const satisfies readonly IcuSection[];
type Measure = (typeof MEASURES)[number];
const DIRECTION: Partial<Record<IcuSection, "in" | "out">> = { fluid_in: "in", fluid_out: "out" };

type StayRef = Awaited<ReturnType<typeof stayRef>>;

async function stayInBed(tx: Tx, stayId: string): Promise<StayRef> {
  const stay = await stayRef(tx, stayId);
  if (stay.status !== "admitted" && stay.status !== "discharge_pending")
    throw new DomainError("stay_not_admitted", "Ce patient n'est pas hospitalisé.", 409);
  return stay;
}

/** Cinq minutes de tolérance : l'horloge d'un poste n'est jamais exactement celle du serveur. */
function notFuture(at: Date): Date {
  if (at.getTime() > Date.now() + 5 * 60_000)
    throw new DomainError("observed_in_future", "L'heure du soin est dans le futur.", 400);
  return at;
}
function observed(stay: StayRef, value: string | undefined): Date {
  const at = notFuture(value ? new Date(value) : new Date());
  if (stay.admittedAt && at < stay.admittedAt)
    throw new DomainError("observed_before_stay", "L'heure du soin précède l'entrée au lit.", 400);
  return at;
}

const itemsByCode = async (tx: Tx): Promise<Map<string, IcuItem>> =>
  new Map((await icuItems(tx)).map((i) => [i.code, i]));

function pick(
  items: Map<string, IcuItem>,
  code: string,
  sections: readonly IcuSection[],
  /** Une ligne déjà notée se corrige même si son type a été retiré de la liste depuis. */
  allowInactive = false,
): IcuItem {
  const item = items.get(code);
  if (!item || !sections.includes(item.section) || (!item.active && !allowInactive))
    throw new DomainError(
      "unknown_icu_item",
      `Cette ligne n'est pas dans la liste de surveillance : ${code}.`,
      400,
    );
  return item;
}

function noDuplicate(codes: readonly string[]): void {
  if (new Set(codes).size !== codes.length)
    throw new DomainError("duplicate_entry", "La même ligne est saisie deux fois.", 400);
}

const constraintOf = (error: unknown): string | undefined =>
  (error as { constraint?: string }).constraint;
/** Deux personnes corrigent la même ligne : la base n'en laisse passer qu'une. */
async function correctedOnce<T>(constraint: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (constraintOf(error) === constraint)
      throw new DomainError("already_corrected", "Cette ligne a déjà été corrigée.", 409);
    throw error;
  }
}

/* ------------------------------------------------------------------ entrées et sorties */

interface Traced {
  id: string;
  stay_id: string;
  patient_id: string;
  item_code: string;
  observed_at: Date;
  recorded_at: Date;
  recorded_by: string;
  recorded_by_name: string | null;
  corrects: string | null;
  correction_reason: string | null;
  superseded: boolean;
}
interface FluidRow extends Traced {
  direction: "in" | "out";
  volume_ml: number | null;
}
const traced = (r: Traced) => ({
  id: r.id,
  code: r.item_code,
  observedAt: r.observed_at.toISOString(),
  recordedAt: r.recorded_at.toISOString(),
  recordedBy: { id: r.recorded_by, name: r.recorded_by_name },
  corrects: r.corrects,
  correctionReason: r.correction_reason,
  /** Remplacé par une correction : à afficher barré, jamais à cacher. */
  superseded: r.superseded,
});
const toFluid = (r: FluidRow) => ({
  ...traced(r),
  direction: r.direction,
  /** Nul : la ligne corrigée est annulée. */
  volumeMl: r.volume_ml,
});
export type Fluid = ReturnType<typeof toFluid>;

export interface FluidInput {
  entries: { code: string; volumeMl: number }[];
  observedAt?: string | undefined;
}

export async function addFluids(
  db: Db,
  ctx: RequestContext,
  stayId: string,
  input: FluidInput,
): Promise<Fluid[]> {
  return withTransaction(db, async (tx) => {
    const stay = await stayInBed(tx, stayId);
    const at = observed(stay, input.observedAt);
    noDuplicate(input.entries.map((e) => e.code));
    const items = await itemsByCode(tx);
    const rows = input.entries.map((e) => ({
      code: e.code,
      direction: DIRECTION[pick(items, e.code, ["fluid_in", "fluid_out"]).section],
      volume: e.volumeMl,
    }));
    const res = await tx.query<FluidRow>(
      `insert into nursing.fluid_balance
         (stay_id, patient_id, direction, item_code, volume_ml, observed_at, recorded_by, recorded_by_name)
       select $1, $2, e.direction, e.code, e.volume, $3, $4, $5
         from jsonb_to_recordset($6::jsonb) as e(code text, direction text, volume integer)
       returning *, false as superseded`,
      [stayId, stay.patientId, at, ctx.user.id, ctx.user.name, JSON.stringify(rows)],
    );
    // L'audit dit qui a noté quoi, jamais les volumes.
    await writeAudit(tx, ctx, {
      action: "nursing.fluid",
      entityType: "stay",
      entityId: stayId,
      patientId: stay.patientId,
      detail: { codes: rows.map((r) => r.code) },
    });
    return res.rows.map(toFluid);
  });
}

async function original<T extends Traced>(tx: Tx, table: string, id: string): Promise<T> {
  // `table` est une constante de ce fichier.
  const res = await tx.query<T>(
    `select t.*, exists (select 1 from ${table} c where c.corrects = t.id) as superseded from ${table} t where t.id = $1`,
    [id],
  );
  const row = res.rows[0];
  if (!row) throw notFound("Ligne");
  if (row.superseded)
    throw new DomainError("already_corrected", "Cette ligne a déjà été corrigée.", 409);
  return row;
}
const cancelledRow = (): DomainError =>
  new DomainError("already_cancelled", "Cette ligne est annulée : saisissez-en une nouvelle.", 409);

export interface FluidCorrection {
  reason: string;
  /** Annule la ligne sans la remplacer. */
  cancel?: boolean | undefined;
  code?: string | undefined;
  volumeMl?: number | undefined;
  observedAt?: string | undefined;
}

export async function correctFluid(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: FluidCorrection,
): Promise<Fluid> {
  return correctedOnce("fluid_balance_corrected_once", () =>
    withTransaction(db, async (tx) => {
      const old = await original<FluidRow>(tx, "nursing.fluid_balance", id);
      if (old.volume_ml === null) throw cancelledRow();
      const stay = await stayInBed(tx, old.stay_id);
      const code = input.code ?? old.item_code;
      const item = pick(
        await itemsByCode(tx),
        code,
        ["fluid_in", "fluid_out"],
        code === old.item_code,
      );
      const res = await tx.query<FluidRow>(
        `insert into nursing.fluid_balance
           (stay_id, patient_id, direction, item_code, volume_ml, observed_at, recorded_by, recorded_by_name, corrects, correction_reason)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning *, false as superseded`,
        [
          stay.id,
          stay.patientId,
          DIRECTION[item.section],
          code,
          input.cancel ? null : (input.volumeMl ?? old.volume_ml),
          input.observedAt ? observed(stay, input.observedAt) : old.observed_at,
          ctx.user.id,
          ctx.user.name,
          id,
          input.reason,
        ],
      );
      await writeAudit(tx, ctx, {
        action: "nursing.fluid-correct",
        entityType: "stay",
        entityId: stay.id,
        patientId: stay.patientId,
        detail: { corrected: id, by: res.rows[0]?.id, cancelled: input.cancel === true },
      });
      return toFluid(res.rows[0] as FluidRow);
    }),
  );
}

/* ------------------------------------------------------------------ réglages des appareils, mesures, scores saisis */

interface SettingRow extends Traced {
  device: Measure;
  value_number: string | null;
  value_text: string | null;
  unit: string | null;
  confirmed_unusual: boolean;
}
const toSetting = (r: SettingRow) => ({
  ...traced(r),
  device: r.device,
  /** Nul : la ligne corrigée est annulée. */
  value: r.value_number === null ? r.value_text : Number(r.value_number),
  unit: r.unit,
  unusual: r.confirmed_unusual,
});
export type Setting = ReturnType<typeof toSetting>;

/** Bornes de la liste, si le service en a validé : impossible = refus, inhabituel = à confirmer. Sans borne, rien n'est jugé. */
function checkValue(item: IcuItem, value: number | string): boolean {
  if ((typeof value === "number") !== (item.valueType === "number"))
    throw new DomainError(
      "wrong_value_type",
      item.valueType === "number"
        ? `« ${item.labelFr} » se note avec un nombre.`
        : `« ${item.labelFr} » se note avec des mots.`,
      400,
      { code: item.code },
    );
  if (typeof value === "string") return false;
  if (
    (item.hardMin !== null && value < item.hardMin) ||
    (item.hardMax !== null && value > item.hardMax)
  )
    throw new DomainError("value_impossible", `Valeur impossible pour « ${item.labelFr} ».`, 400, {
      code: item.code,
    });
  return (
    (item.warnMin !== null && value < item.warnMin) ||
    (item.warnMax !== null && value > item.warnMax)
  );
}
function needConfirmation(unusual: string[], confirm: boolean): void {
  if (unusual.length > 0 && !confirm)
    throw new DomainError(
      "value_needs_confirmation",
      "Valeur inhabituelle : vérifiez la mesure puis confirmez.",
      409,
      { codes: unusual },
    );
}

export interface SettingInput {
  values: { code: string; value: number | string }[];
  observedAt?: string | undefined;
  confirm: boolean;
}

export async function addSettings(
  db: Db,
  ctx: RequestContext,
  stayId: string,
  input: SettingInput,
): Promise<Setting[]> {
  return withTransaction(db, async (tx) => {
    const stay = await stayInBed(tx, stayId);
    const at = observed(stay, input.observedAt);
    noDuplicate(input.values.map((v) => v.code));
    const items = await itemsByCode(tx);
    const rows = input.values.map((v) => {
      const item = pick(items, v.code, MEASURES);
      return {
        code: v.code,
        device: item.section,
        number: typeof v.value === "number" ? v.value : null,
        words: typeof v.value === "string" ? v.value : null,
        unit: item.unit,
        unusual: checkValue(item, v.value),
      };
    });
    needConfirmation(
      rows.filter((r) => r.unusual).map((r) => r.code),
      input.confirm,
    );
    const res = await tx.query<SettingRow>(
      `insert into nursing.device_settings (stay_id, patient_id, device, item_code, value_number, value_text, unit, confirmed_unusual,
              observed_at, recorded_by, recorded_by_name)
       select $1, $2, e.device, e.code, e.number, e.words, e.unit, e.unusual, $3, $4, $5
         from jsonb_to_recordset($6::jsonb)
           as e(code text, device text, number numeric, words text, unit text, unusual boolean)
       returning *, false as superseded`,
      [stayId, stay.patientId, at, ctx.user.id, ctx.user.name, JSON.stringify(rows)],
    );
    await writeAudit(tx, ctx, {
      action: "nursing.device-setting",
      entityType: "stay",
      entityId: stayId,
      patientId: stay.patientId,
      detail: { codes: rows.map((r) => r.code) },
    });
    return res.rows.map(toSetting);
  });
}

export interface SettingCorrection {
  reason: string;
  cancel?: boolean | undefined;
  value?: number | string | undefined;
  observedAt?: string | undefined;
  confirm: boolean;
}

export async function correctSetting(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: SettingCorrection,
): Promise<Setting> {
  return correctedOnce("device_settings_corrected_once", () =>
    withTransaction(db, async (tx) => {
      const old = await original<SettingRow>(tx, "nursing.device_settings", id);
      const before = toSetting(old).value;
      if (before === null) throw cancelledRow();
      const stay = await stayInBed(tx, old.stay_id);
      const item = pick(await itemsByCode(tx), old.item_code, MEASURES, true);
      const value = input.cancel ? null : (input.value ?? before);
      const unusual = value !== null && checkValue(item, value);
      needConfirmation(unusual ? [item.code] : [], input.confirm);
      const res = await tx.query<SettingRow>(
        `insert into nursing.device_settings (stay_id, patient_id, device, item_code, value_number, value_text, unit, confirmed_unusual,
                observed_at, recorded_by, recorded_by_name, corrects, correction_reason)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning *, false as superseded`,
        [
          stay.id,
          stay.patientId,
          old.device,
          old.item_code,
          typeof value === "number" ? value : null,
          typeof value === "string" ? value : null,
          old.unit,
          unusual,
          input.observedAt ? observed(stay, input.observedAt) : old.observed_at,
          ctx.user.id,
          ctx.user.name,
          id,
          input.reason,
        ],
      );
      await writeAudit(tx, ctx, {
        action: "nursing.device-setting-correct",
        entityType: "stay",
        entityId: stay.id,
        patientId: stay.patientId,
        detail: { corrected: id, by: res.rows[0]?.id, cancelled: input.cancel === true },
      });
      return toSetting(res.rows[0] as SettingRow);
    }),
  );
}

/* ------------------------------------------------------------------ dispositifs posés et retirés */

interface DeviceRow {
  device_id: string;
  seq: number;
  stay_id: string;
  patient_id: string;
  action: "placed" | "removed" | "corrected" | "voided";
  item_code: string;
  site: string | null;
  placed_at: Date;
  removed_at: Date | null;
  reason: string | null;
  recorded_at: Date;
  recorded_by_name: string | null;
}

const deviceRows = async (
  tx: Tx | Db,
  column: "stay_id" | "device_id",
  id: string,
): Promise<DeviceRow[]> =>
  (
    await tx.query<DeviceRow>(
      `select device_id, seq, stay_id, patient_id, action, item_code, site, placed_at, removed_at, reason, recorded_at, recorded_by_name
         from nursing.device_events where ${column} = $1 order by device_id, seq`,
      [id],
    )
  ).rows;

/** État du dispositif et ce qui s'est passé avant. La durée s'arrête au retrait, ou à la sortie du patient. */
function toDevice(rows: DeviceRow[], exitedAt: Date | null, now: Date) {
  const last = rows.at(-1) as DeviceRow;
  const end = last.removed_at ?? exitedAt ?? now;
  return {
    id: last.device_id,
    /** À renvoyer avec chaque action : deux personnes ne modifient pas le même état sans le voir. */
    seq: last.seq,
    code: last.item_code,
    site: last.site,
    placedAt: last.placed_at.toISOString(),
    removedAt: last.removed_at?.toISOString() ?? null,
    voided: last.action === "voided",
    minutes: Math.max(0, Math.floor((end.getTime() - last.placed_at.getTime()) / 60_000)),
    events: rows.map((r, i) => ({
      seq: r.seq,
      action: r.action,
      code: r.item_code,
      site: r.site,
      placedAt: r.placed_at.toISOString(),
      removedAt: r.removed_at?.toISOString() ?? null,
      reason: r.reason,
      by: r.recorded_by_name,
      at: r.recorded_at.toISOString(),
      superseded: rows.slice(i + 1).some((n) => n.action === "corrected" || n.action === "voided"),
    })),
  };
}
export type Device = ReturnType<typeof toDevice>;

const sameSite = (a: string | null, b: string | null): boolean =>
  (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/** Deux agents notent la même pose : la seconde est refusée. À appeler après le verrou des dispositifs du séjour. */
async function refuseTwin(
  tx: Tx,
  stayId: string,
  wanted: { code: string; site: string | null; except?: string },
): Promise<void> {
  const all = groupBy(await deviceRows(tx, "stay_id", stayId), (r) => r.device_id);
  for (const [id, rows] of all) {
    const last = rows.at(-1) as DeviceRow;
    if (
      id !== wanted.except &&
      last.action !== "voided" &&
      !last.removed_at &&
      last.item_code === wanted.code &&
      sameSite(last.site, wanted.site)
    )
      throw new DomainError(
        "device_already_placed",
        "Ce dispositif est déjà noté en place au même endroit. S'il y en a un second, précisez son emplacement.",
        409,
      );
  }
}
const lockDevices = (tx: Tx, stayId: string): Promise<unknown> =>
  tx.query("select pg_advisory_xact_lock(hashtext($1))", [`icu-devices:${stayId}`]);

async function addDeviceEvent(
  tx: Tx,
  ctx: RequestContext,
  stay: StayRef,
  row: Pick<
    DeviceRow,
    "seq" | "action" | "item_code" | "site" | "placed_at" | "removed_at" | "reason"
  > & { device_id: string | null },
): Promise<Device> {
  const res = await tx.query<{ device_id: string }>(
    `insert into nursing.device_events
       (device_id, seq, stay_id, patient_id, action, item_code, site, placed_at, removed_at, reason, recorded_by, recorded_by_name)
     values (coalesce($1, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning device_id`,
    [
      row.device_id,
      row.seq,
      stay.id,
      stay.patientId,
      row.action,
      row.item_code,
      row.site,
      row.placed_at,
      row.removed_at,
      row.reason,
      ctx.user.id,
      ctx.user.name,
    ],
  );
  const id = (res.rows[0] as { device_id: string }).device_id;
  await writeAudit(tx, ctx, {
    action: `nursing.device-${row.action}`,
    entityType: "stay",
    entityId: stay.id,
    patientId: stay.patientId,
    detail: { deviceId: id, code: row.item_code },
  });
  return toDevice(await deviceRows(tx, "device_id", id), stay.exitedAt, new Date());
}

/** La pose peut précéder l'entrée : un patient arrive parfois déjà intubé. */
export async function placeDevice(
  db: Db,
  ctx: RequestContext,
  stayId: string,
  input: { code: string; site?: string | undefined; placedAt?: string | undefined },
): Promise<Device> {
  return withTransaction(db, async (tx) => {
    const stay = await stayInBed(tx, stayId);
    pick(await itemsByCode(tx), input.code, ["device"]);
    await lockDevices(tx, stayId);
    const site = input.site ?? null;
    await refuseTwin(tx, stayId, { code: input.code, site });
    return addDeviceEvent(tx, ctx, stay, {
      device_id: null,
      seq: 1,
      action: "placed",
      item_code: input.code,
      site,
      placed_at: placedAt(input.placedAt),
      removed_at: null,
      reason: null,
    });
  });
}

/** Garde-fou de saisie, pas une durée médicale : au-delà d'un an, l'année est une faute de frappe. */
function placedAt(value: string | undefined): Date {
  const at = notFuture(value ? new Date(value) : new Date());
  if (at.getTime() < Date.now() - 365 * DAY_MS)
    throw new DomainError("placed_too_early", "Vérifiez la date de pose.", 400);
  return at;
}

async function currentDevice(
  tx: Tx,
  id: string,
  seq: number,
): Promise<{ stay: StayRef; last: DeviceRow }> {
  const found = (await deviceRows(tx, "device_id", id))[0];
  if (!found) throw notFound("Dispositif");
  const stay = await stayInBed(tx, found.stay_id);
  await lockDevices(tx, stay.id);
  // Relu après le verrou : une autre personne vient peut-être de le retirer.
  const last = (await deviceRows(tx, "device_id", id)).at(-1) as DeviceRow;
  if (last.seq !== seq)
    throw new DomainError(
      "device_changed",
      "Une autre personne vient de modifier ce dispositif : relisez-le avant de continuer.",
      409,
    );
  if (last.action === "voided")
    throw new DomainError("device_voided", "Cette pose a été annulée.", 409);
  return { stay, last };
}
function checkRemoval(placed: Date, removed: Date): void {
  if (removed < placed)
    throw new DomainError("removed_before_placed", "Le retrait précède la pose.", 400);
}

export async function removeDevice(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: { seq: number; removedAt?: string | undefined; reason?: string | undefined },
): Promise<Device> {
  return withTransaction(db, async (tx) => {
    const { stay, last } = await currentDevice(tx, id, input.seq);
    if (last.removed_at)
      throw new DomainError("already_removed", "Ce dispositif est déjà retiré.", 409);
    const removed = notFuture(input.removedAt ? new Date(input.removedAt) : new Date());
    checkRemoval(last.placed_at, removed);
    return addDeviceEvent(tx, ctx, stay, {
      ...last,
      seq: last.seq + 1,
      action: "removed",
      removed_at: removed,
      reason: input.reason ?? null,
    });
  });
}

export async function correctDevice(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: {
    seq: number;
    reason: string;
    code?: string | undefined;
    /** `null` efface l'emplacement ; absent, il ne change pas. */
    site?: string | null | undefined;
    placedAt?: string | undefined;
    /** `null` : le dispositif est en réalité toujours en place. */
    removedAt?: string | null | undefined;
  },
): Promise<Device> {
  return withTransaction(db, async (tx) => {
    const { stay, last } = await currentDevice(tx, id, input.seq);
    const code = input.code ?? last.item_code;
    pick(await itemsByCode(tx), code, ["device"], code === last.item_code);
    const site = input.site === undefined ? last.site : input.site;
    const placed = input.placedAt ? placedAt(input.placedAt) : last.placed_at;
    const removed =
      input.removedAt === undefined
        ? last.removed_at
        : input.removedAt === null
          ? null
          : notFuture(new Date(input.removedAt));
    if (removed) checkRemoval(placed, removed);
    else await refuseTwin(tx, stay.id, { code, site, except: id });
    return addDeviceEvent(tx, ctx, stay, {
      device_id: id,
      seq: last.seq + 1,
      action: "corrected",
      item_code: code,
      site,
      placed_at: placed,
      removed_at: removed,
      reason: input.reason,
    });
  });
}

/** Pose notée par erreur (mauvais patient) : elle reste lisible, barrée. */
export async function voidDevice(
  db: Db,
  ctx: RequestContext,
  id: string,
  input: { seq: number; reason: string },
): Promise<Device> {
  return withTransaction(db, async (tx) => {
    const { stay, last } = await currentDevice(tx, id, input.seq);
    return addDeviceEvent(tx, ctx, stay, {
      ...last,
      seq: last.seq + 1,
      action: "voided",
      reason: input.reason,
    });
  });
}

/* ------------------------------------------------------------------ feuille de 24 heures */

/** Journée de surveillance : 24 heures à partir de l'heure réglée, en heure de Djibouti. */
export const dayWindow = (date: string, startHour: number): { from: Date; to: Date } => {
  const from = localToUtc(date, `${String(startHour).padStart(2, "0")}:00`);
  return { from, to: new Date(from.getTime() + DAY_MS) };
};
/** Journée en cours : à 5 h, avec un début à 7 h, on est encore dans celle de la veille. */
export function currentDay(startHour: number, now = new Date()): string {
  const today = localDate(now);
  return now < dayWindow(today, startHour).from ? addDays(today, -1) : today;
}

/** Toute la feuille en un seul appel et un nombre fixe de requêtes, quel que soit le nombre de lignes notées. */
export async function icuSheet(
  db: Db,
  ctx: RequestContext,
  stayId: string,
  asked: string | undefined,
) {
  return withTransaction(db, async (tx) => {
    const stay = await stayRef(tx, stayId);
    const settings = await icuSettings(tx);
    const now = new Date();
    const date = asked ?? currentDay(settings.dayStartHour, now);
    const window = dayWindow(date, settings.dayStartHour);
    const items = await icuItems(tx);
    const passages = await stayPassages(tx, stayId);
    const records = await recordsOf(tx, stayId, window);
    const fluids = await tx.query<FluidRow>(
      `select f.*, exists (select 1 from nursing.fluid_balance c where c.corrects = f.id) as superseded
         from nursing.fluid_balance f where f.stay_id = $1 and f.observed_at >= $2 and f.observed_at < $3
        order by f.observed_at, f.recorded_at`,
      [stayId, window.from, window.to],
    );
    const measures = await tx.query<SettingRow>(
      `select m.*, exists (select 1 from nursing.device_settings c where c.corrects = m.id) as superseded
         from nursing.device_settings m where m.stay_id = $1 and m.observed_at >= $2 and m.observed_at < $3
        order by m.observed_at, m.recorded_at`,
      [stayId, window.from, window.to],
    );
    const first = new Date(window.from.getTime() - (BALANCE_DAYS - 1) * DAY_MS);
    // Djibouti n'a pas d'heure d'été : une journée fait toujours 86 400 secondes.
    const totals = await tx.query<{ n: number; direction: "in" | "out"; ml: string }>(
      `select floor(extract(epoch from f.observed_at - $2) / 86400)::int as n, f.direction, sum(f.volume_ml) as ml
         from nursing.fluid_balance f
        where f.stay_id = $1 and f.observed_at >= $2 and f.observed_at < $3 and f.volume_ml is not null
          and not exists (select 1 from nursing.fluid_balance c where c.corrects = f.id)
        group by 1, 2`,
      [stayId, first, window.to],
    );
    const devices = groupBy(await deviceRows(tx, "stay_id", stayId), (r) => r.device_id);
    const treatments = await dosesBetween(tx, stayId, window.from, window.to);
    await writeAudit(tx, ctx, {
      action: "nursing.icu-read",
      entityType: "stay",
      entityId: stayId,
      patientId: stay.patientId,
      detail: { date },
    });
    const total = (n: number, direction: "in" | "out"): number | null => {
      const row = totals.rows.find((r) => r.n === n && r.direction === direction);
      return row ? Number(row.ml) : null;
    };
    return {
      date,
      today: currentDay(settings.dayStartHour, now),
      from: window.from.toISOString(),
      to: window.to.toISOString(),
      settings,
      items,
      passages,
      records,
      fluids: fluids.rows.map(toFluid),
      measures: measures.rows.map(toSetting),
      /** Du plus récent au plus ancien. Nul : rien n'a été noté, ce qui n'est pas la même chose que zéro. */
      balances: Array.from({ length: BALANCE_DAYS }, (_, i) => {
        const n = BALANCE_DAYS - 1 - i;
        const input = total(n, "in");
        const output = total(n, "out");
        return {
          date: addDays(date, -i),
          in: input,
          out: output,
          balance: input === null && output === null ? null : (input ?? 0) - (output ?? 0),
        };
      }),
      devices: [...devices.values()]
        .map((rows) => toDevice(rows, stay.exitedAt, now))
        .sort((a, b) => b.placedAt.localeCompare(a.placedAt)),
      treatments,
    };
  });
}
