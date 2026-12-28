import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AnyResource,
  ObservationResource,
  OperationOutcome,
  PatientResource,
  SearchBundle,
} from "../src/index.ts";

/** Données FICTIVES. Contrôle interne : le validateur officiel de HL7 n'est pas lancé ici. */
const patient = {
  resourceType: "Patient" as const,
  id: "11111111-1111-4111-8111-111111111111",
  identifier: [{ system: "urn:x-chu:numero-dossier", value: "000001" }],
  active: true,
  gender: "female" as const,
};
const vital = {
  resourceType: "Observation" as const,
  id: "vc-1",
  status: "final" as const,
  category: [{ text: "Constante" }],
  code: { text: "Pouls" },
  subject: { reference: `Patient/${patient.id}` },
  effectiveDateTime: "2026-12-28T08:00:00.000Z",
  valueQuantity: { value: 80 },
};
const ok = (schema: { safeParse(v: unknown): { success: boolean } }, v: unknown): boolean =>
  schema.safeParse(v).success;

test("un champ non prévu est refusé : une donnée ajoutée par erreur ne sort pas", () => {
  assert.ok(ok(PatientResource, patient));
  assert.equal(ok(PatientResource, { ...patient, telecom: [{ value: "77 00 00 00" }] }), false);
  assert.equal(ok(PatientResource, { ...patient, deceasedBoolean: true }), false);
  assert.equal(ok(AnyResource, { ...patient, resourceType: "Practitioner" }), false);
});

test("dates partielles permises, dates inexistantes refusées", () => {
  for (const birthDate of ["1985", "1985-04", "1985-04-12", "2024-02-29"])
    assert.ok(ok(PatientResource, { ...patient, birthDate }), birthDate);
  for (const birthDate of ["85", "1985-13", "2026-02-30", "2026-2-3", "1985-04-12T00:00:00Z", ""])
    assert.equal(ok(PatientResource, { ...patient, birthDate }), false, birthDate);
});

test("observation : une valeur et une seule, une référence vers un patient, un instant avec son fuseau", () => {
  assert.ok(ok(ObservationResource, vital));
  const none = { ...vital, valueQuantity: undefined };
  for (const bad of [
    none,
    { ...vital, valueString: "deux valeurs" },
    { ...vital, subject: { reference: "Encounter/1" } },
    { ...vital, subject: { reference: "Patient/a b" } },
    { ...vital, effectiveDateTime: "2026-12-28T08:00:00" },
    { ...vital, status: "preliminary" },
    { ...vital, id: "a_b" },
    { ...vital, code: {} },
    { ...vital, code: { coding: [{ system: "loinc", code: "1-1" }] } },
    { ...vital, code: { coding: [{ system: "http://loinc.org", code: "1  1" }] } },
    { ...vital, valueQuantity: { value: 80, code: "/min" } },
    { ...vital, referenceRange: [{}] },
  ])
    assert.equal(ok(ObservationResource, bad), false, JSON.stringify(bad));
});

test("Bundle : adresses liées aux ressources, ni doublon ni total trop petit ; erreur jamais vide", () => {
  const entry = {
    fullUrl: `https://chu.example/api/fhir/Patient/${patient.id}`,
    resource: patient,
    search: { mode: "match" },
  };
  const b = {
    resourceType: "Bundle",
    type: "searchset",
    total: 1,
    link: [{ relation: "self", url: "https://chu.example/api/fhir/Patient?_id=1" }],
    entry: [entry],
  };
  assert.ok(ok(SearchBundle, b));
  assert.equal(ok(SearchBundle, { ...b, total: 0 }), false);
  assert.equal(ok(SearchBundle, { ...b, total: 2, entry: [entry, entry] }), false);
  assert.equal(ok(SearchBundle, { ...b, entry: [] }), false, "la norme refuse un tableau vide");
  assert.equal(
    ok(SearchBundle, { ...b, entry: [{ ...entry, fullUrl: "https://chu.example/Patient/2" }] }),
    false,
  );
  assert.equal(ok(OperationOutcome, { resourceType: "OperationOutcome", issue: [] }), false);
});
