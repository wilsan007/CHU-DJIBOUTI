import { createHash } from "node:crypto";
import type {
  AllergyIntolerance,
  CodeableConcept,
  Condition,
  DiagnosticReport,
  Encounter,
  MedicationRequest,
  Observation,
  Patient,
} from "@chu/fhir-types";
import type { exportEncounters } from "../billing/export.ts";
import type { exportAllergies, exportDiagnoses } from "../clinical/export.ts";
import type { exportStays } from "../hospitalization/export.ts";
import type { ExportedPatient } from "../identity/export.ts";
import type { ExportedImagingReport } from "../imaging/export.ts";
import type { ExportedMedication } from "../inpatient/export.ts";
import type { ExportedLabReport, ExportedResult } from "../lab/export.ts";
import type { ExportedLine } from "../prescriptions/export.ts";
import { CHU, hl7, LOINC, UCUM } from "./systems.ts";

/** Traduction des données du CHU en FHIR R4. Fonctions pures : ni base, ni droit, ni audit. */

type RowOf<F extends (...args: never[]) => Promise<unknown[]>> = Awaited<ReturnType<F>>[number];
interface Links {
  /** Dossier conservé, « Patient/… ». */
  subject: string;
  /** Passage ou séjour, « Encounter/… ». */
  encounter?: string | undefined;
}

const patientRef = (l: Links) => ({ reference: l.subject });
const encounterRef = (l: Links) => (l.encounter ? { encounter: { reference: l.encounter } } : {});
/** Un code saisi à la main peut contenir des espaces en trop, que la norme refuse. */
const clean = (code: string): string => code.trim().replace(/\s+/g, " ");
const concept = (system: string, code: string, text?: string): CodeableConcept => ({
  coding: [{ system, code: clean(code) }],
  ...(text ? { text } : {}),
});

/* ------------------------------------------------------------------ patient */

/**
 * Dossier conservé. Âge estimé : l'année seule, avec une marque ; le 1er juillet gardé en base est un repère de calcul,
 * jamais une date de naissance. Le téléphone, les notes et un décès éventuel ne sortent pas.
 */
export function toPatient({ patient: p, merged }: ExportedPatient): Patient {
  return {
    resourceType: "Patient",
    id: p.id,
    identifier: [
      {
        use: p.kind === "provisional" ? "temp" : "usual",
        system: CHU.patientNumber,
        value: p.identifier,
      },
      ...merged.map((m) => ({
        use: "old" as const,
        system: CHU.patientNumber,
        value: m.identifier,
      })),
    ],
    active: true,
    ...(p.familyName || p.givenName
      ? {
          name: [
            {
              ...(p.familyName ? { family: p.familyName } : {}),
              ...(p.givenName ? { given: [p.givenName] } : {}),
            },
          ],
        }
      : {}),
    gender: p.sex ?? "unknown",
    ...(p.birthDate ? { birthDate: p.ageEstimated ? p.birthDate.slice(0, 4) : p.birthDate } : {}),
    ...(p.birthDate && p.ageEstimated
      ? { _birthDate: { extension: [{ url: CHU.ageEstimated, valueBoolean: true }] } }
      : {}),
    ...(merged.length > 0
      ? {
          link: merged.map((m) => ({
            other: { reference: `Patient/${m.id}` },
            type: "replaces" as const,
          })),
        }
      : {}),
  };
}

/* ------------------------------------------------------------------ passages et séjours */

const encounterClass = (code: "AMB" | "EMER" | "IMP") => ({ system: hl7("v3-ActCode"), code });

export function toEncounter(
  e: RowOf<typeof exportEncounters>,
  l: Links,
  departmentLabel: string | undefined,
): Encounter {
  return {
    resourceType: "Encounter",
    id: e.id,
    status: e.status === "open" ? "in-progress" : "finished",
    class: encounterClass(e.departmentCode === "URG" ? "EMER" : "AMB"),
    serviceType: concept(CHU.department, e.departmentCode, departmentLabel),
    subject: patientRef(l),
    period: { start: e.openedAt, ...(e.closedAt ? { end: e.closedAt } : {}) },
  };
}

const STAY_STATUS = {
  awaiting_payment: "planned",
  admitted: "in-progress",
  discharge_pending: "in-progress",
  discharged: "finished",
  cancelled: "cancelled",
} as const;
export const toStayEncounter = (s: RowOf<typeof exportStays>, l: Links): Encounter => ({
  resourceType: "Encounter",
  id: s.id,
  identifier: [{ system: CHU.stayNumber, value: s.number }],
  status: STAY_STATUS[s.status],
  class: encounterClass("IMP"),
  subject: patientRef(l),
  ...(s.admittedAt
    ? { period: { start: s.admittedAt, ...(s.exitedAt ? { end: s.exitedAt } : {}) } }
    : {}),
  partOf: { reference: `Encounter/${s.encounterId}` },
});

