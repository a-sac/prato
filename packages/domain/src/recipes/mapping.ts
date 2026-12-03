import { buildNameIndex, uniqueHit, type Coverage } from '../foods/mapping';
import type { CatalogEntry } from '../foods/types';
import { SENSITIVITIES } from '../sensitivities';
import { RECIPE_BOUNDS as B } from './bounds';
import { ingredientGrams } from './grams';
import type { Ingredient, RecipeContent, RecipeFoods } from './types';

export type IngredientCoverage = Coverage;

/** Would `foodId` keep the ingredient valid (AC5)? The grams must be computable and in bounds. */
function stillValid(ing: Ingredient, foodId: string, foods: RecipeFoods): boolean {
  const food = foods.get(foodId);
  if (food === undefined) return false;
  if (ing.qty === null) return true;
  const grams = ingredientGrams({ ...ing, foodId }, food);
  return grams !== undefined && grams <= B.gramsMax;
}

/**
 * Sets `foodId` only where it is absent, the normalised name equals exactly one catalog name or
 * alias and the ingredient stays valid. Nothing else changes; idempotent. Coverage holds only
 * counts and paths.
 */
export function matchIngredients(
  content: RecipeContent,
  catalog: readonly Pick<CatalogEntry, 'id' | 'name' | 'aliases'>[],
  foods: RecipeFoods,
): { readonly content: RecipeContent; readonly coverage: IngredientCoverage } {
  const index = buildNameIndex(catalog);
  const unmappedPaths: string[] = [];
  let mapped = 0;
  const ingredients = content.ingredients.map((ing, i) => {
    let out = ing;
    if (ing.foodId === undefined) {
      const only = uniqueHit(index, ing.name);
      if (only !== undefined && stillValid(ing, only, foods)) out = { ...ing, foodId: only };
      else if (only !== undefined) {
        // Allergens follow the food identity, never the grams: an exact-name match that cannot be
        // linked (unit/grams) still carries the food's allergens. Only ever adds.
        // A `contains` that is not an array of known values is left for the validator to report.
        const add = foods.get(only)?.contains ?? [];
        const own: unknown = ing.contains;
        const valid =
          own === undefined ||
          (Array.isArray(own) && own.every((s) => SENSITIVITIES.some((k) => k === s)));
        if (valid) {
          const have = new Set<string>(own ?? []);
          if (add.some((s) => !have.has(s)))
            out = {
              ...ing,
              contains: SENSITIVITIES.filter((s) => have.has(s) || add.includes(s)),
            };
        }
      }
    }
    if (out.foodId !== undefined && foods.has(out.foodId)) mapped += 1;
    else unmappedPaths.push(`ingredients[${String(i)}]`);
    return out;
  });
  return {
    content: { ...content, ingredients },
    coverage: { total: ingredients.length, mapped, unmappedPaths },
  };
}
