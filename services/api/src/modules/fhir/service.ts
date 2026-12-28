import {
  AnyResource,
  CapabilityStatement,
  FHIR_VERSION,
  RESOURCE_TYPES,
  SearchBundle,
  type Resource,
  type ResourceType,
} from "@chu/fhir-types";
import type { ZodType } from "zod";
import { writeAudit, type RequestContext } from "../../audit/audit.ts";
import { withTransaction, type Db, type Tx } from "../../db.ts";
import { DomainError, notFound } from "../../errors.ts";
import { exportPatient } from "../identity/export.ts";
import { findActiveByIdentifier } from "../identity/interface.ts";
import type { FhirConfig } from "./config.ts";
import { toPatient } from "./map.ts";
import { LOADERS } from "./sources.ts";
import { CHU } from "./systems.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Contrôle avant envoi : une ressource mal formée ne sort pas. Le message ne cite aucune valeur du dossier. */
function checked<T>(schema: ZodType<T>, value: T, what: string): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  throw new Error(
    `Export FHIR : ${what} refusé au contrôle (${issue?.path.join(".")}, ${issue?.code})`,
  );
}

/** Une lecture, une trace, dans la même transaction : si la trace échoue, rien ne sort. */
const trace = (
  tx: Tx,
  ctx: RequestContext,
  type: ResourceType,
  patientId: string | null,
  detail: Record<string, unknown>,
  entityId: string | null = null,
): Promise<void> =>
  writeAudit(tx, ctx, {
    action: "fhir.read",
    entityType: `fhir_${type}`,
    entityId,
    patientId,
    detail,
  });

export async function readResource(
  db: Db,
  ctx: RequestContext,
  cfg: FhirConfig,
  type: ResourceType,
  id: string,
): Promise<Resource> {
  return withTransaction(db, async (tx) => {
    if (type === "Patient") {
      if (!UUID.test(id)) throw notFound("Ressource");
      const found = await exportPatient(tx, id);
      const kept = found.patient.id;
      await trace(tx, ctx, type, kept, kept === id ? {} : { askedFor: id }, kept);
      return checked(AnyResource, toPatient(found), type);
    }
    // Inconnue, non validée ou protégée : la même réponse, pour ne pas révéler qu'une donnée protégée existe.
    const item = (await LOADERS[type](tx, cfg, { fhirId: id })).find((i) => i.id === id);
    if (!item) throw notFound("Ressource");
    const { patient } = await exportPatient(tx, item.patientId);
    await trace(tx, ctx, type, patient.id, {}, id);
    return checked(AnyResource, item.build(`Patient/${patient.id}`), type);
  });
}

/* ------------------------------------------------------------------ recherche */

export interface Search {
  count: number;
  cursor?: { date: string; id: string } | undefined;
}
interface Found {
  id: string;
  date: string;
  build: () => Resource;
}

/** Du plus récent au plus ancien, puis par identifiant : un ordre complet, donc ni trou ni doublon entre deux pages. */
const after = (a: { date: string; id: string }, b: { date: string; id: string }): number =>
  a.date === b.date ? (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) : a.date < b.date ? 1 : -1;

const encodeCursor = (f: Found): string =>
  Buffer.from(JSON.stringify([f.date, f.id])).toString("base64url");
export function decodeCursor(raw: string): { date: string; id: string } | null {
  try {
    const v: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === "string" && typeof v[1] === "string")
      return { date: v[0], id: v[1] };
  } catch {
    // repère illisible
  }
  return null;
}

function bundle(
  cfg: FhirConfig,
  type: ResourceType,
  criteria: Record<string, string>,
  search: Search,
  found: Found[],
): SearchBundle {
  const { cursor, count } = search;
  const sorted = [...found].sort(after);
  const rest = cursor ? sorted.filter((f) => after(f, cursor) > 0) : sorted;
  const page = rest.slice(0, count);
  const last = page.at(-1);
  const address = (extra: Record<string, string>): string =>
    `${cfg.baseUrl}/${type}?${new URLSearchParams({ ...criteria, _count: String(count), ...extra })}`;
  const link: SearchBundle["link"] = [
    {
      relation: "self",
      url: address(
        cursor
          ? { _cursor: Buffer.from(JSON.stringify([cursor.date, cursor.id])).toString("base64url") }
          : {},
      ),
    },
  ];
  if (last && rest.length > page.length)
    link.push({ relation: "next", url: address({ _cursor: encodeCursor(last) }) });
  return checked(
    SearchBundle,
    {
      resourceType: "Bundle",
      type: "searchset",
      total: found.length,
      link,
      ...(page.length > 0
        ? {
            entry: page.map((f) => ({
              fullUrl: `${cfg.baseUrl}/${type}/${f.id}`,
              resource: f.build(),
              search: { mode: "match" as const },
            })),
          }
        : {}),
    },
    `Bundle de ${type}`,
  );
}

