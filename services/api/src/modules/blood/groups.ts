/** Groupes ABO/Rh. Fonctions pures. */
export const GROUPS = ["O-", "O+", "A-", "A+", "B-", "B+", "AB-", "AB+"] as const;
export type BloodGroup = (typeof GROUPS)[number];

/**
 * Globules rouges : le patient ne doit recevoir aucun antigène A, B ou D qu'il n'a pas. Même règle que `blood.allowed` dans la
 * base (migration 0037), écrite une seconde fois exprès : une erreur dans l'une est arrêtée par l'autre.
 */
export function redCellsAllowed(donor: BloodGroup, recipient: BloodGroup): boolean {
  const antigens = (g: BloodGroup): string[] => [
    ...g.replace(/[O+-]/g, ""),
    ...(g.endsWith("+") ? ["D"] : []),
  ];
  const own = antigens(recipient);
  return antigens(donor).every((a) => own.includes(a));
}
