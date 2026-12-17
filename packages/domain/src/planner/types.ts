import type { DayContext, HouseholdContext, Meal, PersonId } from '../context/types';
import type { IsoDate } from '../dates';
import type { ExchangeCategory } from '../foods/types';
import type { DayType, PlanRulesContent, SlotKind } from '../plan-rules/types';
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
  /** `checkPersonal` (030b): a personal meal key that is not one of the person's slots, or a duplicate. */
  'badSlot',
  /**
   * `checkPersonal` (030b): an unknown or untagged recipe, one over `PERSONAL_LIMITS.maxMinutes` or
   * needing equipment the household lacks, an unknown equivalent, a scale off the grid or bad portions.
   */
  'badItem',
  /**
   * `checkAll` (030b): an eater with personal slots whose stored personal meals were not passed
   * (undefined or absent entry). Fails closed; the key is the member id. An empty list is "none".
   */
  'missingPersonal',
  /** 032a: a leftover cell eaten by someone who does not accept leftovers. */
  'noLeftovers',
] as const;
export const VIOLATION_CODES = [...SHARED_VIOLATION_CODES, ...PERSONAL_VIOLATION_CODES] as const;
export type SharedViolationCode = (typeof SHARED_VIOLATION_CODES)[number];
export type PersonalViolationCode = (typeof PERSONAL_VIOLATION_CODES)[number];
export type ViolationCode = (typeof VIOLATION_CODES)[number];

export type CellKind = 'shared' | 'individual' | 'lunchbox';

/** Slots planned per person (030b): every plan slot except the shared lunch and dinner. */
export const PERSONAL_SLOTS = [
  'breakfast',
  'midMorning',
  'afternoonSnack',
  'supper',
  'preWorkout',
  'postWorkout',
] as const satisfies readonly SlotKind[];
export type PersonalSlot = (typeof PERSONAL_SLOTS)[number];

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
  /**
   * Personal slots planned for a person **without** a plan (ADR-041), from the household repertoire
   * at their usual portion. `null` until 028 configures it, meaning `NO_PLAN_SLOTS_DEFAULT`. Ignored
   * when `rules` is set: the plan's own slots decide.
   */
  readonly personalSlots: readonly PersonalSlot[] | null;
  /**
   * 032b's "Como sobras reaquecidas" (own row, server-only): this person may be planned reheated
   * leftovers. Absent means `true`, the DB default. A leftover cell needs every eater to accept.
   */
  readonly acceptsLeftovers?: boolean;
  /**
   * This person's own taste (028e, ADR-110), in [0, 1] per recipe id: ranks their personal cells and
   * every cook eaten by them alone (`individual` and `lunchbox` cells and those cells' leftovers), so
   * another member's ratings never steer (or show through) them. Absent means no taste. A cook for a
   * `shared` cell uses the household's `PlannerInput.affinity`.
   */
  readonly affinity?: Readonly<Record<string, number>>;
}

export interface FixedMeal {
  readonly key: string;
  readonly recipeId: string;
  /** A cell of this week, or (032e) the key of a `PlannerInput.carryIn` root of the week before. */
  readonly leftoverOf?: string;
}

/**
 * A fresh cook of the week before (032e) that some of this week's fixed leftovers come from: its
 * key, when and for whom it was cooked, and the dish. Never a cell of this week.
 */
