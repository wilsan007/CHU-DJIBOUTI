/**
 * Tâche périodique sans chevauchement : si un passage dure plus longtemps que l'intervalle (base lente, passerelle SMS
 * ou serveur d'images qui ne répond pas), les déclenchements suivants sont sautés au lieu de s'empiler et d'occuper
 * toutes les connexions à la base.
 */
export interface PeriodicTask {
  /** Arrête les déclenchements et attend la fin du passage en cours. */
  stop: () => Promise<void>;
}

export function every(
  intervalMs: number,
  run: () => Promise<unknown>,
  onError: (error: unknown) => void,
): PeriodicTask {
  let current: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (current) return;
    current = Promise.resolve()
      .then(run)
      .then(() => undefined, onError)
      .finally(() => {
        current = undefined;
      });
  }, intervalMs);
  return {
    stop: async () => {
      clearInterval(timer);
      await current;
    },
  };
}
