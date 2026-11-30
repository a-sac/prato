import type { DayContext, HouseholdContext, Meal, PersonId } from '../context/types';
import type { IsoDate } from '../dates';
import type { ExchangeCategory } from '../foods/types';
import type { DayType, PlanRulesContent } from '../plan-rules/types';
import type { PlannerRecipe } from '../recipes/types';
import type { Sensitivity, SensitivityLevel } from '../sensitivities';

export type { PlannerRecipe };

/** Positive, shared reasons for a pick: never about anyone's diet or health. */
export const SHARED_WHY = [
  'known',
  'new',
  'favourite',
  'quick',
  'fitsTime',
  'notRecent',
  'variety',
  'packable',
  'fixed',
  'leftover',
  'relaxedVariety',
  'relaxedNovelty',
] as const;
export type SharedWhy = (typeof SHARED_WHY)[number];

/** Diet reasons: only ever under `personal[memberId]`. */
export const DIET_WHY = ['fitsSlot', 'components', 'ruleProgress', 'noSlot', 'unverified'] as const;
export type DietWhy = (typeof DIET_WHY)[number];

/** Week-level relaxation ladder, in the order it is applied (030a). Safety is never relaxed. */
export const RELAX_CODES = ['variety', 'novelty', 'knownRatio'] as const;
export type RelaxCode = (typeof RELAX_CODES)[number];

/** Codes a viewer may see for a fixed-meal refusal; `othersCell` hides another member's data. */
export const FIXED_REFUSAL_CODES = ['fixedViolates', 'othersCell'] as const;
export type FixedRefusalCode = (typeof FIXED_REFUSAL_CODES)[number];

export const UNFILLED_CODES = ['noEligibleRecipe', 'noCookTime'] as const;
export type UnfilledCode = (typeof UNFILLED_CODES)[number];

/** Shared violations name a cell, never a member, a sensitivity or a diet reason. */
export const SHARED_VIOLATION_CODES = [
  'unknownRecipe',
  'wrongEaters',
  'unknownEater',
  'wrongMeal',
  'notForEveryone',
  'equipment',
  'tooLong',
  'notPackable',
  'badLeftover',
] as const;
/** Personal violations: only under that member's `personal` entry. */
export const PERSONAL_VIOLATION_CODES = [
  'excess',
  'sensitivity',
  'blocked',
  'excluded',
  'ruleMax',
  'smallOkCap',
] as const;
export const VIOLATION_CODES = [...SHARED_VIOLATION_CODES, ...PERSONAL_VIOLATION_CODES] as const;
export type SharedViolationCode = (typeof SHARED_VIOLATION_CODES)[number];
export type PersonalViolationCode = (typeof PERSONAL_VIOLATION_CODES)[number];
export type ViolationCode = (typeof VIOLATION_CODES)[number];

export type CellKind = 'shared' | 'individual' | 'lunchbox';

export interface Eater {
  readonly memberId: PersonId;
  readonly rules: PlanRulesContent | null;
  /** Seven entries, Monday first; `'rest'` until 039. */
  readonly dayTypes: readonly DayType[];
  readonly sensitivities: readonly {
    readonly id: Sensitivity;
    readonly level: SensitivityLevel;
  }[];
  readonly avoidTags: readonly string[];
  /** Recipe ids this person never eats. */
  readonly blocked: readonly string[];
  /** Food ids this person never eats, even when the category is tolerated (ADR-035): hard. */
  readonly excludedFoodIds: readonly string[];
  /**
   * Most dishes a week containing one of this person's `smallOk` sensitivities (ADR-035): hard.
   * `null` until 028 configures it, meaning `SMALL_OK_WEEKLY_CAP_DEFAULT` (fail closed).
   */
  readonly smallOkWeeklyCap: number | null;
}

export interface FixedMeal {
  readonly key: string;
  readonly recipeId: string;
  readonly leftoverOf?: string;
}

/**
 * Everything the planner needs. Built server-side from both members' constraints (a dedicated read
 * that is never returned); outputs split private data back out (`personal`).
 */
export interface PlannerInput {
  /** A Monday. */
  readonly start: IsoDate;
  /** 029 `ResolvedWeek.days` (never `own`). */
  readonly days: readonly DayContext[];
  readonly household: Pick<HouseholdContext, 'equipment' | 'rhythm'>;
  readonly eaters: readonly Eater[];
  readonly recipes: readonly PlannerRecipe[];
  readonly categoryOfFood: Readonly<Record<string, ExchangeCategory>>;
  readonly seed: number;
  /** `maxNew` defaults to 2 until 028. */
  readonly novelty: { readonly maxNew: number };
  readonly recent: readonly { readonly recipeId: string; readonly date: IsoDate }[];
  readonly affinity: Readonly<Record<string, number>>;
  readonly fixed: readonly FixedMeal[];
}

/** One meal to fill: a (date, meal) for the diners at home, or one lunch box. */
export interface MealCell {
  readonly key: string;
  readonly date: IsoDate;
  readonly meal: Meal;
  readonly kind: CellKind;
  readonly eaters: readonly PersonId[];
  readonly cook: PersonId | null;
  readonly minutes: number;
  /** Lunch boxes need a `packable` recipe. */
  readonly packable: boolean;
}

export interface PlannedMeal {
  readonly key: string;
  readonly date: IsoDate;
  readonly meal: Meal;
  readonly kind: CellKind;
  readonly eaters: readonly PersonId[];
  readonly cook: PersonId | null;
  readonly minutes: number;
  readonly recipeId: string | null;
  readonly leftoverOf: string | null;
  /** `[key]` in 030; 032 extends it with the cells a batch cook covers. */
  readonly cooksFor: readonly string[];
  readonly why: readonly SharedWhy[];
  readonly unfilled?: UnfilledCode;
}

/** A shortfall below a bucket's band at the chosen scale, in portions; 031 fills it. */
export interface Gap {
  readonly bucket: number;
  readonly portions: number;
}

export type ServingFit = 'within' | 'gaps' | 'noSlot' | 'unverified';

/** The seam for 031: one per (cell, eater with rules). */
export interface Serving {
  readonly key: string;
  readonly scale: number;
  readonly gaps: readonly Gap[];
  readonly fit: ServingFit;
  readonly why: readonly DietWhy[];
}

export interface WeekPlanDraft {
  readonly start: IsoDate;
  readonly seed: number;
  readonly meals: readonly PlannedMeal[];
  readonly relaxed: readonly RelaxCode[];
  readonly stats: {
    readonly cells: number;
    readonly filled: number;
    readonly known: number;
    readonly newDistinct: number;
  };
  readonly personal: Readonly<
    Record<
      PersonId,
      { readonly servings: readonly Serving[]; readonly ruleShort: readonly string[] }
    >
  >;
}

/** The parts of a planned meal that `checkWeek` judges. */
export type CheckedMeal = Pick<
  PlannedMeal,
  'key' | 'date' | 'meal' | 'kind' | 'eaters' | 'recipeId' | 'leftoverOf'
>;

export interface Violation<C extends ViolationCode = ViolationCode> {
  readonly code: C;
  /** The meal cell key. */
  readonly key: string;
  /** Plan count-rule id, for `ruleMax` only (personal). */
  readonly ruleId?: string;
}

export interface WeekCheck {
  readonly shared: readonly Violation<SharedViolationCode>[];
  readonly personal: Readonly<Record<PersonId, readonly Violation<PersonalViolationCode>[]>>;
}