/* ------------------------------------------------------------------ constantes et résultats */

/** Nom et unité UCUM des constantes du catalogue. Leur code LOINC n'est pas dans le catalogue : il n'est donc pas donné. */
const VITALS: Record<string, { label: string; unit: string; ucum: string }> = {
  weight: { label: "Poids", unit: "kg", ucum: "kg" },
  height: { label: "Taille", unit: "cm", ucum: "cm" },
  systolic: { label: "Pression artérielle systolique", unit: "mmHg", ucum: "mm[Hg]" },
  diastolic: { label: "Pression artérielle diastolique", unit: "mmHg", ucum: "mm[Hg]" },
  temperature: { label: "Température", unit: "°C", ucum: "Cel" },
  pulse: { label: "Pouls", unit: "/min", ucum: "/min" },
  spo2: { label: "Saturation en oxygène", unit: "%", ucum: "%" },
};

export interface VitalSource {
  kind: string;
  value: number;
  unit: string;
  observedAt: string;
}
export function toVital(id: string, v: VitalSource, l: Links): Observation {
  const known = VITALS[v.kind];
  return {
    resourceType: "Observation",
    id,
    status: "final",
    category: [concept(hl7("observation-category"), "vital-signs")],
    code: concept(CHU.vital, v.kind, known?.label ?? v.kind),
    subject: patientRef(l),
    ...encounterRef(l),
    effectiveDateTime: v.observedAt,
    valueQuantity: {
      value: v.value,
      ...(known ? { unit: known.unit, system: UCUM, code: known.ucum } : { unit: v.unit }),
    },
  };
}

const FLAGS = {
  normal: "N",
  low: "L",
  high: "H",
  critical_low: "LL",
  critical_high: "HH",
} as const;

export function toLabObservation(id: string, r: ExportedResult, l: Links): Observation {
  // L'unité du catalogue est un texte libre : elle est donnée telle quelle, sans code UCUM supposé.
  const quantity = (value: number) => ({ value, ...(r.unit ? { unit: r.unit } : {}) });
  return {
    resourceType: "Observation",
    id,
    status: "final",
    category: [concept(hl7("observation-category"), "laboratory")],
    code: {
      coding: [
        { system: LOINC, code: r.loinc },
        { system: CHU.labTest, code: clean(r.testCode) },
      ],
      text: r.label,
    },
    subject: patientRef(l),
    ...encounterRef(l),
    effectiveDateTime: r.collectedAt,
    issued: r.validatedAt,
    ...(typeof r.value === "number"
      ? { valueQuantity: quantity(r.value) }
      : { valueString: r.value }),
    ...(r.flag === "none"
      ? {}
      : { interpretation: [concept(hl7("v3-ObservationInterpretation"), FLAGS[r.flag])] }),
    ...(r.refLow === null && r.refHigh === null
      ? {}
      : {
          referenceRange: [
            {
              ...(r.refLow === null ? {} : { low: quantity(r.refLow) }),
              ...(r.refHigh === null ? {} : { high: quantity(r.refHigh) }),
            },
          ],
        }),
  };
}

/* ------------------------------------------------------------------ diagnostics et allergies */

/** Identifiant stable qui ne montre pas le diagnostic : il se retrouve dans les adresses, les journaux et l'audit. */
export const conditionId = (consultationId: string, code: string): string =>
  `${consultationId}-${createHash("sha256").update(`${consultationId}|${code}`).digest("hex").slice(0, 16)}`;

export const toCondition = (
  id: string,
  d: RowOf<typeof exportDiagnoses>,
  l: Links & { encounter: string },
): Condition => ({
  resourceType: "Condition",
  id,
  category: [concept(hl7("condition-category"), "encounter-diagnosis")],
  code: concept(CHU.diagnosis, d.code, d.label),
  subject: patientRef(l),
  encounter: { reference: l.encounter },
  recordedDate: d.recordedAt,
});

const SEVERITY = { mild: "légère", moderate: "modérée", severe: "sévère" } as const;
/** La gravité FHIR décrit une réaction, avec ses signes, que le CHU n'enregistre pas : elle est donnée en note. */
export const toAllergy = (a: RowOf<typeof exportAllergies>, l: Links): AllergyIntolerance => ({
  resourceType: "AllergyIntolerance",
  id: a.id,
  clinicalStatus: concept(hl7("allergyintolerance-clinical"), "active"),
  code: concept(CHU.allergyClass, a.substanceClass, a.label),
  patient: patientRef(l),
  recordedDate: a.recordedAt,
  ...(a.severity === "unknown"
    ? {}
    : { note: [{ text: `Gravité enregistrée : ${SEVERITY[a.severity]}.` }] }),
});

