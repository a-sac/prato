export const GROCERY_BOUNDS = {
  /** Pack sizes per food. */
  packs: { max: 4, min: 1, maxSize: 25_000 },
  /** Raw needed per cooked gram. */
  factor: { min: 0.2, max: 2 },
  /** Above this need, packs are not solved exactly. */
  exactMax: 200_000,
} as const;
