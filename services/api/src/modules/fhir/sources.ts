import type { Resource, ResourceType } from "@chu/fhir-types";
import type { ExportScope } from "../../common/export.ts";
import type { Tx } from "../../db.ts";
import { exportEncounters } from "../billing/export.ts";
import { listDepartments } from "../catalog/service.ts";
import {
  consultationEncounters,
  exportAllergies,
  exportConsultationVitals,
  exportDiagnoses,
} from "../clinical/export.ts";
import { exportEmergencyVitals } from "../emergency/export.ts";
import { exportStays, stayEncounters } from "../hospitalization/export.ts";
import { exportImagingReports } from "../imaging/export.ts";
import { exportStayMedications } from "../inpatient/export.ts";
import { exportLabReports, exportValidatedResults } from "../lab/export.ts";
import { exportNursingVitals } from "../nursing/export.ts";
import { orderEncounters } from "../orders/export.ts";
import { exportPrescriptionLines } from "../prescriptions/export.ts";
import type { FhirConfig } from "./config.ts";
import {
  conditionId,
  toAllergy,
  toCondition,
  toEncounter,
  toImagingReport,
  toLabObservation,
  toLabReport,
  toPrescribedLine,
  toStayEncounter,
  toStayMedication,
  toVital,
  type VitalSource,
} from "./map.ts";
import { exportableEncounters, isMentalHealthCode } from "./sensitive.ts";

/** Un élément à exporter : la ressource n'est écrite qu'une fois l'élément retenu et le dossier conservé connu. */
export interface Item {
  id: string;
  patientId: string;
  /** Date qui ne change plus : l'ordre des pages reste le même quand des lignes s'ajoutent. */
  date: string;
  build: (subject: string) => Resource;
}
interface Draft extends Item {
  /** Passage dont dépend l'élément ; indéfini s'il est introuvable (l'élément est alors retenu). */
  gate: string | undefined;
}
type Loader = (tx: Tx, cfg: FhirConfig, target: Target) => Promise<Item[]>;

/** Tous les éléments de ces dossiers, ou celui qui porte cet identifiant FHIR. */
export type Target = { patientIds: readonly string[] } | { fhirId: string };

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const BIGINT = "\\d{1,18}";
/** Une source : la forme de ses identifiants dit quel module interroger, et avec quel identifiant interne. */
const scopeFor = (target: Target, form: RegExp): ExportScope | null => {
  if ("patientIds" in target) return target;
  const id = form.exec(target.fhirId)?.[1];
  return id ? { id } : null;
};
async function from<T>(
  tx: Tx,
  target: Target,
  form: RegExp,
  read: (tx: Tx, scope: ExportScope) => Promise<T[]>,
): Promise<T[]> {
  const scope = scopeFor(target, form);
  return scope ? read(tx, scope) : [];
}
const plain = new RegExp(`^(${UUID})$`);
const prefixed = (prefix: string, id = UUID, suffix = ""): RegExp =>
  new RegExp(`^${prefix}-(${id})${suffix}$`);

/** Retire tout ce qui dépend d'un passage qui ne peut pas sortir. */
async function allowed(tx: Tx, drafts: Draft[]): Promise<Item[]> {
  const open = await exportableEncounters(
    tx,
    drafts.flatMap((d) => (d.gate ? [d.gate] : [])),
  );
  return drafts.filter((d) => d.gate !== undefined && open.has(d.gate));
}
const encounter = (id: string): string => `Encounter/${id}`;
const labId = (id: string): string => `lab-${id}`;

const encounters: Loader = async (tx, _cfg, target) => {
  const labels = new Map((await listDepartments(tx)).map((d) => [d.code, d.nameFr]));
  const visits = await from(tx, target, plain, exportEncounters);
  const stays = await from(tx, target, plain, exportStays);
  return allowed(tx, [
    ...visits.map((e) => ({
      id: e.id,
      patientId: e.patientId,
      date: e.openedAt,
      gate: e.id,
      build: (subject: string) => toEncounter(e, { subject }, labels.get(e.departmentCode)),
    })),
    ...stays.map((s) => ({
      id: s.id,
      patientId: s.patientId,
      date: s.createdAt,
      gate: s.encounterId,
      build: (subject: string) => toStayEncounter(s, { subject }),
    })),
  ]);
};

