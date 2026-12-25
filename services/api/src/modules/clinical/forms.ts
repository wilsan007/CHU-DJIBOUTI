import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { canServeDepartment } from "../../auth/permissions.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { getEncounter } from "../billing/service.ts";
import { getActs, listDepartments } from "../catalog/service.ts";
import { relatedPatientIds, survivingPatient } from "../identity/interface.ts";
import { ticketContext } from "../orders/service.ts";
import {
  checkAnswers,
  describeAnswers,
  type AnswerLine,
  type Answers,
  type FormDefinition,
} from "./form-definition.ts";
import { renderActReport } from "./report.ts";

/** Objet de la saisie : une consultation (examen du service) ou un ticket (compte rendu d'un acte technique). */
export type Subject = { kind: "consultation"; id: string } | { kind: "ticket"; id: string };

interface FormRow {
  code: string;
  version: number;
  definition: FormDefinition;
  active: boolean;
  validated_by: string | null;
  validated_on: string | null;
}
interface RecordRow {
  id: string;
  patient_id: string;
  consultation_id: string | null;
  ticket_id: string | null;
  form_code: string;
  form_version: number;
  revision: number;
  answers: Answers;
  recorded_by: string;
  recorded_by_name: string | null;
  recorded_at: Date;
}

const toForm = (r: FormRow) => ({
  version: r.version,
  active: r.active,
  validated: r.validated_by !== null,
  validatedBy: r.validated_by,
  validatedOn: r.validated_on,
  definition: r.definition,
});
const toRecord = (r: RecordRow) => ({
  id: r.id,
  formCode: r.form_code,
  formVersion: r.form_version,
  revision: r.revision,
  answers: r.answers,
  recordedBy: { id: r.recorded_by, name: r.recorded_by_name },
  recordedAt: r.recorded_at.toISOString(),
});

const FORM_COLUMNS = "code, version, definition, active, validated_by, validated_on";
/** Dernière version de chaque formulaire. */
const LATEST = `(select distinct on (code) * from clinical.specialty_forms order by code, version desc)`;

/* ------------------------------------------------------------------ catalogue des formulaires */

export async function listForms(db: Db) {
  const res = await db.query<FormRow>(`select ${FORM_COLUMNS} from ${LATEST} f order by code`);
  return res.rows.map(toForm);
}

/** Publie un formulaire. Contenu identique à la dernière version : rien ne change. Sinon, une nouvelle version non validée. */
export async function publishForm(db: Db, ctx: RequestContext, definition: FormDefinition) {
  return withTransaction(db, async (tx) => {
    // Deux publications simultanées du même formulaire : l'une attend l'autre.
    await tx.query("select pg_advisory_xact_lock(hashtext('clinical.form'), hashtext($1))", [
      definition.code,
    ]);
    const departments = new Set((await listDepartments(tx)).map((d) => d.code));
    const acts = await getActs(tx, definition.acts);
    const unknown = [
      ...definition.departments.filter((d) => !departments.has(d)),
      ...definition.acts.filter((a) => !acts.has(a)),
    ];
    if (unknown.length > 0)
      throw new DomainError(
        "unknown_target",
        `Service ou acte absent du catalogue : ${unknown.join(", ")}.`,
        400,
      );
    const last = await tx.query<FormRow & { same: boolean }>(
      `select ${FORM_COLUMNS}, definition = $2::jsonb as same
         from clinical.specialty_forms where code = $1 order by version desc limit 1`,
      [definition.code, JSON.stringify(definition)],
    );
    const old = last.rows[0];
    if (old?.same) return { ...toForm(old), created: false };
    const res = await tx.query<FormRow>(
      `insert into clinical.specialty_forms (code, version, departments, acts, definition, created_by)
       values ($1, $2, $3, $4, $5, $6) returning ${FORM_COLUMNS}`,
      [
        definition.code,
        (old?.version ?? 0) + 1,
        definition.departments,
        definition.acts,
        JSON.stringify(definition),
        ctx.user.id,
      ],
    );
    const form = toForm(res.rows[0] as FormRow);
    await writeAudit(tx, ctx, {
      action: "clinical.form.publish",
      entityType: "specialty_form",
      entityId: definition.code,
      detail: { version: form.version },
    });
    return { ...form, created: true };
  });
}

