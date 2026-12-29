/**
 * Ce qu'un module fournit à l'export FHIR (`modules/fhir`) : tout ce qui concerne ces dossiers, ou un seul élément.
 * Chaque module applique ses propres règles (annulé, corrigé, non validé) ; il ne trace pas : l'export écrit l'audit.
 */
export type ExportScope = { patientIds: readonly string[] } | { id: string };

/** Paramètres SQL `$1` (dossiers) et `$2` (élément) ; l'un des deux est nul. */
export const scopeArgs = (scope: ExportScope): [readonly string[] | null, string | null] =>
  "id" in scope ? [null, scope.id] : [scope.patientIds, null];
