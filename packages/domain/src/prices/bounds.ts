import { GROCERY_BOUNDS } from '../grocery/bounds';

export const PRICE_BOUNDS = {
  /** Integer euro cents per pack. */
  priceCents: { min: 1, max: 100_000 },
  /** Pack size: g/ml, or a count of units. */
  pack: { mass: { min: 1, max: GROCERY_BOUNDS.packs.maxSize }, unit: { min: 1, max: 100 } },
  /** Fixed pack size of a loose ("vendido a peso") item: 1 kg, 1 l or 1 unit. */
  loosePack: { g: 1000, ml: 1000, unit: 1 },
  /** Highest accepted unit price, in cents per kg/l, and per unit. */
  maxUnitPriceCents: { mass: 1_500_000, unit: 100_000 },
  /** Points older than this stop counting in estimates. */
  maxAgeDays: 365,
  /** Points older than this are refused when recorded. */
  maxRecordAgeDays: 730,
  /** A promotion lasts at most this many days after it was observed. */
  promoMaxDays: 62,
  promoMinPacks: { min: 1, max: 10 },
  /** A new unit price this many times above or below the current one needs confirmation. */
  jumpFactor: 3,
  /** The mixed-pack search is exact up to this many DP states; beyond it, one size only. */
  coverExactMax: 1000,
  /** Store comparison thresholds (spec 061, ADR-116). */
  compare: { minCoverage: 0.8, minCommonShare: 0.6, clearAbsCents: 100, clearRel: 0.03 },
  split: { minSavingCents: 300, minSavingShare: 0.05 },
  storesMax: 20,
  storeProductsMax: 3000,
  pointsPerCallMax: 100,
  /** A price seen on the web is not suggested again for a re-check for this many days (063). */
  recheckCooldownDays: 30,
  /** Prices per `record` call over MCP. */
  mcpRecordMax: 20,
  /** A `web` price must have been seen at most this many days ago. */
  webMaxAgeDays: 7,
} as const;