/** Validation par un médecin référent (son nom et la date), ou retrait du formulaire. Porte sur une version précise. */
export async function updateForm(
  db: Db,
  ctx: RequestContext,
  code: string,
  input: {
    version: number;
    active?: boolean | undefined;
    validation?: { by: string; on: string } | undefined;
  },
) {
  return withTransaction(db, async (tx) => {
    const res = await tx.query<FormRow>(
      `update clinical.specialty_forms
          set active = coalesce($3, active), validated_by = coalesce($4, validated_by),
              validated_on = coalesce($5::date, validated_on)
        where code = $1 and version = $2
          and version = (select max(version) from clinical.specialty_forms where code = $1)
        returning ${FORM_COLUMNS}`,
      [
        code,
        input.version,
        input.active ?? null,
        input.validation?.by ?? null,
        input.validation?.on ?? null,
      ],
    );
    const row = res.rows[0];
    if (!row) throw notFound("Dernière version de ce formulaire");
    await writeAudit(tx, ctx, {
      action: "clinical.form.update",
      entityType: "specialty_form",
      entityId: code,
      detail: { version: row.version, active: row.active, validatedBy: row.validated_by },
    });
    return toForm(row);
  });
}

/* ------------------------------------------------------------------ saisie */

interface Target {
  patientId: string;
  /** Service de l'admission, ou actes du ticket : dit quels formulaires proposer. */
  departments: string[];
  acts: string[];
  open: boolean;
}

async function target(tx: Tx, ctx: RequestContext, subject: Subject, lock: boolean) {
  if (subject.kind === "consultation") {
    const res = await tx.query<{ patient_id: string; encounter_id: string; status: string }>(
      // Verrou : la clôture archive le compte rendu, une réponse ne doit pas arriver juste après.
      `select patient_id, encounter_id, status from clinical.consultations where id = $1 ${lock ? "for update" : ""}`,
      [subject.id],
    );
    const c = res.rows[0];
    if (!c) throw notFound("Consultation");
    const encounter = await getEncounter(tx, c.encounter_id);
    return {
      patientId: c.patient_id,
      departments: [encounter.departmentCode],
      acts: [],
      open: c.status === "draft",
    } satisfies Target;
  }
  const t = await ticketContext(tx, subject.id);
  if (!canServeDepartment(ctx.user.roles, t.ticket.departmentCode))
    throw new DomainError("wrong_department", "Ce ticket concerne un autre service.", 403);
  return {
    patientId: t.patientId,
    departments: [],
    acts: t.items.map((i) => i.actCode),
    // Après la fin de l'acte, une correction reste possible : elle crée une révision, l'ancienne est conservée.
    open: t.ticket.status === "in_progress" || t.ticket.status === "completed",
  } satisfies Target;
}

const subjectColumn = (s: Subject): string =>
  s.kind === "consultation" ? "consultation_id" : "ticket_id";

async function latestRecords(tx: Tx, subject: Subject): Promise<RecordRow[]> {
  const res = await tx.query<RecordRow>(
    `select distinct on (form_code) * from clinical.specialty_records
      where ${subjectColumn(subject)} = $1 order by form_code, revision desc`,
    [subject.id],
  );
  return res.rows;
}

async function versionsOf(tx: Tx | Db, records: RecordRow[]): Promise<Map<string, FormRow>> {
  if (records.length === 0) return new Map();
  const res = await tx.query<FormRow>(
    `select ${FORM_COLUMNS} from clinical.specialty_forms
      where (code, version) in (select * from unnest($1::text[], $2::int[]))`,
    [records.map((r) => r.form_code), records.map((r) => r.form_version)],
  );
  return new Map(res.rows.map((f) => [`${f.code}/${f.version}`, f]));
}