/* ------------------------------------------------------------------ prescriptions */

const ROUTES = {
  oral: "Voie orale",
  injectable: "Voie injectable",
  cutaneous: "Voie cutanée",
  other: "Autre voie",
} as const;
const LINE_STATUS = {
  pending: "active",
  partially_dispensed: "active",
  dispensed: "completed",
  superseded: "stopped",
  cancelled: "cancelled",
} as const;
const french = (n: number): string => String(n).replace(".", ",");

export function toPrescribedLine(id: string, m: ExportedLine, l: Links): MedicationRequest {
  return {
    resourceType: "MedicationRequest",
    id,
    status: LINE_STATUS[m.status],
    intent: "order",
    category: [concept(hl7("medicationrequest-category"), "outpatient")],
    medicationCodeableConcept: concept(CHU.drug, m.drugCode, `${m.dci} ${m.form} ${m.strength}`),
    subject: patientRef(l),
    ...encounterRef(l),
    authoredOn: m.signedAt,
    groupIdentifier: { system: CHU.prescriptionNumber, value: m.number },
    dosageInstruction: [
      {
        text: `${french(m.dose)} (${m.form}) par prise, ${m.perDay} fois par jour, pendant ${m.days} jour${m.days > 1 ? "s" : ""}.`,
        timing: {
          repeat: {
            boundsDuration: { value: m.days, unit: "jour", system: UCUM, code: "d" },
            frequency: m.perDay,
            period: 1,
            periodUnit: "d",
          },
        },
        route: concept(CHU.route, m.route, ROUTES[m.route]),
        doseAndRate: [{ doseQuantity: { value: m.dose, unit: m.form } }],
      },
    ],
    dispenseRequest: { quantity: { value: m.quantity, unit: m.form } },
  };
}

export function toStayMedication(
  id: string,
  m: ExportedMedication,
  l: Links,
  now: Date,
): MedicationRequest {
  const ended = m.endsAt !== null && Date.parse(m.endsAt) <= now.getTime();
  const when = m.asNeeded ? "si besoin" : `à ${m.times.join(", ")}`;
  return {
    resourceType: "MedicationRequest",
    id,
    status: m.stopped ? "stopped" : ended ? "completed" : "active",
    intent: "order",
    category: [concept(hl7("medicationrequest-category"), "inpatient")],
    medicationCodeableConcept: concept(CHU.drug, m.drugCode, m.label),
    subject: patientRef(l),
    ...encounterRef(l),
    authoredOn: m.prescribedAt,
    dosageInstruction: [
      {
        text: [`${french(m.dose)} unité(s) par prise, ${when}.`, m.instructions?.trim()]
          .filter(Boolean)
          .join(" "),
        timing: {
          repeat: {
            boundsPeriod: { start: m.startsAt, ...(m.endsAt ? { end: m.endsAt } : {}) },
            ...(m.asNeeded ? {} : { timeOfDay: m.times.map((t) => `${t}:00`) }),
          },
        },
        asNeededBoolean: m.asNeeded,
        route: concept(CHU.route, m.route, ROUTES[m.route]),
        doseAndRate: [{ doseQuantity: { value: m.dose } }],
      },
    ],
  };
}

/* ------------------------------------------------------------------ comptes rendus */

export const toLabReport = (
  id: string,
  r: ExportedLabReport,
  l: Links,
  observationId: (resultId: string) => string,
): DiagnosticReport => ({
  resourceType: "DiagnosticReport",
  id,
  identifier: [{ system: CHU.labNumber, value: r.number }],
  status: r.complete ? "final" : "partial",
  category: [concept(hl7("v2-0074"), "LAB")],
  code: { text: "Analyses de laboratoire" },
  subject: patientRef(l),
  ...encounterRef(l),
  issued: r.issuedAt,
  result: r.resultIds.map((x) => ({ reference: `Observation/${observationId(x)}` })),
});

export const toImagingReport = (
  id: string,
  r: ExportedImagingReport,
  l: Links,
): DiagnosticReport => ({
  resourceType: "DiagnosticReport",
  id,
  identifier: [{ system: CHU.imagingNumber, value: r.number }],
  status: r.version > 1 ? "amended" : "final",
  category: [{ text: "Imagerie" }],
  code: concept(CHU.act, r.actCode, r.label),
  subject: patientRef(l),
  ...encounterRef(l),
  ...(r.performedAt ? { effectiveDateTime: r.performedAt } : {}),
  issued: r.reportedAt,
  conclusion: r.conclusion,
  presentedForm: [
    {
      contentType: "text/plain; charset=utf-8",
      title: "Compte rendu",
      data: Buffer.from(`${r.findings}\n\nConclusion : ${r.conclusion}`, "utf8").toString("base64"),
    },
  ],
});
