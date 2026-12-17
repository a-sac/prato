import type { CookingRhythm, DayContext, Meal, PersonId } from '../context/types';
import type { IsoDate } from '../dates';
import type { SharingPrefs } from '../household/visibility';
import type {
  CarryRoot,
  CellKind,
  PersonalMeal,
  PersonalSlot,
  PlannedMeal,
  RelaxCode,
  Serving,
  WeekPlanDraft,
} from '../planner/types';
import type { MealGuests } from '../servings/guests';
import type { HouseholdServing } from '../servings/types';

export const WEEK_DOC_VERSION = 1;

/** A week starts as a `proposta` and becomes `aprovada` once every member approved (ADR-041). */
export const WEEK_STATUS = ['proposta', 'aprovada'] as const;
export type WeekStatus = (typeof WEEK_STATUS)[number];

/** `load*` issue codes (ADR-017: code and path only, never stored text). */
export const WEEK_ISSUE_CODES = [
  'badShape',
  'badVersion',
  'badDate',
  'badId',
  'badCode',
  'badKey',
  'duplicateKey',
  'unknownMember',
  'outOfBounds',
  'tooMany',
] as const;
export type WeekIssueCode = (typeof WEEK_ISSUE_CODES)[number];

/**
 * The stored household week (`week_plan.doc`): household data only. The resolved days it was
 * planned from (never `own`), one 030 cell per `mealCells(days)` entry, the household servings
 * (031, no diet field by type) and the approval state.
 */
export interface WeekDoc {
  readonly v: typeof WEEK_DOC_VERSION;
  readonly start: IsoDate;
  readonly seed: number;
  readonly days: readonly DayContext[];
  readonly meals: readonly PlannedMeal[];
  readonly servings: readonly HouseholdServing[];
  readonly relaxed: readonly RelaxCode[];
  readonly stats: WeekPlanDraft['stats'];
  /** Members who approved, in membership order. */
  readonly approvedBy: readonly PersonId[];
  /** Set the day every member had approved; once set the week stays `aprovada`. */
  readonly approvedAt: IsoDate | null;
  /** Guests per meal (036): household data, anonymous; the key is absent when there are none. */
  readonly guests?: readonly MealGuests[];
  /**
   * The household's fridge days and freezer use when the week was generated (032c): swap
   * candidates and gates judge leftover age with it, so lowering fridge days later never strands a
   * cook and its leftovers (a change is drift instead). Absent (a doc stored before 032c) means the
   * current rhythm.
   */
  readonly leftoverRhythm?: LeftoverRhythm;
  /**
   * 032e: next week's cells planned as leftovers of this week's cooks (dated `start + 7` to
   * `start + 13`, `leftoverOf` a cell of this week, never a bank ref). This week's list buys them;
   * `servings` may key them. Absent means none.
   */
  readonly ahead?: readonly PlannedMeal[];
  /**
   * 032e: the cooks of the week before that its meals ahead came from, as they were when this week
   * was generated (sorted by key). Carried leftovers (`leftoverOf` one of these keys) resolve
   * through it, and a difference from the week before's current meals ahead is drift. Absent
   * means none.
   */
  readonly carryIn?: readonly CarryRoot[];
}

/** The part of the cooking rhythm that judges a leftover's age (032c week snapshot). */
export type LeftoverRhythm = Pick<CookingRhythm, 'fridgeDays' | 'useFreezer'>;

/** The stored person week (`week_plan_person.doc`, `self`): diet data of one member. */
export interface PersonWeekDoc {
  readonly v: typeof WEEK_DOC_VERSION;
  readonly meals: readonly PersonalMeal[];
  readonly servings: readonly Serving[];
  readonly ruleShort: readonly string[];
  /**
   * The member's "Como sobras reaquecidas" when the week was generated (032c): edit gates build
   * eaters from it, so a later change in Eu applies to newly generated weeks only. Absent (a doc
   * stored before 032c) means `true`, the DB default. Own row only; never in a view.
   */
  readonly eatsLeftovers?: boolean;
  /**
   * The relaxation of the cells this member eats (shared and their own) at generation (028e2,
   * ADR-110): their week's `relaxed` notice reads only this, never the week's household codes.
   * Absent (a doc stored before 028e2) reads as not relaxed.
   */
  readonly relaxed?: readonly RelaxCode[];
}

/** What a write touched: a 030 cell of that kind, or the editor's own personal meals. */
export type EditKind = CellKind | 'personal';

export interface WeekMember {
  readonly id: PersonId;
  readonly displayName: string;
  /** The member's own sharing prefs (012b): only decides what others see of their cells. */
  readonly sharing: SharingPrefs;
}

/** A 030 cell as one viewer may see it: hidden facets are absent, never `null`ed. */
export type WeekMealView = Pick<
  PlannedMeal,
  'key' | 'date' | 'meal' | 'kind' | 'eaters' | 'cook' | 'minutes'
> &
  Partial<PlannedMeal>;

export interface PersonalMealView {
  readonly key: string;
  readonly date: IsoDate;
  readonly slot: PersonalSlot;
  readonly recipeId: string | null;
  /** Catalog food ids of the meal's plan equivalents (none without a plan). */
  readonly foodIds: readonly string[];
  readonly unfilled?: 'noEligibleRecipe';
}

/** The pure part of `GET /api/weeks/:start` (the server adds `rev`, `drift` and recipe names). */
/** A carried leftover's origin as a view shows it (032e): never its eaters or dish. */
export interface CarriedRoot {
  readonly key: string;
  readonly date: IsoDate;
  readonly meal: Meal;
}

export interface WeekView {
  readonly start: IsoDate;
  readonly status: WeekStatus;
  readonly members: readonly {
    readonly id: PersonId;
    readonly displayName: string;
    readonly isSelf: boolean;
    readonly approved: boolean;
  }[];
  readonly listReady: boolean;
  readonly relaxed: boolean;
  readonly meals: readonly WeekMealView[];
  /**
   * 032e: the week before's cooks that a visible leftover of this view comes from (`leftoverOf` one
   * of these keys), by key, date and meal only, so a carried leftover is labelled with its origin.
   * Absent when there is none.
   */
  readonly carried?: readonly CarriedRoot[];
  /** Guests of every meal: household data, the same for every member. */
  readonly guests: readonly MealGuests[];
  readonly mine: {
    readonly meals: readonly PersonalMealView[];
    readonly servings: readonly HouseholdServing[];
  };
}
