import type { HouseholdContext, Meal, PersonId } from '../context/types';
import { daysBetween, type IsoDate } from '../dates';
import type { ExchangeCategory } from '../foods/types';
import { DAY_TYPES, type DayType } from '../plan-rules/types';
import { PACKABLE_TAG, type PlannerRecipe } from '../recipes/types';
import { matchedBy, type Sensitivity } from '../sensitivities';
import { fitRecipe, fitWithExtras, type Fit } from './fit';
import {
  planBuckets,
  portionIndex,
  portionsWith,
  recipeProfile,
  slotNeeds,
  type Bucket,
  type PortionIndex,
  type RecipePortions,
  type RecipeProfile,
  type SlotNeeds,
} from './needs';
import type { Eater, MealCell } from './types';

/** One eater with their plan precomputed. Private: never returned by a server. */
export interface PreparedEater {
  readonly eater: Eater;
  readonly start: IsoDate;
  readonly buckets: readonly Bucket[];
  readonly index: PortionIndex | null;
  readonly needs: Readonly<Record<DayType, Readonly<Record<Meal, SlotNeeds | null>>>> | null;
  /**
   * `allergy` and `strict` sensitivities as recipe `contains` values that hit them (see
   * `matchedBy`): hard exclusions. `smallOk` is soft per dish (030a), capped per week.
   */
  readonly hard: ReadonlySet<Sensitivity>;
  /** `smallOk` sensitivities, as recipe `contains` values that hit them. */
  readonly smallOk: ReadonlySet<Sensitivity>;
  readonly blocked: ReadonlySet<string>;
  readonly excludedFoods: ReadonlySet<string>;
  /** Per-recipe memo of portions, fits and the hard hit (inputs are immutable). */
  readonly memo: WeakMap<PlannerRecipe, Memo>;
  /** Per-recipe ingredient profiles, one map shared by every eater of a `prepareEaters` call. */
  readonly profiles: WeakMap<PlannerRecipe, RecipeProfile>;
  /** Day type per date, filled on first use. */
  readonly dayTypeOf: Map<IsoDate, DayType>;
}

interface Memo {
  portions?: RecipePortions;
  hit?: HardHit | null;
  /** Fit per slot needs (shared by every date with the same day type and meal). */
  fits?: Map<SlotNeeds, Fit>;
}

export type HardHit = 'sensitivity' | 'blocked' | 'excluded';

const matchSet = (ids: readonly Sensitivity[]): ReadonlySet<Sensitivity> =>
  new Set(ids.flatMap(matchedBy));

const profileOf = (p: PreparedEater, recipe: PlannerRecipe): RecipeProfile => {
  let r = p.profiles.get(recipe);
  if (!r) {
    r = recipeProfile(recipe);
    p.profiles.set(recipe, r);
  }
  return r;
};

const memoOf = (p: PreparedEater, recipe: PlannerRecipe): Memo => {
  let m = p.memo.get(recipe);
  if (!m) {
    m = {};
    p.memo.set(recipe, m);
  }
  return m;
};

/** The recipe has one of the eater's `smallOk` sensitivities (counted against their weekly cap). */
export function smallOkHit(p: PreparedEater, recipe: PlannerRecipe): boolean {
  return recipe.contains.some((c) => p.smallOk.has(c));
}

export function prepareEaters(input: {
  readonly start: IsoDate;
  readonly eaters: readonly Eater[];
  readonly categoryOfFood: Readonly<Record<string, ExchangeCategory>>;
}): readonly PreparedEater[] {
  const profiles = new WeakMap<PlannerRecipe, RecipeProfile>();
  return input.eaters.map((eater) => {
    const rules = eater.rules;
    const buckets = rules ? planBuckets(rules, input.categoryOfFood) : [];
    const needs = rules
      ? (Object.fromEntries(
          DAY_TYPES.map((dt) => [
            dt,
            {
              lunch: slotNeeds(rules, buckets, dt, 'lunch'),
              dinner: slotNeeds(rules, buckets, dt, 'dinner'),
            },
          ]),
        ) as Record<DayType, Record<Meal, SlotNeeds | null>>)
      : null;
    return {
      eater,
      start: input.start,
      buckets,
      index: rules ? portionIndex(rules, buckets, input.categoryOfFood) : null,
      needs,
      hard: matchSet(eater.sensitivities.filter((s) => s.level !== 'smallOk').map((s) => s.id)),
      smallOk: matchSet(eater.sensitivities.filter((s) => s.level === 'smallOk').map((s) => s.id)),
      blocked: new Set(eater.blocked),
      excludedFoods: new Set(eater.excludedFoodIds),
      memo: new WeakMap(),
      profiles,
      dayTypeOf: new Map(),
    };
  });
}

/** The eater's slot needs for a meal on a date, or `null` (no plan, or no such slot that day). */
export function needsFor(p: PreparedEater, date: IsoDate, meal: Meal): SlotNeeds | null {
  if (!p.needs) return null;
  let dayType = p.dayTypeOf.get(date);
  if (dayType === undefined) {
    dayType = p.eater.dayTypes[daysBetween(p.start, date)] ?? 'rest';
    p.dayTypeOf.set(date, dayType);
  }
  return p.needs[dayType][meal];
}

