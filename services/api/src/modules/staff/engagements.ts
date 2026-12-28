import type { Db, Tx } from "../../db.ts";
import { DomainError } from "../../errors.ts";

/**
 * Temps réservé des agents. La règle « une personne ne peut pas être prévue à deux endroits » est écrite une seule fois, dans la
 * base (`staff.clash`, migration 0074) : ici on la lit pour l'expliquer à l'écran, et la base refuse à l'enregistrement.
 */
export type EngagementKind = "appointment" | "round" | "operation" | "rehab";

export interface Clash {
  code: string;
  message: string;
}
interface Period {
  startsAt: string | Date;
  endsAt: string | Date;
}

/** Pour chaque période, ce qui empêche de planifier cette personne (ou `null`). Une seule requête. */
export async function clashes(
  tx: Tx | Db,
  userId: string,
  kind: EngagementKind,
  department: string | null,
  periods: readonly Period[],
  ref: { type: string; id: string } | null = null,
): Promise<(Clash | null)[]> {
  if (periods.length === 0) return [];
  const res = await tx.query<{ i: number; code: string | null; message: string | null }>(
    `select p.i::int as i, c.code, staff.describe_clash(c.code, c.what, c.starts_at, c.ends_at) as message
       from unnest($4::timestamptz[], $5::timestamptz[]) with ordinality as p (s, e, i)
       left join lateral staff.clash($1, $2, $3, p.s, p.e, $6, $7) c on true order by p.i`,
    [
      userId,
      kind,
      department ?? "",
      periods.map((p) => p.startsAt),
      periods.map((p) => p.endsAt),
      ref?.type ?? null,
      ref?.id ?? null,
    ],
  );
  return res.rows.map((r) => (r.code ? { code: r.code, message: r.message ?? r.code } : null));
}

export interface EngageInput {
  userId: string;
  kind: EngagementKind;
  departmentCode: string;
  startsAt: Date;
  endsAt: Date;
  refType: string;
  refId: string;
}

/** Réserve le temps d'une personne. La base refuse (409) si elle est prise, en congé ou de garde ailleurs. */
export async function engage(tx: Tx, input: EngageInput): Promise<void> {
  await tx.query(
    `insert into staff.engagements (user_id, kind, department_code, starts_at, ends_at, ref_type, ref_id)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [
      input.userId,
      input.kind,
      input.departmentCode,
      input.startsAt,
      input.endsAt,
      input.refType,
      input.refId,
    ],
  );
}

export async function release(tx: Tx, refType: string, refId: string): Promise<void> {
  await tx.query("delete from staff.engagements where ref_type = $1 and ref_id = $2", [
    refType,
    refId,
  ]);
}

/** Activité terminée avant l'heure prévue : la personne redevient disponible dès la minute en cours (on planifie à la minute). */
export async function finishEngagement(tx: Tx, refType: string, refId: string): Promise<void> {
  await tx.query(
    `delete from staff.engagements where ref_type = $1 and ref_id = $2 and starts_at >= date_trunc('minute', now())`,
    [refType, refId],
  );
  await tx.query(
    `update staff.engagements set ends_at = date_trunc('minute', now())
      where ref_type = $1 and ref_id = $2 and ends_at > now()`,
    [refType, refId],
  );
}

export const CARE_CATEGORIES = ["physician", "nurse", "care_assistant", "midwife"] as const;

/** Agent de soins en activité, avec un compte : lui seul peut être planifié (il signe ce qu'il fait). */
export async function requireCarer(
  tx: Tx | Db,
  userId: string,
  categories: readonly string[] = CARE_CATEGORIES,
): Promise<{ userId: string; name: string }> {
  const res = await tx.query<{ name: string; category: string }>(
    "select given_name || ' ' || family_name as name, category from staff.members where user_id = $1",
    [userId],
  );
  const m = res.rows[0];
  if (!m)
    throw new DomainError(
      "no_staff_record",
      "Cette personne n'a pas de fiche d'agent rattachée à son compte : voyez les ressources humaines.",
      400,
    );
  if (!categories.includes(m.category))
    throw new DomainError("wrong_category", `${m.name} n'a pas la fonction demandée.`, 400);
  return { userId, name: m.name };
}

/** Soignants et leur disponibilité sur une période : l'écran montre qui est pris, et par quoi. */
export async function availability(
  db: Db,
  input: { from: string; to: string; kind: EngagementKind; department: string; ref?: string },
) {
  const res = await db.query<{
    user_id: string | null;
    name: string;
    category: string;
    job_title: string;
    code: string | null;
    message: string | null;
  }>(
    `select m.user_id, m.given_name || ' ' || m.family_name as name, m.category, m.job_title, c.code,
            staff.describe_clash(c.code, c.what, c.starts_at, c.ends_at) as message
       from staff.members m
       left join lateral staff.clash(m.user_id, $1, $2, $3, $4, $1, $5) c on true
      where m.status in ('active', 'on_leave') and m.category = any($6::text[])
      order by m.family_name, m.given_name limit 500`,
    [input.kind, input.department, input.from, input.to, input.ref ?? null, [...CARE_CATEGORIES]],
  );
  return res.rows.map((r) => ({
    userId: r.user_id,
    name: r.name,
    category: r.category,
    jobTitle: r.job_title,
    busy: r.user_id ? r.message : "Aucun compte rattaché à cet agent.",
  }));
}

/** Tout ce qui est prévu pour les agents sur une période : activités et gardes, sur une seule ligne de temps. */
export async function planning(
  db: Db,
  input: { from: string; to: string; userId?: string | undefined },
) {
  const res = await db.query<{
    user_id: string | null;
    name: string;
    kind: string;
    department_code: string;
    starts_at: Date;
    ends_at: Date;
  }>(
    `select * from (
       select g.user_id, coalesce(m.given_name || ' ' || m.family_name, p.display_name, g.user_id) as name, g.kind,
              g.department_code, g.starts_at, g.ends_at
         from staff.engagements g left join staff.members m on m.user_id = g.user_id
         left join appointments.practitioners p on p.id = g.user_id
       union all
       select m.user_id, m.given_name || ' ' || m.family_name, 'shift_' || s.kind, s.department_code, s.starts_at, s.ends_at
         from staff.shifts s join staff.members m on m.id = s.member_id) x
      where starts_at < $2::timestamptz and ends_at > $1::timestamptz and ($3::text is null or user_id = $3)
      order by name, starts_at limit 2000`,
    [input.from, input.to, input.userId ?? null],
  );
  return res.rows.map((r) => ({
    userId: r.user_id,
    name: r.name,
    kind: r.kind,
    departmentCode: r.department_code,
    startsAt: r.starts_at.toISOString(),
    endsAt: r.ends_at.toISOString(),
  }));
}

/** Nom de l'agent rattaché à ce compte. */
export async function agentName(db: Db, userId: string): Promise<string | null> {
  const res = await db.query<{ name: string }>(
    "select given_name || ' ' || family_name as name from staff.members where user_id = $1",
    [userId],
  );
  return res.rows[0]?.name ?? null;
}
