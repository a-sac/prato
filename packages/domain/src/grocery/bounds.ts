export const GROCERY_BOUNDS = {
  /** Pack sizes per food. */
  packs: { max: 4, min: 1, maxSize: 25_000 },
  /** Raw needed per cooked gram. */
  factor: { min: 0.2, max: 2 },
  /** Pack search is exact up to this many DP states (need in units of the packs' gcd); beyond it, largest packs only. */
  exactMax: 4000,
} as const;

export const PRODUCT_BOUNDS = {
  nameMax: 60,
  aliasesMax: 5,
  /** Live custom products per household. */
  customMax: 500,
  /** Recurring quantity, in the product's unit. */
  recurringQty: { unit: { min: 1, max: 50 }, mass: { min: 1, max: 25_000 } },
} as const;