/** Un seul patient par recherche : on ne télécharge pas un registre. */
export async function searchByPatient(
  db: Db,
  ctx: RequestContext,
  cfg: FhirConfig,
  type: Exclude<ResourceType, "Patient">,
  patientId: string,
  search: Search,
): Promise<SearchBundle> {
  return withTransaction(db, async (tx) => {
    const { patient, merged } = await exportPatient(tx, patientId);
    const items = await LOADERS[type](tx, cfg, {
      patientIds: [patient.id, ...merged.map((m) => m.id)],
    });
    const result = bundle(
      cfg,
      type,
      { patient: patientId },
      search,
      items.map((i) => ({ ...i, build: () => i.build(`Patient/${patient.id}`) })),
    );
    await trace(tx, ctx, type, patient.id, { returned: result.entry?.length ?? 0 });
    return result;
  });
}

export async function searchPatient(
  db: Db,
  ctx: RequestContext,
  cfg: FhirConfig,
  criteria: { _id: string } | { identifier: string },
  search: Search,
): Promise<SearchBundle> {
  return withTransaction(db, async (tx) => {
    let id: string | null = null;
    if ("_id" in criteria) id = criteria._id;
    else {
      // « système|valeur » ou la valeur seule ; un numéro d'un autre système n'est pas un numéro de dossier du CHU.
      const [system, value] = criteria.identifier.includes("|")
        ? criteria.identifier.split("|", 2)
        : [CHU.patientNumber, criteria.identifier];
      if (system === CHU.patientNumber && value)
        id = (await findActiveByIdentifier(tx, value.toUpperCase()))?.id ?? null;
    }
    const found = id && UUID.test(id) ? await known(tx, id) : null;
    const result = bundle(
      cfg,
      "Patient",
      criteria,
      search,
      found ? [{ id: found.patient.id, date: "", build: () => toPatient(found) }] : [],
    );
    await trace(tx, ctx, "Patient", found?.patient.id ?? null, {
      returned: result.entry?.length ?? 0,
    });
    return result;
  });
}

async function known(tx: Tx, id: string) {
  try {
    return await exportPatient(tx, id);
  } catch (error) {
    if (error instanceof DomainError && error.status === 404) return null;
    throw error;
  }
}

/* ------------------------------------------------------------------ ce que l'export offre */

const LAB_CLOSED = "Les résultats d'analyses ne sont pas ouverts sur ce serveur.";
const docs = (cfg: FhirConfig): Record<ResourceType, string> => ({
  Patient:
    "Dossier conservé. Un dossier fusionné renvoie le dossier conservé, avec « link ». Une année seule signale un âge estimé.",
  Encounter:
    "Passages et séjours. Un séjour (classe IMP) se rattache à son passage par « partOf ».",
  Observation: `Constantes, avec un code interne. ${cfg.labResults ? "Résultats d'analyses validés par un biologiste seulement." : LAB_CLOSED}`,
  Condition: "Diagnostics des consultations clôturées, avec le code de la liste du CHU.",
  AllergyIntolerance: "Allergies actives.",
  MedicationRequest: "Lignes d'ordonnance et médicaments prescrits pendant un séjour.",
  DiagnosticReport: `Comptes rendus d'imagerie, sans les images. ${cfg.labResults ? "Demandes d'analyses, avec leurs résultats validés." : LAB_CLOSED}`,
});

export function capabilities(cfg: FhirConfig): CapabilityStatement {
  const text = docs(cfg);
  return checked(
    CapabilityStatement,
    {
      resourceType: "CapabilityStatement",
      status: "active",
      date: "2026-12-28",
      kind: "instance",
      software: { name: "Système d'information hospitalier du CHU de Djibouti" },
      implementation: { description: "Export en lecture seule", url: cfg.baseUrl },
      fhirVersion: FHIR_VERSION,
      format: ["json"],
      rest: [
        {
          mode: "server",
          documentation:
            "Lecture seule, un patient à la fois. Certaines données protégées ne sont jamais exportées, sans que la réponse le précise : une absence ne prouve pas que la donnée n'existe pas.",
          security: {
            description:
              "Jeton OAuth2 d'un compte de service dédié (client credentials), droit fhir:read. Chaque lecture est tracée.",
          },
          resource: RESOURCE_TYPES.map((type) => ({
            type,
            documentation: text[type],
            interaction: [{ code: "read" as const }, { code: "search-type" as const }],
            searchParam:
              type === "Patient"
                ? [
                    { name: "_id", type: "token" as const, documentation: "Identifiant exact." },
                    {
                      name: "identifier",
                      type: "token" as const,
                      documentation: "Numéro de dossier exact.",
                    },
                  ]
                : [
                    {
                      name: "patient",
                      type: "reference" as const,
                      documentation: "Obligatoire : « Patient/… » ou l'identifiant seul.",
                    },
                  ],
          })),
        },
      ],
    },
    "CapabilityStatement",
  );
}
