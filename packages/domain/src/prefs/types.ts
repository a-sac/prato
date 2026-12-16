import { PLANNER_BOUNDS } from '../planner/bounds';
import type { PersonalSlot } from '../planner/types';
import { DERIVED_PROTEIN_TAGS } from '../recipes/types';
import type { Sensitivity, SensitivityLevel } from '../sensitivities';

/** One person's food preferences (spec 028, ADR-110): person scope, `self`, app-only. */
export const FOOD_PREFS_VERSION = 1;

export const TASTE_RATINGS = ['pass', 'like', 'love'] as const;
export type TasteRating = (typeof TASTE_RATINGS)[number];

/** Guided setup steps, in flow order (028f). */
export const ONBOARDING_STEPS = [
  'allergies',
  'intolerances',
  'avoid',
  'meals',
  'rhythm',
  'dishes',
  'taste',
  'novelty',
] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export const ONBOARDING_STATUSES = ['new', 'skipped', 'done'] as const;
export type OnboardingStatus = (typeof ONBOARDING_STATUSES)[number];

/** "Prefiro evitar" tags: soft (ranked down by 030a, never excluded). Canonical order. */
export const AVOIDABLE_TAGS = [
  'spicy',
  'fried',
  'raw',
  'soup',
  'salad',
  ...DERIVED_PROTEIN_TAGS,
] as const;
export type AvoidableTag = (typeof AVOIDABLE_TAGS)[number];

/** Personal slots a person without a plan may choose (030b); canonical order. */
export const CHOOSABLE_SLOTS = [
  'breakfast',
  'midMorning',
  'afternoonSnack',
  'supper',
] as const satisfies readonly PersonalSlot[];
export type ChoosableSlot = (typeof CHOOSABLE_SLOTS)[number];

/** Limits of the stored doc and of one ops call. Changing a limit needs an ADR. */
export const FOOD_PREFS_BOUNDS = {
  maxOps: 20,
  maxExcludedFoods: PLANNER_BOUNDS.maxExcludedFoods,
  smallOkCap: { min: 0, max: 7 },
  maxTaste: 1000,
  /**
   * `pass` ratings, each blocking a ref and its alias (bank ref ↔ household copy), so the eater's
   * `blocked` list always fits `PLANNER_BOUNDS.maxBlocked` (ADR-110 addendum).
   */
  maxPass: PLANNER_BOUNDS.maxBlocked / 2,
} as const;

export interface FoodPrefs {
  readonly v: 1;
  /** At most one entry per id, in `SENSITIVITIES` order; `lactose` is never `allergy`. */
  readonly sensitivities: readonly {
    readonly id: Sensitivity;
    readonly level: SensitivityLevel;
  }[];
  /** Catalog food ids, unique and sorted. */
  readonly excludedFoodIds: readonly string[];
  /** Weekly cap on `smallOk` dishes, 0–7; `null` means `SMALL_OK_WEEKLY_CAP_DEFAULT`. */
  readonly smallOkWeeklyCap: number | null;
  readonly avoidTags: readonly AvoidableTag[];
  /** `null` until chosen (030b's default); ignored when the person has an active plan. */
  readonly personalSlots: readonly ChoosableSlot[] | null;
  /** Household recipe uuid or `bankRef(id)` → rating. */
  readonly taste: Readonly<Record<string, TasteRating>>;
  readonly onboarding: {
    readonly status: OnboardingStatus;
    readonly done: readonly OnboardingStep[];
  };
}

declare const validFoodPrefsBrand: unique symbol;

/**
 * A `FoodPrefs` that passed `validateFoodPrefs`. Only `loadFoodPrefs`, `applyFoodPrefsOps` and
 * `defaultFoodPrefs` produce it, and `eaterFromPrefs` takes nothing else, so an unvalidated doc
 * can never reach the planner.
 */
export type ValidFoodPrefs = FoodPrefs & { readonly [validFoodPrefsBrand]: true };

export type FoodPrefsOp =
  | {
      readonly op: 'setSensitivity';
      readonly id: Sensitivity;
      readonly level: SensitivityLevel | null;
    }
  | { readonly op: 'setExcludedFood'; readonly foodId: string; readonly excluded: boolean }
  | { readonly op: 'setSmallOkCap'; readonly cap: number | null }
  | { readonly op: 'setAvoidTag'; readonly tag: AvoidableTag; readonly avoid: boolean }
  | { readonly op: 'setPersonalSlots'; readonly slots: readonly ChoosableSlot[] | null }
  | { readonly op: 'rate'; readonly ref: string; readonly rating: TasteRating | null }
  | { readonly op: 'setStep'; readonly step: OnboardingStep; readonly done: boolean }
  | { readonly op: 'setOnboarding'; readonly status: OnboardingStatus };
