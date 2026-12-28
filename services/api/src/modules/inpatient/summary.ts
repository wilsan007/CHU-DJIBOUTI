import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { esc } from "../../common/html.ts";
import { localDate } from "../../common/time.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { requireDiagnosis } from "../catalog/clinical.ts";
import { stayRef } from "../hospitalization/service.ts";
import { isDeceased, patientSummaries } from "../identity/interface.ts";

export const OUTCOMES = ["home", "transfer", "against_advice", "death"] as const;
type Outcome = (typeof OUTCOMES)[number];

export interface SummaryInput {
  version: number;
  reason: string;
  course: string;
  conditionAtExit: string;
  treatmentAtExit: string;
  followUp: string;
  diagnosisCodes: string[];
  outcome?: Outcome | undefined;
}

interface Row {
  id: string;
  stay_id: string;
  patient_id: string;
  reason: string;
  course: string;
  condition_at_exit: string;
  treatment_at_exit: string;
  follow_up: string;
  diagnosis_codes: string[];
  outcome: Outcome | null;
  status: "draft" | "signed";
  version: number;
  signed_by_name: string | null;
  signed_at: Date | null;
}

async function view(tx: Tx | Db, r: Row) {
  const diagnoses = [];
  for (const code of r.diagnosis_codes) diagnoses.push(await requireDiagnosis(tx, code));
  return {
    reason: r.reason,
    course: r.course,
    conditionAtExit: r.condition_at_exit,
    treatmentAtExit: r.treatment_at_exit,
    followUp: r.follow_up,
    diagnoses,
    outcome: r.outcome,
    status: r.status,
    version: r.version,
    signedBy: r.signed_by_name,
    signedAt: r.signed_at?.toISOString() ?? null,
  };
}
const find = async (tx: Tx | Db, stayId: string, lock = false): Promise<Row | undefined> =>
  (
    await tx.query<Row>(
      `select * from inpatient.discharge_summaries where stay_id = $1${lock ? " for update" : ""}`,
      [stayId],
    )
  ).rows[0];

/** Compte rendu du séjour, ou `null` s'il n'est pas commencé. */
export async function getSummary(db: Db, ctx: RequestContext, stayId: string) {
  return withTransaction(db, async (tx) => {
    const stay = await stayRef(tx, stayId);
    const row = await find(tx, stayId);
    await writeAudit(tx, ctx, {
      action: "inpatient.summary-read",
      entityType: "stay",
      entityId: stayId,
      patientId: stay.patientId,
    });
    return row ? view(tx, row) : null;
  });
}

/** Interface pour les repas : séjours dont le compte rendu signé dit que le patient est décédé (le lit peut être encore occupé). */
export async function deceasedStays(tx: Tx | Db, stayIds: readonly string[]): Promise<Set<string>> {
  const res = await tx.query<{ stay_id: string }>(
    `select stay_id from inpatient.discharge_summaries
      where stay_id = any($1::uuid[]) and status = 'signed' and outcome = 'death'`,
    [stayIds],
  );
  return new Set(res.rows.map((r) => r.stay_id));
}

const conflict = () =>
  new DomainError(
    "version_conflict",
    "Ce compte rendu a été modifié entre-temps : rechargez-le avant d'enregistrer.",
    409,
  );

export async function saveSummary(
  db: Db,
  ctx: RequestContext,
  stayId: string,
  input: SummaryInput,
) {
  return withTransaction(db, async (tx) => {
    const stay = await stayRef(tx, stayId);
    if (stay.status === "awaiting_payment" || stay.status === "cancelled")
      throw new DomainError("stay_not_admitted", "Ce patient n'a pas été hospitalisé.", 409);
    for (const code of input.diagnosisCodes) await requireDiagnosis(tx, code);
    const values = [
      stayId,
      input.reason,
      input.course,
      input.conditionAtExit,
      input.treatmentAtExit,
      input.followUp,
      [...new Set(input.diagnosisCodes)],
      input.outcome ?? null,
      ctx.user.id,
    ];
    const old = await find(tx, stayId, true);
    if (old?.status === "signed")
      throw new DomainError(
        "already_signed",
        "Ce compte rendu est signé : il ne change plus.",
        409,
      );
    if ((old?.version ?? 0) !== input.version) throw conflict();
    const res = await tx.query<Row>(
      old
        ? `update inpatient.discharge_summaries
              set reason = $2, course = $3, condition_at_exit = $4, treatment_at_exit = $5, follow_up = $6,
                  diagnosis_codes = $7, outcome = $8, updated_by = $9, updated_at = now(), version = version + 1
            where stay_id = $1 returning *`
        : `insert into inpatient.discharge_summaries
             (stay_id, reason, course, condition_at_exit, treatment_at_exit, follow_up, diagnosis_codes, outcome,
              updated_by, patient_id)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) on conflict (stay_id) do nothing returning *`,
      old ? values : [...values, stay.patientId],
    );
    const row = res.rows[0];
    if (!row) throw conflict();
    await writeAudit(tx, ctx, {
      action: "inpatient.summary-save",
      entityType: "stay",
      entityId: stayId,
      patientId: stay.patientId,
      detail: { version: row.version },
    });
    return view(tx, row);
  });
}

