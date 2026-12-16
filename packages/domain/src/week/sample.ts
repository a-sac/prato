import type { Meal } from '../context/types';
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
 * week would not already show.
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
 * Projects a planner draft onto its 7 days from `start`, keeping only `shared` cells in draft order.
 * A cell whose recipe is unfilled or has no entry in `names` shows `name: null` and counts nowhere.
 */
export function sampleView(
  draft: Pick<WeekPlanDraft, 'start' | 'meals'>,
  names: ReadonlyMap<string, SampleRecipe>,
  people: number,
): SampleWeek {
  const shared = draft.meals.filter((m) => m.kind === 'shared');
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
