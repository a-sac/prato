import type { HouseholdContext, Meal, PersonId } from '../context/types';
import { daysBetween, type IsoDate } from '../dates';
import type { ExchangeCategory } from '../foods/types';
import { DAY_TYPES, type DayType } from '../plan-rules/types';
import type { PlannerRecipe } from '../recipes/types';
import type { Sensitivity } from '../sensitivities';
import { fitRecipe, type Fit } from './fit';
import {
  planBuckets,
  portionIndex,
  portionsWith,
  slotNeeds,
  type Bucket,
  type PortionIndex,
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
  /** `allergy` and `strict` sensitivities: hard exclusions. `smallOk` is soft (030a). */
  readonly hard: ReadonlySet<Sensitivity>;
  readonly blocked: ReadonlySet<string>;
}

export function prepareEaters(input: {
  readonly start: IsoDate;
  readonly eaters: readonly Eater[];
  readonly categoryOfFood: Readonly<Record<string, ExchangeCategory>>;
}): readonly PreparedEater[] {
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
      hard: new Set(eater.sensitivities.filter((s) => s.level !== 'smallOk').map((s) => s.id)),
      blocked: new Set(eater.blocked),
    };
  });
}

/** The eater's slot needs for a meal on a date, or `null` (no plan, or no such slot that day). */
export function needsFor(p: PreparedEater, date: IsoDate, meal: Meal): SlotNeeds | null {
  if (!p.needs) return null;
  const dayType = p.eater.dayTypes[daysBetween(p.start, date)] ?? 'rest';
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
  return fitRecipe(portionsWith(p.index, recipe), needs);
}

/** A hard sensitivity or block of this eater excludes the recipe. */
export function hardHit(p: PreparedEater, recipe: PlannerRecipe): 'sensitivity' | 'blocked' | null {
  if (recipe.contains.some((c) => p.hard.has(c))) return 'sensitivity';
  if (p.blocked.has(recipe.id)) return 'blocked';
  return null;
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
 * eater's allergies, strict intolerances and blocked dishes, and the plan's maximums at some portion
 * scale. `smallOk` sensitivities and `avoidTags` never exclude (030a ranks them down). A home cell
 * with no cooking time is `noCookTime` and never filled.
 */
export function eligible(
  recipe: PlannerRecipe,
  cell: MealCell,
  eaters: readonly PreparedEater[],
  household: Pick<HouseholdContext, 'equipment'>,
): Eligibility {
  if (cell.kind !== 'lunchbox' && cell.minutes === 0) return { ok: false, reason: 'noCookTime' };
  if (!recipe.meals.includes(cell.meal)) return { ok: false, reason: 'meal' };
  if (!recipe.equipment.every((e) => household.equipment.includes(e)))
    return { ok: false, reason: 'equipment' };
  if (recipe.totalMinutes > cell.minutes) return { ok: false, reason: 'tooLong' };
  if (cell.packable && !recipe.tags.includes('packable'))
    return { ok: false, reason: 'notPackable' };
  const mine: PreparedEater[] = [];
  for (const id of cell.eaters) {
    const p = eaters.find((e) => e.eater.memberId === id);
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
