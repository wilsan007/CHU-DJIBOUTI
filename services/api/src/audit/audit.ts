import type { AuthUser } from "../auth/jwt.ts";
import type { Db, Tx } from "../db.ts";

export interface AuditEntry {
  action: string;
  entityType: string;
  entityId?: string | null;
  patientId?: string | null;
  detail?: Record<string, unknown>;
}

export interface RequestContext {
  user: AuthUser;
  requestId: string;
}

/**
 * Écrit une ligne dans le journal d'audit, dans la transaction de l'action elle-même :
 * pas d'action sans trace, pas de trace sans action. (Une lecture seule peut passer le pool : une instruction suffit.)
 */
export async function writeAudit(
  tx: Tx | Db,
  ctx: RequestContext,
  entry: AuditEntry,
): Promise<void> {
  await tx.query(
    `insert into audit.log (actor_id, actor_roles, action, entity_type, entity_id, patient_id, request_id, detail)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      ctx.user.id,
      ctx.user.roles,
      entry.action,
      entry.entityType,
      entry.entityId ?? null,
      entry.patientId ?? null,
      ctx.requestId,
      JSON.stringify(entry.detail ?? {}),
    ],
  );
}

/** Plusieurs lignes en une requête (la base peut être distante) : une lecture qui porte sur beaucoup de patients. */
export async function writeAudits(
  tx: Tx | Db,
  ctx: RequestContext,
  entries: readonly AuditEntry[],
): Promise<void> {
  if (entries.length === 0) return;
  await tx.query(
    `insert into audit.log (actor_id, actor_roles, action, entity_type, entity_id, patient_id, request_id, detail)
     select $1, $2, e.action, e.entity_type, e.entity_id, e.patient_id, $3, e.detail
       from jsonb_to_recordset($4::jsonb)
         as e(action text, entity_type text, entity_id text, patient_id uuid, detail jsonb)`,
    [
      ctx.user.id,
      ctx.user.roles,
      ctx.requestId,
      JSON.stringify(
        entries.map((e) => ({
          action: e.action,
          entity_type: e.entityType,
          entity_id: e.entityId ?? null,
          patient_id: e.patientId ?? null,
          detail: e.detail ?? {},
        })),
      ),
    ],
  );
}