export interface CarryRoot {
  readonly key: string;
  readonly date: IsoDate;
  readonly meal: Meal;
  readonly eaters: readonly PersonId[];
  readonly recipeId: string;
  /**
   * Who eats a meal ahead of this cook in the week before (sorted), snapshotted at generation:
   * drift is judged per viewer by the leftovers they eat, never by the cook (ADR-094). Absent (a
   * doc stored before it) means `eaters`. The planner ignores it.
   */
  readonly aheadEaters?: readonly PersonId[];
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
  /**
   * 026's allergen map for the foods of the eaters' plan equivalents (030b). A food missing here
   * is treated as containing every sensitivity (fail closed), like an unconfirmed recipe.
   */
  readonly containsOfFood: Readonly<Record<string, readonly Sensitivity[]>>;
  readonly seed: number;
  /**
   * 028g sample only (ADR-110): every candidate's jitter is a hash of (`seed`, cell key, recipe id)
   * instead of a draw from one shared stream, units go in cell-key order instead of fewest options
   * first, and a leftover group is never trimmed for lack of options. Removing a candidate that is
   * never placed then leaves every pick unchanged. Off (absent) for generate.
   */
  readonly stableDraws?: boolean;
  /**
   * `maxNew` defaults to 2 until 028. With `strict` (027d, ADR-109) `maxNew` is a hard cap (the
   * ladder never relaxes novelty) and a `known: false` recipe is only placed on `shared` cells.
   */
  readonly novelty: { readonly maxNew: number; readonly strict?: boolean };
  readonly recent: readonly { readonly recipeId: string; readonly date: IsoDate }[];
  /** The household's taste for shared cells; personal cells use each `Eater.affinity` (028e). */
  readonly affinity: Readonly<Record<string, number>>;
  readonly fixed: readonly FixedMeal[];
  /**
   * 032e: up to seven resolved days right after the week (never `own`). Their cells may only be
   * planned as leftovers of this week's cooks (`WeekPlanDraft.ahead`), never cooked fresh.
   */
  readonly ahead?: { readonly days: readonly DayContext[] };
  /**
   * 032e: cooks of the seven days before `start` that fixed leftovers of this week come from
   * (`FixedMeal.leftoverOf`); leftover roots resolve through them. Absent means none.
   */
  readonly carryIn?: readonly CarryRoot[];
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
  /**
   * The cells this cook covers, always derived from `leftoverOf` (`cooksForOf`, 032a): a fresh or
   * unfilled cell has `[key, …its leftovers in chronological order]`, a leftover `[]`. Never trust a
   * stored or sent value.
   */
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

/** One plan equivalent in a personal meal: `portions` exchanges of `group.equivalents[equivalent]`. */
export interface PersonalItem {
  readonly groupId: string;
  /** Index into the group's equivalents (the plan's own text stays in the plan). */
  readonly equivalent: number;
  /** The equivalent's food, `null` when the plan has not mapped it (then the meal is unverified). */
  readonly foodId: string | null;
  readonly portions: number;
  readonly grams: number;
}

/**
 * A personal slot (breakfast, snacks, pre/post-workout) for one person on one date (030b). Private:
 * only ever under `personal[memberId].meals`. Either a known recipe tagged for the slot at `scale`
 * servings, or the slot's own plan equivalents (`items`, one per exchange). Without a plan it is a
 * recipe at the person's usual portion (`scale` 1, `fit: null`, no targets).
 */
export interface PersonalMeal {
  /** `${date}:${slot}:${memberId}`. */
  readonly key: string;
  readonly date: IsoDate;
  readonly slot: PersonalSlot;
  readonly recipeId: string | null;
  readonly scale: number;
  readonly items: readonly PersonalItem[];
  /** Shortfalls below the slot's band (031 fills them from the plan's equivalents). */
  readonly gaps: readonly Gap[];
  /** `null` for a person without a plan: no targets, no compliance. */
  readonly fit: Exclude<ServingFit, 'noSlot'> | null;
  readonly why: readonly (DietWhy | SharedWhy)[];
  readonly unfilled?: 'noEligibleRecipe';
}

/** The parts of a personal meal `checkPersonal` judges (the server validates the shape first). */
export type CheckedPersonalMeal = Pick<
  PersonalMeal,
  'key' | 'date' | 'slot' | 'recipeId' | 'scale' | 'items'
>;

export interface WeekPlanDraft {
  readonly start: IsoDate;
  readonly seed: number;
  readonly meals: readonly PlannedMeal[];
  /**
   * 032e: next week's cells planned as leftovers of this week's cooks (`PlannerInput.ahead`), in
   * cell order; their personal `Serving`s are in `personal`. Absent when there are none.
   */
  readonly ahead?: readonly PlannedMeal[];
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
      {
        readonly servings: readonly Serving[];
        /** Count rules (tag or group) with a `min` not reached this week or on some day. */
        readonly ruleShort: readonly string[];
        /** Personal slots (030b), in date then slot order. */
        readonly meals: readonly PersonalMeal[];
        /**
         * The relaxation of the cells this member eats (shared and their own, 028e2, ADR-110):
         * what their week's `relaxed` notice reads, never another member's cells.
         */
        readonly relaxed: readonly RelaxCode[];
      }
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
