import type { DayContext, Meal } from '../context/types';
import { addDays, type IsoDate } from '../dates';
import type { WeekPlanDraft } from '../planner/types';

/** What the sample needs of a picked recipe: its name and whether it is a household dish. */
export interface SampleRecipe {
  readonly name: string;
  readonly known: boolean;
}

/**
 * The onboarding "sample week" (028g AC15): shared cells only, as names. Never a key, code, `why`,
 * relaxation, serving, eater or single-eater cell, so it shows the other member nothing a shared
 * week would not already show. A one-person household has no shared cell and sees its own cells.
 */
export interface SampleWeek {
  readonly start: IsoDate;
  readonly people: number;
  readonly days: readonly {
    readonly date: IsoDate;
    readonly meals: readonly { readonly meal: Meal; readonly name: string | null }[];
  }[];
  /** Distinct household dishes on shared cells. */
  readonly known: number;
  /** Distinct new dishes (bank ideas, fresh copies) on shared cells. */
  readonly new: number;
}

/**
 * The days the sample plans. With two or more members only the meals two or more eat at home stay:
 * lone diners and lunch boxes are cleared, so the planner never places a single-eater cell and a
 * member's prefs that touch only their own single-eater cells cannot move the shared picks (seeded
 * draws, variety, novelty and cap counters). A one-person household keeps every cell (its own).
 */
export function sampleDays(days: readonly DayContext[], people: number): readonly DayContext[] {
  if (people <= 1) return days;
  return days.map((d) => ({
    ...d,
    meals: {
      lunch: sharedOnly(d.meals.lunch),
      dinner: sharedOnly(d.meals.dinner),
    },
  }));
}

const sharedOnly = (m: DayContext['meals']['lunch']): DayContext['meals']['lunch'] =>
  m.diners.length >= 2 ? { ...m, lunchboxes: [] } : { ...m, diners: [], lunchboxes: [] };

/**
 * Projects a planner draft onto its 7 days from `start`, keeping only `shared` cells in draft order
 * (every cell in a one-person household: they are all the caller's own). A cell whose recipe is
 * unfilled or has no entry in `names` shows `name: null` and counts nowhere.
 */
export function sampleView(
  draft: Pick<WeekPlanDraft, 'start' | 'meals'>,
  names: ReadonlyMap<string, SampleRecipe>,
  people: number,
): SampleWeek {
  const shared = people <= 1 ? draft.meals : draft.meals.filter((m) => m.kind === 'shared');
  const known = new Set<string>();
  const fresh = new Set<string>();
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(draft.start, i);
    return {
      date,
      meals: shared
        .filter((m) => m.date === date)
        .map((m) => {
          const r = m.recipeId === null ? undefined : names.get(m.recipeId);
          if (r && m.recipeId !== null) (r.known ? known : fresh).add(m.recipeId);
          return { meal: m.meal, name: r?.name ?? null };
        }),
    };
  });
  return { start: draft.start, people, days, known: known.size, new: fresh.size };
}