/**
 * Formulaires à montrer : ceux déjà remplis, dans la version remplie, et les formulaires actifs du service ou de l'acte
 * tant que la saisie est ouverte.
 */
export async function formsFor(db: Db, ctx: RequestContext, subject: Subject) {
  return withTransaction(db, async (tx) => {
    const to = await target(tx, ctx, subject, false);
    const records = await latestRecords(tx, subject);
    const versions = await versionsOf(tx, records);
    const filled = records.map((r) => ({
      ...toForm(versions.get(`${r.form_code}/${r.form_version}`) as FormRow),
      record: toRecord(r) as ReturnType<typeof toRecord> | null,
    }));
    const offered = to.open
      ? await tx.query<FormRow>(
          `select ${FORM_COLUMNS} from ${LATEST} f
            where active and (departments && $1::text[] or acts && $2::text[]) and code <> all($3::text[])`,
          [to.departments, to.acts, records.map((r) => r.form_code)],
        )
      : { rows: [] };
    await writeAudit(tx, ctx, {
      action: "specialty.read",
      entityType: subject.kind,
      entityId: subject.id,
      patientId: to.patientId,
    });
    return {
      open: to.open,
      forms: [...filled, ...offered.rows.map((f) => ({ ...toForm(f), record: null }))].sort(
        (a, b) => a.definition.code.localeCompare(b.definition.code),
      ),
    };
  });
}

/**
 * Enregistre les réponses. `expectedRevision` vaut 0 pour une première saisie : si quelqu'un a enregistré entre-temps, rien
 * n'est écrasé (409 record_conflict).
 */
export async function recordForm(
  db: Db,
  ctx: RequestContext,
  subject: Subject,
  formCode: string,
  input: { expectedRevision: number; answers: Record<string, unknown> },
) {
  const conflict = (): DomainError =>
    new DomainError(
      "record_conflict",
      "Cet examen a été modifié par une autre personne. Rechargez-le avant d'enregistrer.",
      409,
    );
  try {
    return await withTransaction(db, async (tx) => {
      const to = await target(tx, ctx, subject, true);
      if (!to.open)
        throw subject.kind === "consultation"
          ? new DomainError(
              "consultation_closed",
              "Cette consultation est clôturée : elle ne se modifie plus.",
              409,
            )
          : new DomainError("not_started", "La prestation doit d'abord être commencée.", 409);
      const last = (await latestRecords(tx, subject)).find((r) => r.form_code === formCode);
      if ((last?.revision ?? 0) !== input.expectedRevision) throw conflict();
      const found = last
        ? (await versionsOf(tx, [last])).get(`${formCode}/${last.form_version}`)
        : (
            await tx.query<FormRow>(
              `select ${FORM_COLUMNS} from ${LATEST} f
                where code = $1 and active and (departments && $2::text[] or acts && $3::text[])`,
              [formCode, to.departments, to.acts],
            )
          ).rows[0];
      if (!found) throw notFound("Formulaire de ce service ou de cet acte");
      const answers = checkAnswers(found.definition, input.answers);
      const res = await tx.query<RecordRow>(
        `insert into clinical.specialty_records
           (patient_id, ${subjectColumn(subject)}, form_code, form_version, revision, answers, recorded_by, recorded_by_name)
         values ($1, $2, $3, $4, $5, $6, $7, $8) returning *`,
        [
          to.patientId,
          subject.id,
          formCode,
          found.version,
          input.expectedRevision + 1,
          JSON.stringify(answers),
          ctx.user.id,
          ctx.user.name,
        ],
      );
      const record = toRecord(res.rows[0] as RecordRow);
      await writeAudit(tx, ctx, {
        action: "specialty.record",
        entityType: subject.kind,
        entityId: subject.id,
        patientId: to.patientId,
        detail: { formCode, version: found.version, revision: record.revision },
      });
      return record;
    });
  } catch (error) {
    const e = error as { code?: string; constraint?: string };
    if (e.code === "23505" && e.constraint?.startsWith("specialty_records_")) throw conflict();
    throw error;
  }
}

/* ------------------------------------------------------------------ fin de prestation */