const observations: Loader = async (tx, cfg, target) => {
  const consulted = await from(tx, target, prefixed("vc", BIGINT), exportConsultationVitals);
  const nursed = await from(tx, target, prefixed("vs", UUID, "-[a-z0-9]+"), exportNursingVitals);
  const urgent = await from(tx, target, prefixed("vu", UUID, "-[a-z0-9]+"), exportEmergencyVitals);
  const results = cfg.labResults
    ? await from(tx, target, prefixed("lab", BIGINT), exportValidatedResults)
    : [];
  const stays = await stayEncounters(
    tx,
    nursed.map((n) => n.stayId),
  );
  const orders = await orderEncounters(
    tx,
    results.map((r) => r.orderId),
  );
  const vital = (
    id: string,
    v: VitalSource & { patientId: string },
    gate: string | undefined,
    link = gate,
  ): Draft => ({
    id,
    patientId: v.patientId,
    date: v.observedAt,
    gate,
    build: (subject) => toVital(id, v, { subject, encounter: link && encounter(link) }),
  });
  return allowed(tx, [
    ...consulted.map((v) => vital(`vc-${v.id}`, v, v.encounterId)),
    ...nursed.map((v) => vital(`vs-${v.recordId}-${v.kind}`, v, stays.get(v.stayId), v.stayId)),
    ...urgent.map((v) => vital(`vu-${v.recordId}-${v.kind}`, v, v.encounterId)),
    ...results.map((r): Draft => {
      const gate = orders.get(r.orderId);
      return {
        id: labId(r.id),
        patientId: r.patientId,
        date: r.validatedAt,
        gate,
        build: (subject) =>
          toLabObservation(labId(r.id), r, { subject, encounter: gate && encounter(gate) }),
      };
    }),
  ]);
};

const conditions: Loader = async (tx, _cfg, target) => {
  const rows = await from(tx, target, new RegExp(`^(${UUID})-[0-9a-f]{16}$`), exportDiagnoses);
  return allowed(
    tx,
    rows
      .filter((d) => !isMentalHealthCode(d.code))
      .map((d) => {
        const id = conditionId(d.consultationId, d.code);
        return {
          id,
          patientId: d.patientId,
          date: d.recordedAt,
          gate: d.encounterId,
          build: (subject) => toCondition(id, d, { subject, encounter: encounter(d.encounterId) }),
        };
      }),
  );
};

/** Une allergie concerne le patient, pas un passage : elle sort toujours, car l'ignorer serait dangereux. */
const allergies: Loader = async (tx, _cfg, target) =>
  (await from(tx, target, plain, exportAllergies)).map((a) => ({
    id: a.id,
    patientId: a.patientId,
    date: a.recordedAt,
    build: (subject) => toAllergy(a, { subject }),
  }));

const medications: Loader = async (tx, _cfg, target) => {
  const lines = await from(tx, target, prefixed("rx", UUID, "-\\d{1,4}"), exportPrescriptionLines);
  const given = await from(tx, target, prefixed("tx"), exportStayMedications);
  const consultations = await consultationEncounters(tx, [
    ...new Set(lines.map((m) => m.consultationId)),
  ]);
  const stays = await stayEncounters(tx, [...new Set(given.map((m) => m.stayId))]);
  const now = new Date();
  return allowed(tx, [
    ...lines.map((m): Draft => {
      const id = `rx-${m.prescriptionId}-${m.lineNo}`;
      const gate = consultations.get(m.consultationId);
      return {
        id,
        patientId: m.patientId,
        date: m.signedAt,
        gate,
        build: (subject) =>
          toPrescribedLine(id, m, { subject, encounter: gate && encounter(gate) }),
      };
    }),
    ...given.map((m): Draft => {
      const id = `tx-${m.id}`;
      return {
        id,
        patientId: m.patientId,
        date: m.prescribedAt,
        gate: stays.get(m.stayId),
        build: (subject) =>
          toStayMedication(id, m, { subject, encounter: encounter(m.stayId) }, now),
      };
    }),
  ]);
};

const reports: Loader = async (tx, cfg, target) => {
  const analyses = cfg.labResults ? await from(tx, target, prefixed("lab"), exportLabReports) : [];
  const exams = await from(tx, target, prefixed("img"), exportImagingReports);
  const orders = await orderEncounters(tx, [
    ...new Set([...analyses, ...exams].map((r) => r.orderId)),
  ]);
  const draft = (
    id: string,
    r: { patientId: string; createdAt: string; orderId: string },
    build: (links: { subject: string; encounter: string | undefined }) => Resource,
  ): Draft => {
    const gate = orders.get(r.orderId);
    return {
      id,
      patientId: r.patientId,
      date: r.createdAt,
      gate,
      build: (subject) => build({ subject, encounter: gate && encounter(gate) }),
    };
  };
  return allowed(tx, [
    ...analyses.map((r) => draft(labId(r.id), r, (l) => toLabReport(labId(r.id), r, l, labId))),
    ...exams.map((r) => draft(`img-${r.id}`, r, (l) => toImagingReport(`img-${r.id}`, r, l))),
  ]);
};

/** `Patient` n'est pas ici : son dossier se lit par le module identité (`service.ts`). */
export const LOADERS: Record<Exclude<ResourceType, "Patient">, Loader> = {
  Encounter: encounters,
  Observation: observations,
  Condition: conditions,
  AllergyIntolerance: allergies,
  MedicationRequest: medications,
  DiagnosticReport: reports,
};
