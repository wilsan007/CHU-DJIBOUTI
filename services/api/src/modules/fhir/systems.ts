/**
 * Systèmes d'identifiants et de codes. Ceux du CHU sont PROVISOIRES : `urn:x-chu:` ne désigne aucune adresse officielle, que
 * le CHU ou le ministère doit encore fournir (question Q52). Un code interne n'est jamais présenté comme un code officiel.
 */
const chu = (name: string): string => `urn:x-chu:${name}`;
export const CHU = {
  patientNumber: chu("numero-dossier"),
  stayNumber: chu("numero-sejour"),
  prescriptionNumber: chu("numero-ordonnance"),
  labNumber: chu("numero-demande-analyses"),
  imagingNumber: chu("numero-examen-imagerie"),
  department: chu("service"),
  diagnosis: chu("diagnostic"),
  allergyClass: chu("classe-allergie"),
  drug: chu("medicament"),
  route: chu("voie-administration"),
  labTest: chu("analyse"),
  act: chu("acte"),
  vital: chu("constante"),
  ageEstimated: chu("age-estime"),
} as const;

/** Systèmes publics de la norme ou des unités. LOINC : seulement le code saisi par le laboratoire dans son catalogue. */
export const LOINC = "http://loinc.org";
export const UCUM = "http://unitsofmeasure.org";
export const hl7 = (name: string): string => `http://terminology.hl7.org/CodeSystem/${name}`;
