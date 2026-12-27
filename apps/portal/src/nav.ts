/**
 * Passage d'un écran à l'autre avec un patient déjà choisi (« ouvrir le carnet de l'enfant »). Gardé en mémoire seulement :
 * un identifiant de patient n'entre ni dans l'adresse ni dans le stockage du navigateur.
 */
let target: { screen: string; patientId: string } | null = null;
let listener: ((screen: string) => void) | null = null;

export const onOpenScreen = (cb: (screen: string) => void): (() => void) => {
  listener = cb;
  return () => {
    listener = null;
  };
};
export function openPatient(screen: "maternity" | "child", patientId: string): void {
  target = { screen, patientId };
  listener?.(screen);
}
/** Ouvre un autre écran du portail, sans patient. */
export const openScreen = (screen: string): void => listener?.(screen);
/** Patient demandé pour cet écran (à lire au premier affichage ; une nouvelle demande le remplace). */
export const requestedPatient = (screen: string): string | null =>
  target?.screen === screen ? target.patientId : null;
export const clearRequest = (): void => {
  target = null;
};
