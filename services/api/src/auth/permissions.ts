/**
 * Rôles et droits. Un rôle n'a que les droits nécessaires à son travail (plan, section 10).
 * Les rôles viennent de Keycloak. Par rapport à la liste du plan (étape 5.4) :
 * - `biologist` : la validation en deux temps du laboratoire (F7-6) exige deux rôles distincts ;
 * - `imaging` : le service d'imagerie reçoit ses tickets comme le laboratoire.
 */

export const ROLES = [
  "reception",
  "cashier",
  "doctor",
  "nurse",
  "lab",
  "biologist",
  "imaging",
  "pharmacy",
  "storekeeper",
  "biomedical",
  "quality",
  "mortuary",
  "kitchen",
  "hr",
  "direction",
  "admin",
] as const;
type AgentRole = (typeof ROLES)[number];
/** Comptes de service, jamais donnés à une personne : `fhir` lit l'export FHIR (P7-03) et n'a aucun autre droit. */
export const SERVICE_ROLES = ["fhir"] as const;
export type Role = AgentRole | (typeof SERVICE_ROLES)[number];

export const PERMISSIONS = [
  "patient:read",
  "patient:create",
  "patient:correct",
  "patient:merge",
  "patient:link-provisional",
  "patient:import",
  "catalog:read",
  "catalog:manage",
  "billing:read",
  "billing:admit",
  "billing:pay",
  "billing:credit",
  "billing:discount",
  "billing:discount-any",
  "billing:report",
  "billing:claims",
  "order:place",
  "order:emergency",
  "order:read",
  "voucher:print",
  "ticket:work",
  "appointment:read",
  "appointment:book",
  "schedule:manage",
  "queue:read",
  "queue:manage",
  "clinical:read",
  "clinical:write",
  "maternity:read",
  "maternity:write",
  "emergency:read",
  "emergency:write",
  "emergency:decide",
  "prescription:write",
  "prescription:read",
  "lab:read",
  "lab:emergency-access",
  "imaging:read",
  "imaging:write",
  "lab:write",
  "lab:validate-tech",
  "lab:validate-bio",
  "lab:configure",
  "pharmacy:dispense",
  "stay:read",
  "stay:manage",
  "stay:admit",
  "stay:discharge",
  "stay:exit-unpaid",
  "biomedical:report",
  "biomedical:manage",
  "ambulance:manage",
  "session:read",
  "session:prescribe",
  "session:plan",
  "session:run",
  "incident:report",
  "quality:manage",
  "infection:write",
  "mortuary:manage",
  "death:read",
  "death:cause",
  "death:void",
  "blood:read",
  "blood:prescribe",
  "blood:work",
  "blood:release",
  "blood:transfuse",
  "blood:configure",
  "inpatient:prescribe",
  "inpatient:administer",
  "theatre:read",
  "theatre:manage",
  "theatre:configure",
  "sterilization:manage",
  "meals:order",
  "meals:manage",
  "stock:read",
  "stock:manage",
  "stock:consume",
  "stock:recipes",
  "asset:read",
  "asset:report",
  "asset:manage",
  "dashboard:read",
  "audit:read",
  "security:alerts",
  "security:accesses",
  "staff:directory",
  "staff:roster-read",
  "staff:manage",
  "staff:roster",
  "leave:approve",
  "admin:manage",
  "fhir:read",
  "downtime:use",
  "downtime:manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const BASE_ROLE_PERMISSIONS: Record<AgentRole, readonly Permission[]> = {
  reception: [
    "patient:read",
    "patient:create",
    "patient:correct",
    "patient:link-provisional",
    "catalog:read",
    "billing:read",
    "billing:admit",
    "appointment:read",
    "appointment:book",
    "queue:read",
    "queue:manage",
    // L'appel arrive au standard ou aux urgences : la réception, l'infirmier et le médecin suivent les ambulances.
    "ambulance:manage",
    "downtime:use",
  ],
  // La caisse encaisse, valide les paiements, remet le bon de prestations et corrige par avoir.
  cashier: [
    "patient:read",
    "catalog:read",
    "billing:read",
    "billing:pay",
    "billing:credit",
    "billing:discount",
    "billing:report",
    "billing:claims",
    "order:read",
    "voucher:print",
    // Panne : fiches vierges et ressaisie de ce que chacun a le droit de faire en temps normal, rien de plus.
    "downtime:use",
  ],
  doctor: [
    "patient:read",
    "patient:create",
    "patient:link-provisional",
    "catalog:read",
    "clinical:read",
    "clinical:write",
    "maternity:read",
    "maternity:write",
    "emergency:read",
    "emergency:write",
    "emergency:decide",
    "prescription:write",
    "prescription:read",
    "order:place",
    "order:emergency",
    "order:read",
    "stock:consume",
    // Limité au prescripteur et à l'équipe en charge (lab/access.ts) ; au-delà, accès d'urgence motivé.
    "lab:read",
    "lab:emergency-access",
    "imaging:read",
    "stay:read",
    "stay:manage",
    "stay:discharge",
    // Traitements, notes de tournée, compte rendu, comptes rendus opératoires : actes du médecin.
    "inpatient:prescribe",
    "inpatient:administer",
    "theatre:read",
    "theatre:manage",
    "appointment:read",
    "appointment:book",
    "queue:read",
    "queue:manage",
    "ambulance:manage",
    "infection:write",
    // Cause d'un décès : les médecins seuls (Q42).
    "death:read",
    "death:cause",
    // Banque du sang : demander, décider une urgence vitale sans épreuve, vérifier au lit.
    "blood:read",
    "blood:prescribe",
    "blood:transfuse",
    // Régime, jeûne, commande et distribution des repas ; la préparation est à la cuisine.
    "meals:order",
    "downtime:use",
    // Dialyse et chimiothérapie : le médecin décide le programme ; l'infirmier installe, surveille et termine la séance.
    "session:read",
    "session:prescribe",
    "session:plan",
  ],
  nurse: [
    "patient:read",
    "patient:create",
    "catalog:read",
    "clinical:read",
    "clinical:write",
    "maternity:read",
    "maternity:write",
    "emergency:read",
    // Un blessé peut arriver quand le guichet est fermé : l'infirmier l'enregistre aux urgences, et là seulement.
    "emergency:write",
    // L'infirmier demande des analyses : il lit et accuse leurs alertes, sous la même limite que le médecin.
    "lab:read",
    "lab:emergency-access",
    "order:place",
    "ticket:work",
    "stock:consume",
    "stay:read",
    "stay:manage",
    "stay:admit",
    "inpatient:administer",
    "theatre:read",
    "theatre:manage",
    "sterilization:manage",
    "queue:read",
    "queue:manage",
    "ambulance:manage",
    "infection:write",
    "blood:read",
    "blood:transfuse",
    "meals:order",
    "downtime:use",
    "session:read",
    "session:plan",
    "session:run",
  ],
  lab: [
    "patient:read",
    "lab:read",
    "lab:write",
    "lab:validate-tech",
    "ticket:work",
    "stock:consume",
    "blood:read",
    "blood:work",
  ],
  biologist: [
    "patient:read",
    "lab:read",
    "lab:write",
    "lab:validate-bio",
    "lab:configure",
    "ticket:work",
    "stock:consume",
    // Le biologiste seul sort une poche de quarantaine, annule un résultat, clôt un rappel et lève un blocage.
    "blood:read",
    "blood:work",
    "blood:release",
  ],
  imaging: ["patient:read", "imaging:read", "imaging:write", "ticket:work", "stock:consume"],
  pharmacy: [
    "patient:read",
    "catalog:read",
    "prescription:read",
    "pharmacy:dispense",
    "ticket:work",
    "stock:read",
    "stock:manage",
    "stock:consume",
  ],
  // Les ressources humaines gèrent les agents, leurs licences, le planning et les congés ; aucun accès aux dossiers de patients.
  hr: ["catalog:read", "staff:manage", "staff:roster", "leave:approve"],
  // Le magasin gère consommables, réactifs et fournitures ; il n'a aucun accès aux dossiers de patients.
  storekeeper: [
    "catalog:read",
    "stock:read",
    "stock:manage",
    "stock:consume",
    "stock:recipes",
    // Les biens durables ordinaires (mobilier, informatique, véhicules) ; les appareils médicaux sont au service biomédical.
    "asset:manage",
  ],
  // Le service biomédical gère les appareils, leurs pannes et leur maintenance ; aucun accès aux dossiers de patients.
  biomedical: ["catalog:read", "biomedical:manage"],
  // La cellule qualité lit les déclarations et les infections (nom et lit du patient concerné), jamais un dossier de soins.
  quality: ["catalog:read", "quality:manage"],
  // La morgue voit le nom, la date, le lieu et la place des corps ; jamais la cause du décès ni un dossier de soins.
  mortuary: ["catalog:read", "mortuary:manage", "death:read"],
  // La cuisine voit le lit, le régime et les allergies alimentaires, jamais un dossier ni un diagnostic (décision D-15).
  kitchen: ["meals:manage"],
  // La direction ne voit que des chiffres agrégés, jamais un dossier. Sur les créances : des montants et des numéros de facture.
  // Elle relit les accès d'urgence aux analyses : le motif et le numéro de dossier, sans nom ni résultat (Q40).
  direction: [
    "dashboard:read",
    "billing:report",
    "billing:claims",
    "billing:discount-any",
    "stay:exit-unpaid",
    "security:alerts",
    "security:accesses",
  ],
  admin: [
    "patient:read",
    "patient:create",
    "patient:correct",
    "patient:merge",
    "patient:link-provisional",
    "patient:import",
    "catalog:read",
    "catalog:manage",
    "lab:configure",
    "billing:credit",
    "billing:report",
    "order:read",
    "appointment:read",
    "schedule:manage",
    "theatre:configure",
    "audit:read",
    "security:alerts",
    "stock:recipes",
    "asset:manage",
    // Déclaration de décès faite par erreur : annulée par l'administration seule, avec un motif.
    "death:read",
    "death:void",
    "admin:manage",
    // Réglages et mise en service de la banque du sang ; aucun accès aux demandes ni aux poches.
    "blood:configure",
    "downtime:use",
    "downtime:manage",
  ],
};