/**
 * P9-06 : un acte du ticket a un formulaire actif (dernière version) sans aucune réponse enregistrée. Appelée par la route
 * de fin de prestation et non par `orders/service.ts` : ce module importe déjà `orders/service.ts`, l'appel depuis l'autre
 * sens ferait un cycle.
 */
export async function assertTicketReportsPresent(db: Db, ticketId: string): Promise<void> {
  const missing = await withTransaction(db, async (tx) => {
    const t = await ticketContext(tx, ticketId);
    if (t.ticket.status !== "in_progress") return [];
    const actCodes = t.items.map((i) => i.actCode);
    if (actCodes.length === 0) return [];
    const res = await tx.query<{ title: string }>(
      `select f.definition->>'fr' as title from ${LATEST} f
        where f.active and f.acts && $1::text[]
          and not exists (
            select 1 from clinical.specialty_records r where r.ticket_id = $2 and r.form_code = f.code)
        order by f.code`,
      [actCodes, ticketId],
    );
    return res.rows.map((r) => r.title);
  });
  if (missing.length > 0)
    throw new DomainError(
      "result_missing",
      `Compte rendu à enregistrer avant de terminer la prestation : ${missing.join(", ")}.`,
      409,
    );
}

/* ------------------------------------------------------------------ lecture */

export interface FilledForm {
  id: string;
  subject: Subject["kind"];
  titleFr: string;
  titleAr: string;
  revision: number;
  recordedAt: string;
  recordedByName: string | null;
  lines: AnswerLine[];
}

async function describe(tx: Tx | Db, records: RecordRow[]): Promise<FilledForm[]> {
  const versions = await versionsOf(tx, records);
  return records.map((r) => {
    const { definition } = versions.get(`${r.form_code}/${r.form_version}`) as FormRow;
    return {
      id: r.id,
      subject: r.consultation_id ? "consultation" : "ticket",
      titleFr: definition.fr,
      titleAr: definition.ar,
      revision: r.revision,
      recordedAt: r.recorded_at.toISOString(),
      recordedByName: r.recorded_by_name,
      lines: describeAnswers(definition, r.answers),
    };
  });
}

/** Examens spécialisés d'une consultation, pour son compte rendu. */
export const consultationForms = async (tx: Tx, consultationId: string): Promise<FilledForm[]> =>
  describe(tx, await latestRecords(tx, { kind: "consultation", id: consultationId }));

/** Examens et actes spécialisés du patient, tous services confondus, du plus récent au plus ancien (100 au plus). */
export async function patientForms(db: Db, ctx: RequestContext, ref: string) {
  return withTransaction(db, async (tx) => {
    const patient = await survivingPatient(tx, ref);
    const ids = await relatedPatientIds(tx, patient.id);
    const res = await tx.query<RecordRow>(
      `select * from (
         select distinct on (coalesce(consultation_id, ticket_id), form_code) *
           from clinical.specialty_records where patient_id = any($1::uuid[])
          order by coalesce(consultation_id, ticket_id), form_code, revision desc) r
        order by recorded_at desc limit 100`,
      [ids],
    );
    await writeAudit(tx, ctx, {
      action: "specialty.history",
      entityType: "patient",
      entityId: patient.id,
      patientId: patient.id,
    });
    return describe(tx, res.rows);
  });
}

/** Compte rendu imprimable d'un acte technique (français et arabe), construit depuis la révision demandée. */
export async function printRecord(db: Db, ctx: RequestContext, id: string) {
  return withTransaction(db, async (tx) => {
    const res = await tx.query<RecordRow>(
      "select * from clinical.specialty_records where id = $1",
      [id],
    );
    const row = res.rows[0];
    if (!row) throw notFound("Examen");
    const [form] = await describe(tx, [row]);
    const patient = await survivingPatient(tx, row.patient_id);
    await writeAudit(tx, ctx, {
      action: "specialty.print",
      entityType: "specialty_record",
      entityId: id,
      patientId: row.patient_id,
    });
    return {
      html: renderActReport({ form: form as FilledForm, patient }),
    };
  });
}
