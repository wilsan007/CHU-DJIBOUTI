import { z } from "zod";

/**
 * Ressources FHIR R4 (4.0.1) réduites aux champs que le CHU exporte. Objets stricts : un champ non prévu est refusé.
 * Contrôle interne seulement ; il ne remplace pas le validateur officiel de HL7.
 */
export const FHIR_VERSION = "4.0.1";

/* ------------------------------------------------------------------ types simples */

const text = z.string().refine((s) => s.trim() !== "", "texte vide");
export const FhirId = z.string().regex(/^[A-Za-z0-9\-.]{1,64}$/, "identifiant FHIR invalide");
const code = z.string().regex(/^\S+( \S+)*$/, "code FHIR invalide");
const uri = z.string().regex(/^[a-z][a-z0-9+.-]*:\S+$/i, "adresse absolue attendue");
const url = z.string().regex(/^https?:\/\/\S+$/, "adresse http attendue");

const realDate = (s: string): boolean => {
  const [y, m = "01", d = "01"] = s.split("-");
  const full = `${y}-${m}-${d}`;
  const at = new Date(`${full}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === full;
};
/** Date FHIR : l'année seule, ou l'année et le mois, sont permis quand le jour n'est pas connu. */
export const FhirDate = z
  .string()
  .regex(/^[1-9]\d{3}(-\d{2}(-\d{2})?)?$/, "date invalide")
  .refine(realDate, "date inexistante");
/** Instant complet, avec son fuseau. */
const Instant = z.iso.datetime({ offset: true });

/* ------------------------------------------------------------------ types composés */

export const Coding = z.strictObject({
  system: uri,
  code,
  display: text.optional(),
});
export const CodeableConcept = z
  .strictObject({ coding: z.array(Coding).min(1).optional(), text: text.optional() })
  .refine((c) => c.coding !== undefined || c.text !== undefined, "concept vide");
export const Identifier = z.strictObject({
  use: z.enum(["usual", "official", "temp", "secondary", "old"]).optional(),
  system: uri,
  value: text,
});
const reference = (...types: [string, ...string[]]) =>
  z.strictObject({
    reference: z
      .string()
      .regex(
        new RegExp(`^(${types.join("|")})/[A-Za-z0-9\\-.]{1,64}$`),
        `référence attendue vers ${types.join(" ou ")}`,
      ),
  });
const PatientReference = reference("Patient");
const EncounterReference = reference("Encounter");
export const Period = z
  .strictObject({ start: Instant.optional(), end: Instant.optional() })
  .refine((p) => p.start !== undefined || p.end !== undefined, "période vide")
  .refine(
    (p) => !p.start || !p.end || Date.parse(p.start) <= Date.parse(p.end),
    "la fin précède le début",
  );
export const Quantity = z
  .strictObject({
    value: z.number(),
    unit: text.optional(),
    system: uri.optional(),
    code: code.optional(),
  })
  // Règle qty-3 de la norme : un code d'unité a toujours son système.
  .refine((q) => q.code === undefined || q.system !== undefined, "code d'unité sans système");
const Annotation = z.strictObject({ text });

/* ------------------------------------------------------------------ ressources */

export const PatientResource = z.strictObject({
  resourceType: z.literal("Patient"),
  id: FhirId,
  identifier: z.array(Identifier).min(1),
  active: z.boolean(),
  name: z
    .array(
      z
        .strictObject({ family: text.optional(), given: z.array(text).min(1).optional() })
        .refine((n) => n.family !== undefined || n.given !== undefined, "nom vide"),
    )
    .min(1)
    .optional(),
  gender: z.enum(["male", "female", "other", "unknown"]),
  birthDate: FhirDate.optional(),
  _birthDate: z
    .strictObject({
      extension: z.array(z.strictObject({ url: uri, valueBoolean: z.boolean() })).min(1),
    })
    .optional(),
  link: z
    .array(z.strictObject({ other: PatientReference, type: z.enum(["replaces", "seealso"]) }))
    .min(1)
    .optional(),
});

export const EncounterResource = z.strictObject({
  resourceType: z.literal("Encounter"),
  id: FhirId,
  identifier: z.array(Identifier).min(1).optional(),
  status: z.enum(["planned", "in-progress", "finished", "cancelled"]),
  class: Coding,
  serviceType: CodeableConcept.optional(),
  subject: PatientReference,
  period: Period.optional(),
  partOf: EncounterReference.optional(),
});

export const ObservationResource = z
  .strictObject({
    resourceType: z.literal("Observation"),
    id: FhirId,
    status: z.literal("final"),
    category: z.array(CodeableConcept).min(1),
    code: CodeableConcept,
    subject: PatientReference,
    encounter: EncounterReference.optional(),
    effectiveDateTime: Instant,
    issued: Instant.optional(),
    valueQuantity: Quantity.optional(),
    valueString: text.optional(),
    interpretation: z.array(CodeableConcept).min(1).optional(),
    referenceRange: z
      .array(
        z
          .strictObject({ low: Quantity.optional(), high: Quantity.optional() })
          // Règle obs-3 de la norme.
          .refine((r) => r.low !== undefined || r.high !== undefined, "intervalle vide"),
      )
      .min(1)
      .optional(),
  })
  .refine(
    (o) => (o.valueQuantity === undefined) !== (o.valueString === undefined),
    "une valeur, et une seule",
  );

export const ConditionResource = z.strictObject({
  resourceType: z.literal("Condition"),
  id: FhirId,
  category: z.array(CodeableConcept).min(1),
  code: CodeableConcept,
  subject: PatientReference,
  encounter: EncounterReference,
  recordedDate: Instant,
});

export const AllergyIntoleranceResource = z.strictObject({
  resourceType: z.literal("AllergyIntolerance"),
  id: FhirId,
  clinicalStatus: CodeableConcept,
  code: CodeableConcept,
  patient: PatientReference,
  recordedDate: Instant,
  note: z.array(Annotation).min(1).optional(),
});

const Timing = z.strictObject({
  repeat: z
    .strictObject({
      boundsDuration: Quantity.optional(),
      boundsPeriod: Period.optional(),
      frequency: z.number().int().positive().optional(),
      period: z.number().positive().optional(),
      periodUnit: z.literal("d").optional(),
      timeOfDay: z
        .array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/))
        .min(1)
        .optional(),
    })
    // Règles tim-1 et tim-2 de la norme, et une seule forme de durée.
    .refine((r) => (r.period === undefined) === (r.periodUnit === undefined), "période sans unité")
    .refine((r) => !(r.boundsDuration && r.boundsPeriod), "deux durées"),
});
export const MedicationRequestResource = z.strictObject({
  resourceType: z.literal("MedicationRequest"),
  id: FhirId,
  status: z.enum(["active", "cancelled", "completed", "stopped"]),
  intent: z.literal("order"),
  category: z.array(CodeableConcept).min(1),
  medicationCodeableConcept: CodeableConcept,
  subject: PatientReference,
  encounter: EncounterReference.optional(),
  authoredOn: Instant,
  groupIdentifier: Identifier.optional(),
  dosageInstruction: z
    .array(
      z.strictObject({
        text,
        timing: Timing.optional(),
        asNeededBoolean: z.boolean().optional(),
        route: CodeableConcept.optional(),
        doseAndRate: z
          .array(z.strictObject({ doseQuantity: Quantity }))
          .min(1)
          .optional(),
      }),
    )
    .min(1),
  dispenseRequest: z.strictObject({ quantity: Quantity }).optional(),
});

export const DiagnosticReportResource = z.strictObject({
  resourceType: z.literal("DiagnosticReport"),
  id: FhirId,
  identifier: z.array(Identifier).min(1),
  status: z.enum(["partial", "final", "amended"]),
  category: z.array(CodeableConcept).min(1),
  code: CodeableConcept,
  subject: PatientReference,
  encounter: EncounterReference.optional(),
  effectiveDateTime: Instant.optional(),
  issued: Instant,
  result: z.array(reference("Observation")).min(1).optional(),
  conclusion: text.optional(),
  presentedForm: z
    .array(
      z.strictObject({
        contentType: z.literal("text/plain; charset=utf-8"),
        title: text,
        data: z.base64(),
      }),
    )
    .min(1)
    .optional(),
});

export const RESOURCES = {
  Patient: PatientResource,
  Encounter: EncounterResource,
  Observation: ObservationResource,
  Condition: ConditionResource,
  AllergyIntolerance: AllergyIntoleranceResource,
  MedicationRequest: MedicationRequestResource,
  DiagnosticReport: DiagnosticReportResource,
} as const;
export type ResourceType = keyof typeof RESOURCES;
export const RESOURCE_TYPES = Object.keys(RESOURCES) as ResourceType[];

export const AnyResource = z.discriminatedUnion("resourceType", [
  PatientResource,
  EncounterResource,
  ObservationResource,
  ConditionResource,
  AllergyIntoleranceResource,
  MedicationRequestResource,
  DiagnosticReportResource,
]);

/* ------------------------------------------------------------------ enveloppes */

export const SearchBundle = z
  .strictObject({
    resourceType: z.literal("Bundle"),
    type: z.literal("searchset"),
    total: z.number().int().nonnegative(),
    link: z.array(z.strictObject({ relation: z.enum(["self", "next"]), url })).min(1),
    entry: z
      .array(
        z.strictObject({
          fullUrl: url,
          resource: AnyResource,
          search: z.strictObject({ mode: z.literal("match") }),
        }),
      )
      .min(1)
      .optional(),
  })
  .refine((b) => (b.entry?.length ?? 0) <= b.total, "plus de réponses que le total annoncé")
  .refine(
    (b) => new Set(b.entry?.map((e) => e.fullUrl)).size === (b.entry?.length ?? 0),
    "ressource en double",
  )
  .refine(
    (b) =>
      (b.entry ?? []).every((e) =>
        e.fullUrl.endsWith(`/${e.resource.resourceType}/${e.resource.id}`),
      ),
    "adresse sans rapport avec la ressource",
  );

export const OperationOutcome = z.strictObject({
  resourceType: z.literal("OperationOutcome"),
  issue: z
    .array(
      z.strictObject({
        severity: z.enum(["fatal", "error", "warning", "information"]),
        code: z.enum([
          "invalid",
          "login",
          "forbidden",
          "not-found",
          "not-supported",
          "conflict",
          "throttled",
          "transient",
          "exception",
        ]),
        diagnostics: text,
      }),
    )
    .min(1),
});

export const CapabilityStatement = z.strictObject({
  resourceType: z.literal("CapabilityStatement"),
  status: z.literal("active"),
  date: FhirDate,
  kind: z.literal("instance"),
  software: z.strictObject({ name: text }),
  implementation: z.strictObject({ description: text, url }),
  fhirVersion: z.literal(FHIR_VERSION),
  format: z.array(z.literal("json")).min(1),
  rest: z
    .array(
      z.strictObject({
        mode: z.literal("server"),
        documentation: text,
        security: z.strictObject({ description: text }),
        resource: z
          .array(
            z.strictObject({
              type: z.enum(RESOURCE_TYPES as [ResourceType, ...ResourceType[]]),
              documentation: text,
              interaction: z
                .array(z.strictObject({ code: z.enum(["read", "search-type"]) }))
                .min(1),
              searchParam: z
                .array(
                  z.strictObject({
                    name: text,
                    type: z.enum(["reference", "token"]),
                    documentation: text,
                  }),
                )
                .min(1),
            }),
          )
          .min(1),
      }),
    )
    .length(1),
});

export type Coding = z.infer<typeof Coding>;
export type CodeableConcept = z.infer<typeof CodeableConcept>;
export type Patient = z.infer<typeof PatientResource>;
export type Encounter = z.infer<typeof EncounterResource>;
export type Observation = z.infer<typeof ObservationResource>;
export type Condition = z.infer<typeof ConditionResource>;
export type AllergyIntolerance = z.infer<typeof AllergyIntoleranceResource>;
export type MedicationRequest = z.infer<typeof MedicationRequestResource>;
export type DiagnosticReport = z.infer<typeof DiagnosticReportResource>;
export type Resource = z.infer<typeof AnyResource>;
export type SearchBundle = z.infer<typeof SearchBundle>;
export type OperationOutcome = z.infer<typeof OperationOutcome>;
export type IssueCode = OperationOutcome["issue"][number]["code"];
export type CapabilityStatement = z.infer<typeof CapabilityStatement>;
