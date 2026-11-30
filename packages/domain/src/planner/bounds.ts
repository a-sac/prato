import { QUICK_MAX_MINUTES } from '../context/bounds';

/**
 * Every planner limit in one place (a net for server-built and model-provided input). Changing a
 * limit needs an ADR. `PORTION_SCALE` is shared with 031.
 */
export const PLANNER_BOUNDS = {
  servings: { min: 1, max: 50 },
  grams: { min: 0, max: 5000 },
  minutes: { min: 0, max: 600 },
  affinity: { min: 0, max: 1 },
  seed: { min: 0, max: 0xffffffff },
  maxNew: { min: 0, max: 7 },
  fridgeDays: { min: 1, max: 4 },
  maxIngredients: 60,
  maxRecipes: 1000,
  maxTags: 20,
  maxRecent: 200,
  maxFixed: 21,
  maxEaters: 2,
  maxBlocked: 1000,
  maxExcludedFoods: 200,
  smallOkWeeklyCap: { min: 0, max: 21 },
  days: 7,
} as const;

/** Portion multipliers a person may eat of one recipe serving (031 uses the same grid). */
export const PORTION_SCALE = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;

/** A scaled amount below this, in a bucket the slot does not list, is a trace (a drizzle of oil). */
export const TRACE_PORTIONS = 0.25;

/** Unverified grams above this share of the serving mass make a fit `unverified`. */
export const UNVERIFIED_SHARE = 0.1;

/** Lunch boxes are quick dishes until 032 plans leftovers for them. */
export const LUNCHBOX_MINUTES = QUICK_MAX_MINUTES;

/** Float slack when comparing scaled portions with a band. */
export const FIT_EPSILON = 1e-9;

/** Weekly cap on `smallOk` dishes per person while 028 has not configured one (ADR-035). */
export const SMALL_OK_WEEKLY_CAP_DEFAULT = 2;
