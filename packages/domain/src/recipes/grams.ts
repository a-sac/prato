import type { Ingredient, RecipeFood } from './types';

/**
 * Edible grams for the whole recipe yield. `g` is the quantity, `ml` multiplies by the food's
 * density (1.0 without a foodId), `unit` by `gramsEach`. q.b. or not computable is `undefined`.
 */
export function ingredientGrams(
  ing: Pick<Ingredient, 'qty' | 'unit' | 'foodId' | 'gramsEach'>,
  food?: Pick<RecipeFood, 'densityGPerMl'>,
): number | undefined {
  if (ing.qty === null) return undefined;
  if (ing.unit === 'g') return ing.qty;
  if (ing.unit === 'unit') return ing.gramsEach === undefined ? undefined : ing.qty * ing.gramsEach;
  if (ing.foodId === undefined) return ing.qty;
  return food?.densityGPerMl === undefined ? undefined : ing.qty * food.densityGPerMl;
}
