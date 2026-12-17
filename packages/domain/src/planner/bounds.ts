import { QUICK_MAX_MINUTES } from '../context/bounds';
import type { PersonalSlot } from './types';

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
  /** 032e: cooks of the week before that this week's fixed leftovers come from. */
  maxCarryIn: 21,
  maxEaters: 2,
  maxBlocked: 1000,
  maxExcludedFoods: 200,
  /** Foods in `containsOfFood`, and allergens listed per food (the sensitivity list is short). */
  maxContainsFoods: 5000,
  maxContainsPerFood: 20,
  smallOkWeeklyCap: { min: 0, max: 21 },
  days: 7,
} as const;

/** Portion multipliers a person may eat of one recipe serving (031 uses the same grid). */
export const PORTION_SCALE = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;

/** A scaled amount below this, in a bucket the slot does not list, is a trace (a drizzle of oil). */
export const TRACE_PORTIONS = 0.25;

/** Unverified grams above this share of the serving mass make a fit `unverified`. */
export const UNVERIFIED_SHARE = 0.1;

/** A lunch box with no leftover source is a quick dish (030a); 032a plans leftovers first. */
export const LUNCHBOX_MINUTES = QUICK_MAX_MINUTES;

/** Float slack when comparing scaled portions with a band. */
export const FIT_EPSILON = 1e-9;

/** Weekly cap on `smallOk` dishes per person while 028 has not configured one (ADR-035). */
export const SMALL_OK_WEEKLY_CAP_DEFAULT = 2;

/**
 * 030a score weights (ADR-042). A higher score is a better pick; ties go to the smaller recipe id.
 * `jitter` scales one seeded draw per (cell, candidate), so seeds vary near-equal picks only.
 */
export const PLANNER_WEIGHTS = {
  fit: 3,
  known: 1,
  affinity: 1,
  notRecent: 0.5,
  sameProteinPrev: 0.5,
  soft: 1,
  rulePressure: 1,
  effortEase: 0.5,
  jitter: 0.3,
} as const;

/** 030a quotas and variety limits. Variety and novelty are relaxable, in `RELAX_CODES` order. */
export const PLANNER_QUOTAS = {
  /** Share of fillable cells that should be known dishes. */
  knownShare: 0.7,
  /** Fresh cooks of one recipe per week. */
  maxFreshCooks: 2,
  /** Two fresh cooks of one recipe are at least this many calendar days apart. */
  minRepeatGapDays: 3,
  /** A recipe eaten this many days before a cell (or fewer) is recent. */
  recentDays: 7,
  /** Affinity from which a pick is explained as a favourite. */
  favouriteAffinity: 0.5,
  /** Reheated meals one fresh cook may cover (032a). */
  maxLeftovers: 6,
} as const;

/** Most days between a cook and a reheated meal from the freezer (032a, needs `freezes`). */
export const FROZEN_MAX_DAYS = 7;

/**
 * 030b personal slots (ADR-052). A recipe for a personal slot must be quick (no cook-time cell
 * covers it). A food or recipe is used at most `maxUses` times a week per person in personal slots
 * before variety relaxes. Item portions in a patched meal use 020's `PLAN_BOUNDS.portions`.
 */
export const PERSONAL_LIMITS = {
  maxMinutes: QUICK_MAX_MINUTES,
  maxUses: 2,
} as const;

/** Personal slots of a person without a plan until 028 configures them (ADR-041, ADR-052). */
export const NO_PLAN_SLOTS_DEFAULT: readonly PersonalSlot[] = ['breakfast', 'afternoonSnack'];