export async function signSummary(db: Db, ctx: RequestContext, stayId: string, version: number) {
  return withTransaction(db, async (tx) => {
    const old = await find(tx, stayId, true);
    if (!old) throw notFound("Compte rendu");
    if (old.status === "signed")
      throw new DomainError("already_signed", "Ce compte rendu est déjà signé.", 409);
    if (old.version !== version) throw conflict();
    if (
      !old.course.trim() ||
      !old.condition_at_exit.trim() ||
      !old.outcome ||
      old.diagnosis_codes.length === 0
    )
      throw new DomainError(
        "summary_incomplete",
        "Avant de signer : évolution, état à la sortie, mode de sortie et au moins un diagnostic.",
        400,
      );
    // Le mode de sortie et la déclaration de décès disent la même chose.
    const dead = old.outcome === "death";
    if (dead && !(await isDeceased(tx, old.patient_id)))
      throw new DomainError(
        "death_not_declared",
        "Le décès n'est pas déclaré : déclarez-le d'abord, puis signez le compte rendu.",
        409,
      );
    if (!dead && (await stayRef(tx, stayId)).endedByDeath)
      throw new DomainError(
        "stay_ended_by_death",
        "Ce séjour s'est terminé par un décès : choisissez « Décès » comme mode de sortie.",
        409,
      );
    const res = await tx.query<Row>(
      `update inpatient.discharge_summaries
          set status = 'signed', signed_by = $2, signed_by_name = $3, signed_at = now()
        where stay_id = $1 returning *`,
      [stayId, ctx.user.id, ctx.user.name],
    );
    await writeAudit(tx, ctx, {
      action: "inpatient.summary-sign",
      entityType: "stay",
      entityId: stayId,
      patientId: old.patient_id,
    });
    return view(tx, res.rows[0] as Row);
  });
}

const OUTCOME: Record<Outcome, { fr: string; ar: string }> = {
  home: { fr: "Retour à domicile", ar: "العودة إلى المنزل" },
  transfer: { fr: "Transfert", ar: "نقل إلى مؤسسة أخرى" },
  against_advice: { fr: "Sortie contre avis médical", ar: "خروج ضد المشورة الطبية" },
  death: { fr: "Décès", ar: "وفاة" },
};
/** Texte saisi : les retours à la ligne du médecin sont gardés. */
const text = (s: string): string => (s.trim() ? esc(s).replace(/\n/g, "<br>") : "—");

/** Compte rendu imprimable, titres en français et en arabe ; le texte reste dans la langue du médecin. */
export async function printSummary(db: Db, ctx: RequestContext, stayId: string): Promise<string> {
  return withTransaction(db, async (tx) => {
    const row = await find(tx, stayId);
    if (!row) throw notFound("Compte rendu");
    if (row.status !== "signed")
      throw new DomainError("not_signed", "Signez le compte rendu avant de l'imprimer.", 409);
    const s = await view(tx, row);
    const stay = await stayRef(tx, stayId);
    const p = (await patientSummaries(tx, [row.patient_id])).get(row.patient_id);
    await writeAudit(tx, ctx, {
      action: "inpatient.summary-print",
      entityType: "stay",
      entityId: stayId,
      patientId: row.patient_id,
    });
    const section = (fr: string, ar: string, body: string) =>
      `<h3>${fr} <span dir="rtl" lang="ar">· ${ar}</span></h3><p dir="auto">${body}</p>`;
    const o = s.outcome ? OUTCOME[s.outcome] : null;
    return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Compte rendu d'hospitalisation ${esc(stay.number)}</title></head><body>
<h2>CHU Djibouti — Compte rendu d'hospitalisation ${esc(stay.number)}</h2><h2 dir="rtl" lang="ar">مستشفى جيبوتي الجامعي — تقرير الإقامة</h2>
<p>Patient · المريض : ${esc(p?.name ?? "—")} (${esc(p?.identifier ?? "—")})<br>Entrée · الدخول : ${stay.admittedAt ? esc(localDate(stay.admittedAt)) : "—"}</p>
${section("Motif d'hospitalisation", "سبب الإدخال", text(s.reason))}
${section("Évolution", "التطور", text(s.course))}
${section("Diagnostics (CIM-10)", "التشخيصات", s.diagnoses.map((d) => `${esc(d.code)} · ${esc(d.labelFr)} · <span dir="rtl">${esc(d.labelAr)}</span>`).join("<br>"))}
${section("État à la sortie", "الحالة عند الخروج", text(s.conditionAtExit))}
${section("Mode de sortie", "طريقة الخروج", o ? `${esc(o.fr)} · ${o.ar}` : "—")}
${section("Traitement de sortie", "العلاج عند الخروج", text(s.treatmentAtExit))}
${section("Suivi", "المتابعة", text(s.followUp))}
<p>Signé par · الموقّع : ${esc(s.signedBy ?? "—")} — ${s.signedAt ? esc(localDate(new Date(s.signedAt))) : ""}</p>
</body></html>`;
  });
}
