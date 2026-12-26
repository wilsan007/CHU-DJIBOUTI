import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { hasCalledPatient } from "../appointments/queue.ts";
import { practitionerDepartment } from "../appointments/schedule.ts";
import { hasOpenConsultation } from "../clinical/service.ts";
import { currentVisit, DEPARTMENT as EMERGENCY } from "../emergency/service.ts";
import { currentStays } from "../hospitalization/service.ts";
import { relatedPatientIds, survivingPatient } from "../identity/interface.ts";
import { workingDepartments } from "../staff/service.ts";

/**
 * Qui lit les résultats d'analyses d'un patient (D-18) :
 * - le laboratoire ;
 * - l'équipe en charge aujourd'hui : consultation en cours, patient appelé dans la file, ou service où il se trouve ;
 * - un soignant qui a ouvert un accès d'urgence motivé ;
 * - sinon chacun ne lit que les analyses qu'il a prescrites, ou dont il a reçu l'alerte.
 */
export type AccessBasis = "laboratory" | "care_team" | "emergency_access" | "prescriber";

export interface LabAccess {
  basis: AccessBasis;
  /** Fin de l'accès d'urgence. */
  until: string | null;
  /** Demandes lisibles ; `null` : toutes celles du patient. */
  requestIds: Set<string> | null;
}

/** Durée d'un accès d'urgence : une garde (10 heures au plus) et sa relève. */
export const EMERGENCY_ACCESS_HOURS = 12;

async function isInCharge(db: Db | Tx, userId: string, family: string[]): Promise<boolean> {
  if (await hasOpenConsultation(db, userId, family)) return true;
  if (await hasCalledPatient(db, userId, family)) return true;
  const units = new Set<string>();
  const visit = await currentVisit(db, family);
  if (visit) {
    if (visit.caregivers.includes(userId)) return true;
    units.add(EMERGENCY);
  }
  for (const stay of await currentStays(db, family)) {
    if (stay.caregivers.includes(userId)) return true;
    units.add("HOSP");
    // Un patient venu des urgences n'y est plus : seul son service d'hospitalisation l'a en charge.
    if (stay.departmentCode !== EMERGENCY) units.add(stay.departmentCode);
  }
  if (units.size === 0) return false;
  const mine = [
    ...(await workingDepartments(db, userId)),
    await practitionerDepartment(db, userId),
  ];
  return mine.some((d) => d !== null && units.has(d));
}

export async function labAccess(
  db: Db | Tx,
  ctx: RequestContext,
  patientId: string,
): Promise<LabAccess> {
  if (ctx.user.roles.some((r) => r === "lab" || r === "biologist"))
    return { basis: "laboratory", until: null, requestIds: null };
  const family = await relatedPatientIds(db, patientId);
  if (await isInCharge(db, ctx.user.id, family))
    return { basis: "care_team", until: null, requestIds: null };
  const grant = await db.query<{ expires_at: Date }>(
    `select expires_at from lab.emergency_accesses
      where user_id = $1 and patient_id = any($2::uuid[]) and expires_at > now()
      order by expires_at desc limit 1`,
    [ctx.user.id, family],
  );
  if (grant.rows[0])
    return {
      basis: "emergency_access",
      until: grant.rows[0].expires_at.toISOString(),
      requestIds: null,
    };
  const own = await db.query<{ id: string }>(
    `select q.id from lab.requests q
      where q.patient_id = any($2::uuid[])
        and (q.prescriber_id = $1
             or exists (select 1 from lab.notifications n where n.request_id = q.id and n.recipient_id = $1))`,
    [ctx.user.id, family],
  );
  return { basis: "prescriber", until: null, requestIds: new Set(own.rows.map((r) => r.id)) };
}

/** Accès d'urgence : jamais refusé à un soignant, mais motivé, limité dans le temps et tracé à son nom. */
export async function openEmergencyAccess(
  db: Db,
  ctx: RequestContext,
  patientId: string,
  reason: string,
): Promise<{ until: string }> {
  return withTransaction(db, async (tx) => {
    const patient = await survivingPatient(tx, patientId);
    const res = await tx.query<{ id: string; expires_at: Date }>(
      `insert into lab.emergency_accesses (patient_id, user_id, user_name, reason, expires_at)
       values ($1, $2, $3, $4, now() + make_interval(hours => $5)) returning id, expires_at`,
      [patient.id, ctx.user.id, ctx.user.name, reason, EMERGENCY_ACCESS_HOURS],
    );
    const row = res.rows[0] as { id: string; expires_at: Date };
    const until = row.expires_at.toISOString();
    // Le motif peut citer l'état du patient : il reste dans la table du laboratoire, l'audit n'en garde que la référence.
    await writeAudit(tx, ctx, {
      action: "lab.emergency-access",
      entityType: "lab_emergency_access",
      entityId: row.id,
      patientId: patient.id,
      detail: { until },
    });
    return { until };
  });
}
