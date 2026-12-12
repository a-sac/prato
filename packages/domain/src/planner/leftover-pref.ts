import type { Result } from '../result';

/** A person's own "eats reheated leftovers" preference (spec 032b). Own row only, never shared. */
export interface LeftoverPref {
  readonly eatsLeftovers: boolean;
}

export const DEFAULT_LEFTOVER_PREF: LeftoverPref = { eatsLeftovers: true };

/**
 * Strict write-side check: a plain object with exactly one key, `eatsLeftovers`, a boolean.
 * Anything else is `INVALID_LEFTOVERS`.
 */
export function parseLeftoverPref(input: unknown): Result<LeftoverPref, 'INVALID_LEFTOVERS'> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, error: 'INVALID_LEFTOVERS' };
  }
  const keys = Object.keys(input);
  const value = (input as Record<string, unknown>).eatsLeftovers;
  if (keys.length !== 1 || keys[0] !== 'eatsLeftovers' || typeof value !== 'boolean') {
    return { ok: false, error: 'INVALID_LEFTOVERS' };
  }
  return { ok: true, value: { eatsLeftovers: value } };
}

/** Total read-side mapping of a stored value: a non-boolean reads as `true` (the default). */
export function toLeftoverPref(raw: unknown): LeftoverPref {
  return typeof raw === 'boolean' ? { eatsLeftovers: raw } : DEFAULT_LEFTOVER_PREF;
}
