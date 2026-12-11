export const GROCERY_BOUNDS = {
  /** Pack sizes per food. */
  packs: { max: 4, min: 1, maxSize: 25_000 },
  /** Raw needed per cooked gram. */
  factor: { min: 0.2, max: 2 },
  /** Pack search is exact up to this many DP states (need in units of the packs' gcd); beyond it, largest packs only. */
  exactMax: 4000,
} as const;
