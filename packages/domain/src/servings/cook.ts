import type { IngredientUnit } from '../recipes/types';
import { kitchenRound } from './round';
import type { HouseholdServing } from './types';

/** What cooking needs of a recipe (026's `RecipeContent` satisfies it). */
export interface CookRecipe {
  readonly servings: number;
  readonly ingredients: readonly {
    readonly key: string;
    readonly foodId?: string;
    /** `null` = "q.b.": never scaled. */
    readonly qty: number | null;
    readonly unit: IngredientUnit;
  }[];
}

export type ServedPart = Pick<HouseholdServing, 'scale' | 'components'>;

export interface IngredientLine {
  readonly key: string;
  readonly foodId?: string;
  readonly unit: IngredientUnit;
  /** Unrounded total (040 aggregates these); `null` for "q.b.". */
  readonly raw: number | null;
  /** Kitchen-rounded total for cook mode; `null` for "q.b.". */
  readonly qty: number | null;
}

export interface ComponentLine {
  readonly foodId: string;
  readonly unit: IngredientUnit;
  readonly raw: number;
  readonly qty: number;
}

export interface CookQuantities {
  /** Total servings cooked: Σ scale over eaters. */
  readonly servings: number;
  readonly ingredients: readonly IngredientLine[];
  readonly components: readonly ComponentLine[];
}

const withFood = (foodId: string | undefined) => (foodId === undefined ? {} : { foodId });

/** One person's amount of each ingredient at `scale` servings, rounded for display. */
export function servingIngredients(
  recipe: CookRecipe,
  scale: number,
): readonly Omit<IngredientLine, 'raw'>[] {
  return recipe.ingredients.map((i) => ({
    key: i.key,
    ...withFood(i.foodId),
    unit: i.unit,
    qty: i.qty === null ? null : kitchenRound((scale * i.qty) / recipe.servings, i.unit),
  }));
}

function rawIngredients(recipe: CookRecipe, servings: readonly ServedPart[]) {
  return recipe.ingredients.map((i) => {
    let raw: number | null = null;
    if (i.qty !== null) {
      raw = 0;
      for (const s of servings) raw += (s.scale * i.qty) / recipe.servings;
    }
    return { key: i.key, ...withFood(i.foodId), unit: i.unit, raw };
  });
}

function rawComponents(servings: readonly ServedPart[]) {
  const byKey = new Map<string, { foodId: string; unit: IngredientUnit; raw: number }>();
  for (const s of servings)
    for (const c of s.components) {
      const k = `${c.foodId}\u0000${c.unit}`;
      const line = byKey.get(k) ?? { foodId: c.foodId, unit: c.unit, raw: 0 };
      line.raw += c.qty;
      byKey.set(k, line);
    }
  return [...byKey.values()];
}

/**
 * Cook totals of one meal (AC6): the sum of every eater's serving. Ingredient lines scale the recipe
 * by Σ scale / servings; component lines are grouped by (food, unit). `raw` is unrounded; `qty` is
 * rounded for cook mode ("unit" lines round up).
 */
export function cookQuantities(
  recipe: CookRecipe,
  servings: readonly ServedPart[],
): CookQuantities {
  return {
    servings: servings.reduce((a, s) => a + s.scale, 0),
    ingredients: rawIngredients(recipe, servings).map((l) => ({
      ...l,
      qty: l.raw === null ? null : kitchenRound(l.raw, l.unit, 'cook'),
    })),
    components: rawComponents(servings).map((l) => ({
      ...l,
      qty: kitchenRound(l.raw, l.unit, 'cook'),
    })),
  };
}

export type GroceryLine =
  | {
      readonly source: 'ingredient';
      readonly key: string;
      readonly foodId?: string;
      readonly unit: IngredientUnit;
      readonly raw: number | null;
    }
  | {
      readonly source: 'component';
      readonly foodId: string;
      readonly unit: IngredientUnit;
      readonly raw: number;
    };

/**
 * Unrounded amounts for 040's grocery aggregation, which rounds to packs only after summing the
 * week. No member id: a list line never says who eats what.
 */
export function groceryLines(
  recipe: CookRecipe,
  servings: readonly ServedPart[],
): readonly GroceryLine[] {
  return [
    ...rawIngredients(recipe, servings).map((l) => ({ source: 'ingredient' as const, ...l })),
    ...rawComponents(servings).map((l) => ({ source: 'component' as const, ...l })),
  ];
}
