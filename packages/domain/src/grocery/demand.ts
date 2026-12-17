import type { IsoDate } from '../dates';
import type { PersonalMeal, PlannedMeal } from '../planner/types';
import type { RecipeContent } from '../recipes/types';
import { groceryLines, type ServedPart } from '../servings/cook';
import type { MealGuests } from '../servings/guests';
import type { HouseholdServing } from '../servings/types';
import { partsAt } from '../week/guests';
import type { Demand } from './types';

export interface WeekDemandInput {
  /** The injected "today": food for days before it is already bought. */
  readonly from: IsoDate;
  readonly meals: readonly PlannedMeal[];
  /** Servings of every member; only `mealKey`, `scale` and `components` are read. */
  readonly servings: readonly HouseholdServing[];
  /** Personal meals of every member, flattened. */
  readonly personalMeals: readonly PersonalMeal[];
  readonly recipes: ReadonlyMap<string, RecipeContent>;
  /** Guests of the week (036); required so no caller can forget them. Pass `[]` for none. */
  readonly guests: readonly MealGuests[];
  /**
   * 032e: the week before's cooks that carried-in leftovers come from (`WeekDoc.carryIn`). A chain
   * whose root is one of them was bought with the week before, so it is never bought again.
   */
  readonly carryIn?: readonly { readonly key: string; readonly date: IsoDate }[];
}

export interface WeekDemand {
  /** Anonymous: no member, meal key, date, slot, scale or kind. */
  readonly demand: readonly Demand[];
  /** Counted meals whose recipe is not in `recipes`, or whose leftover chain resolves to none. */
  readonly missingRecipes: number;
}

/**
 * Date of the leftover-chain root; a loop or a break uses the cell's own date. A chain that ends at
 * a carried root (032e) returns `null`: the week before bought it, whatever the root's date.
 */
function rootDate(
  meal: PlannedMeal,
  byKey: ReadonlyMap<string, PlannedMeal>,
  carried: ReadonlySet<string>,
): IsoDate | null {
  const seen = new Set<string>([meal.key]);
  let cur = meal;
  while (cur.leftoverOf !== null) {
    const next = byKey.get(cur.leftoverOf);
    if (!next) return carried.has(cur.leftoverOf) ? null : meal.date;
    if (seen.has(next.key)) return meal.date;
    seen.add(next.key);
    cur = next;
  }
  return cur.date;
}

function rootRecipeId(meal: PlannedMeal, byKey: ReadonlyMap<string, PlannedMeal>): string | null {
  if (meal.recipeId !== null) return meal.recipeId;
  const seen = new Set<string>([meal.key]);
  let cur = meal;
  while (cur.leftoverOf !== null) {
    const next = byKey.get(cur.leftoverOf);
    if (!next || seen.has(next.key)) return null;
    seen.add(next.key);
    cur = next;
    if (cur.recipeId !== null) return cur.recipeId;
  }
  return null;
}

function recipeDemand(
  recipe: RecipeContent,
  parts: readonly ServedPart[],
  use: string | undefined,
): Demand[] {
  const byKey = new Map(recipe.ingredients.map((i) => [i.key, i]));
  return groceryLines(recipe, parts).map((l) => {
    if (l.source === 'component') return { foodId: l.foodId, unit: l.unit, qty: l.raw };
    const ing = byKey.get(l.key);
    return {
      ...(l.foodId !== undefined ? { foodId: l.foodId } : {}),
      ...(ing ? { name: ing.name } : {}),
      unit: l.unit,
      qty: l.raw,
      ...(ing?.gramsEach !== undefined ? { gramsEach: ing.gramsEach } : {}),
      ...(use !== undefined ? { use } : {}),
    };
  });
}

/**
 * The household's demand for the rest of an approved week (040 AC9). Each eaten serving is bought
 * once; food cooked before `from` is skipped, and so is (032e) any meal whose chain ends at a
 * carried-in root, whatever that root's date (the cook's week bought it: a week's meals ahead are
 * passed with its meals); personal meals feed the shared list without any
 * member, key or date (ADR-020). Plan text (items without a food) never reaches the list.
 */
export function weekDemand(input: WeekDemandInput): WeekDemand {
  const byKey = new Map(input.meals.map((m) => [m.key, m]));
  const carried = new Set((input.carryIn ?? []).map((c) => c.key));
  const servedBy = new Map<string, ServedPart[]>();
  for (const s of input.servings) {
    const list = servedBy.get(s.mealKey) ?? [];
    list.push({ scale: s.scale, components: s.components });
    servedBy.set(s.mealKey, list);
  }
  const demand: Demand[] = [];
  let missingRecipes = 0;

  for (const meal of input.meals) {
    if (meal.unfilled !== undefined) continue;
    const id = rootRecipeId(meal, byKey);
    const date = rootDate(meal, byKey, carried);
    if (date === null || date < input.from) continue;
    if (id === null) {
      // A leftover whose chain loops, breaks or has no recipe cannot be bought: surface it.
      if (meal.leftoverOf !== null) missingRecipes += 1;
      continue;
    }
    const recipe = input.recipes.get(id);
    if (!recipe) {
      missingRecipes += 1;
      continue;
    }
    const parts = partsAt(
      { meals: input.meals, servings: input.servings, guests: input.guests },
      meal.key,
    );
    demand.push(...recipeDemand(recipe, parts, meal.kind === 'shared' ? id : undefined));
  }

  for (const pm of input.personalMeals) {
    if (pm.unfilled !== undefined || pm.date < input.from) continue;
    if (pm.recipeId !== null) {
      const recipe = input.recipes.get(pm.recipeId);
      if (!recipe) missingRecipes += 1;
      else {
        const components = (servedBy.get(pm.key) ?? []).flatMap((p) => p.components);
        demand.push(...recipeDemand(recipe, [{ scale: pm.scale, components }], undefined));
      }
    }
    for (const item of pm.items)
      if (item.foodId !== null) demand.push({ foodId: item.foodId, unit: 'g', qty: item.grams });
  }

  return { demand, missingRecipes };
}