/** `null` when the eater has no plan or no slot for that meal; otherwise the AC4 fit. */
export function fitFor(
  p: PreparedEater,
  recipe: PlannerRecipe,
  date: IsoDate,
  meal: Meal,
): Fit | null {
  const needs = needsFor(p, date, meal);
  if (!needs || !p.index) return null;
  const m = memoOf(p, recipe);
  m.fits ??= new Map();
  let fit = m.fits.get(needs);
  if (!fit) {
    m.portions ??= portionsWith(p.index, recipe, profileOf(p, recipe));
    fit = fitRecipe(m.portions, needs);
    m.fits.set(needs, fit);
  }
  return fit;
}

/**
 * `fitFor` with extras (032f): the main at the chosen scale plus each extra at one serving. Same as
 * `fitFor` without extras; `null` without a plan or slot.
 */
export function fitWithExtrasFor(
  p: PreparedEater,
  main: PlannerRecipe,
  extras: readonly PlannerRecipe[],
  date: IsoDate,
  meal: Meal,
): Fit | null {
  if (extras.length === 0) return fitFor(p, main, date, meal);
  const needs = needsFor(p, date, meal);
  const index = p.index;
  if (!needs || !index) return null;
  const portions = (r: PlannerRecipe) => {
    const m = memoOf(p, r);
    m.portions ??= portionsWith(index, r, profileOf(p, r));
    return m.portions;
  };
  return fitWithExtras(portions(main), extras.map(portions), needs);
}

/** A hard sensitivity, a block or an always-excluded food of this eater excludes the recipe. */
export function hardHit(p: PreparedEater, recipe: PlannerRecipe): HardHit | null {
  const m = memoOf(p, recipe);
  if (m.hit !== undefined) return m.hit;
  let hit: HardHit | null = null;
  if (recipe.contains.some((c) => p.hard.has(c))) hit = 'sensitivity';
  else if (p.blocked.has(recipe.id)) hit = 'blocked';
  else if (p.excludedFoods.size > 0) {
    const { grams, ungrammed } = profileOf(p, recipe);
    for (const id of p.excludedFoods) if (grams.has(id) || ungrammed.has(id)) hit = 'excluded';
  }
  m.hit = hit;
  return hit;
}

export const INELIGIBLE_REASONS = [
  'meal',
  'equipment',
  'noCookTime',
  'tooLong',
  'notPackable',
  'notForEveryone',
  'excess',
] as const;
export type IneligibleReason = (typeof INELIGIBLE_REASONS)[number];

export type Eligibility =
  | {
      readonly ok: true;
      /** Per cell eater: the fit, or `null` without a plan or slot. Private per member. */
      readonly fits: Readonly<Record<PersonId, Fit | null>>;
    }
  | { readonly ok: false; readonly reason: IneligibleReason };

/**
 * Hard constraints only, never relaxed: meal, equipment, total time, lunch-box packability, every
 * eater's allergies, strict intolerances, blocked dishes and always-excluded foods, and the plan's
 * maximums at some portion scale. A single `smallOk` dish and `avoidTags` never exclude (030a ranks
 * them down; the weekly `smallOk` cap is judged over the week by `checkWeek`). A home cell with no
 * cooking time is `noCookTime` and never filled; with `reheat` (032a) time and equipment are skipped. Per-recipe work is memoised on `PreparedEater`, so
 * reuse one `prepareEaters` result across cells.
 */
export function eligible(
  recipe: PlannerRecipe,
  cell: MealCell,
  eaters: readonly PreparedEater[],
  household: Pick<HouseholdContext, 'equipment'>,
  opts: { readonly reheat?: boolean } = {},
): Eligibility {
  // A reheated leftover (032a) is not cooked there: time and equipment were judged at its cook.
  const cooked = opts.reheat !== true;
  if (cooked && cell.kind !== 'lunchbox' && cell.minutes === 0)
    return { ok: false, reason: 'noCookTime' };
  if (!recipe.meals.includes(cell.meal)) return { ok: false, reason: 'meal' };
  if (cooked)
    for (const e of recipe.equipment)
      if (!household.equipment.includes(e)) return { ok: false, reason: 'equipment' };
  if (cooked && recipe.totalMinutes > cell.minutes) return { ok: false, reason: 'tooLong' };
  if (cell.packable && !recipe.tags.includes(PACKABLE_TAG))
    return { ok: false, reason: 'notPackable' };
  const mine: PreparedEater[] = [];
  for (const id of cell.eaters) {
    let p: PreparedEater | undefined;
    for (const e of eaters) if (e.eater.memberId === id) p = e;
    // Fail closed: an eater the planner knows nothing about can never be cleared.
    if (!p || hardHit(p, recipe)) return { ok: false, reason: 'notForEveryone' };
    mine.push(p);
  }
  const fits: [PersonId, Fit | null][] = [];
  for (const p of mine) {
    const fit = fitFor(p, recipe, cell.date, cell.meal);
    if (fit && !fit.ok) return { ok: false, reason: 'excess' };
    fits.push([p.eater.memberId, fit]);
  }
  return { ok: true, fits: Object.fromEntries(fits) };
}