/**
 * Tout agent voit l'annuaire minimal (nom, fonction, service) et le planning de garde, consulte les biens du CHU et signale
 * une panne (bien ordinaire ou appareil médical) ; la direction ne voit que des chiffres.
 * Tout le monde, direction comprise, peut déclarer un événement indésirable.
 * Les données personnelles des agents restent aux ressources humaines (`staff:manage`).
 */
export const ROLE_PERMISSIONS = Object.fromEntries([
  ["fhir", ["fhir:read"]],
  ...ROLES.map((role): [Role, readonly Permission[]] => [
    role,
    role === "direction"
      ? [...BASE_ROLE_PERMISSIONS[role], "incident:report"]
      : [
          ...BASE_ROLE_PERMISSIONS[role],
          "staff:directory",
          "staff:roster-read",
          "asset:read",
          "asset:report",
          "biomedical:report",
          "incident:report",
        ],
  ]),
]) as Record<Role, readonly Permission[]>;

/**
 * Services qu'un rôle peut servir : un technicien de laboratoire ne voit pas les tickets de l'imagerie.
 * Codes de service du catalogue (migration 0004).
 */
export const DEPARTMENT_ACCESS: Partial<Record<Role, readonly string[]>> = {
  lab: ["LAB"],
  biologist: ["LAB"],
  imaging: ["IMG"],
  nurse: ["HOSP"],
  // Le chirurgien commence et termine l'intervention depuis l'écran du bloc.
  doctor: ["BLOC"],
  pharmacy: ["PHARM"],
};

/**
 * Services d'un équipement ou d'un métier propre (laboratoire, imagerie, pharmacie) : seuls leurs rôles les servent.
 * Tout autre service du catalogue (urgences, maternité, consultation, ou un service ajouté ensuite) est servi par le personnel
 * infirmier : sans cette règle, un service créé par l'administrateur n'aurait personne pour traiter ses tickets.
 */
const SPECIALIST_DEPARTMENTS: readonly string[] = ["LAB", "IMG", "PHARM"];

export function isRole(value: string): value is Role {
  return [...ROLES, ...SERVICE_ROLES].some((role) => role === value);
}

export function can(roles: readonly Role[], permission: Permission): boolean {
  return roles.some((role) => ROLE_PERMISSIONS[role].includes(permission));
}

export function canServeDepartment(roles: readonly Role[], department: string): boolean {
  if (roles.includes("nurse") && !SPECIALIST_DEPARTMENTS.includes(department)) return true;
  return roles.some((role) => DEPARTMENT_ACCESS[role]?.includes(department));
}
