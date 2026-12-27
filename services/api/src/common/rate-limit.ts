/**
 * Limite de débit par personne, sur une fenêtre glissante, en mémoire du service. Une demande refusée ne compte pas : la
 * personne retrouve l'accès dès que ses anciennes demandes sortent de la fenêtre.
 * Avec plusieurs services API en parallèle, chacun compte de son côté : la limite réelle est multipliée d'autant.
 */
export interface RateDecision {
  allowed: boolean;
  /** Secondes à attendre avant la prochaine demande acceptée. */
  retryAfter: number;
  /** Premier refus depuis la dernière demande acceptée : c'est là qu'on prévient, pas à chaque refus. */
  firstRefusal: boolean;
}

export class RateLimiter {
  readonly #windowMs: number;
  readonly #seen = new Map<string, { times: number[]; refused: boolean }>();
  #swept = 0;

  constructor(windowMs: number) {
    this.#windowMs = windowMs;
  }

  take(key: string, max: number, now = Date.now()): RateDecision {
    this.#sweep(now);
    const entry = this.#seen.get(key) ?? { times: [], refused: false };
    entry.times = entry.times.filter((t) => t > now - this.#windowMs);
    this.#seen.set(key, entry);
    if (entry.times.length < max) {
      entry.times.push(now);
      entry.refused = false;
      return { allowed: true, retryAfter: 0, firstRefusal: false };
    }
    const firstRefusal = !entry.refused;
    entry.refused = true;
    // La place se libère quand il reste moins de `max` demandes dans la fenêtre (la limite a pu être abaissée entre-temps).
    const freeing = entry.times[entry.times.length - max] ?? now;
    return {
      allowed: false,
      retryAfter: Math.max(1, Math.ceil((freeing + this.#windowMs - now) / 1000)),
      firstRefusal,
    };
  }

  /** Oublie les personnes inactives : la mémoire ne grandit pas avec le nombre de comptes. */
  #sweep(now: number): void {
    if (now - this.#swept < this.#windowMs) return;
    this.#swept = now;
    for (const [key, e] of this.#seen)
      if ((e.times.at(-1) ?? 0) <= now - this.#windowMs) this.#seen.delete(key);
  }
}
