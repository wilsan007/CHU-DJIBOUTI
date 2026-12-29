/**
 * Longueur maximale des listes envoyées par l'API. Une liste pleine le dit à l'écran : un élément absent ne doit jamais passer
 * pour un élément qui n'existe pas. `services/api/test/limits.test.ts` vérifie que ces nombres sont bien ceux du serveur.
 */
export const LIMITS = {
  stays: 500,
  prescriptions: 200,
  invoices: 200,
  cycles: 200,
  pregnancies: 300,
  childVisits: 200,
  operations: 300,
  bloodRequests: 300,
  bloodUnits: 300,
  stockItems: 300,
  purchaseOrders: 100,
  staff: 300,
  programmes: 500,
  infections: 500,
  users: 500,
  deaths: 500,
  claims: 300,
  recentConsultations: 100,
} as const;
export type Listed = keyof typeof LIMITS;
