import { addDays, type IsoDate } from '../dates';
import { usageScore, type ProductUsage } from '../grocery/usage';
import type { PlannerRecipe } from '../recipes/types';
import { hashString } from '../random';
import { SEASONAL, type SeasonalCalendar, type SeasonalSuggestion } from './types';

/** The month (1-12) of the ISO week starting `start`: the month of its Thursday. */
export function weekMonth(start: IsoDate): number {
  return Number(addDays(start, 3).slice(5, 7));
}

/** Catalog ids in season in `month`, sorted and unique. */
export function seasonalFoodIds(cal: SeasonalCalendar, month: number): string[] {
  const out = new Set<string>();
  for (const it of cal.items) if (it.months.includes(month)) for (const f of it.foodIds) out.add(f);
  return [...out].sort();
}

/**
 * At most one in-season item the household rarely buys. The pick depends only on the calendar, the
 * week, the open list and household usage, so every member and device sees the same one.
 */
export function seasonalSuggestion(input: {
  readonly cal: SeasonalCalendar;
  readonly week: IsoDate;
  readonly onList: ReadonlySet<string>;
  readonly usage: ReadonlyMap<string, ProductUsage>;
}): SeasonalSuggestion | null {
  const { cal, week, onList, usage } = input;
  const month = weekMonth(week);
  const ranked: { id: string; h: number; buy: string; phrase: string }[] = [];
  for (const it of cal.items) {
    if (it.buy === null || it.phrase === null || !it.months.includes(month)) continue;
    const key = `food:${it.buy}`;
    if (onList.has(key)) continue;
    const u = usage.get(key);
    if (u !== undefined && usageScore(u, week) >= SEASONAL.habitual) continue;
    ranked.push({ id: it.id, h: hashString(`${week}|${it.id}`), buy: it.buy, phrase: it.phrase });
  }
  ranked.sort((a, b) => a.h - b.h || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const top = ranked[0];
  return top ? { itemId: top.id, key: `food:${top.buy}`, phrase: top.phrase } : null;
}

/** A recipe is seasonal when an in-season ingredient is at least a garnish-free amount per serving. */
export function isSeasonalRecipe(
  recipe: Pick<PlannerRecipe, 'servings' | 'ingredients'>,
  set: ReadonlySet<string>,
): boolean {
  if (recipe.servings <= 0) return false;
  return recipe.ingredients.some(
    (i) =>
      i.foodId !== undefined &&
      set.has(i.foodId) &&
      (i.grams ?? 0) / recipe.servings >= SEASONAL.minGramsPerServing,
  );
}
