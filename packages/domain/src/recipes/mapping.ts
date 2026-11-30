import { normaliseName } from '../foods/normalise';
import type { CatalogEntry } from '../foods/types';
import { RECIPE_BOUNDS as B } from './bounds';
import { ingredientGrams } from './grams';
import type { Ingredient, RecipeContent, RecipeFoods } from './types';

export interface IngredientCoverage {
  readonly total: number;
  readonly mapped: number;
  readonly unmappedPaths: readonly string[];
}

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
  const index = new Map<string, Set<string>>();
  for (const c of catalog) {
    for (const t of [c.name, ...c.aliases]) {
      const k = normaliseName(t);
      index.set(k, (index.get(k) ?? new Set<string>()).add(c.id));
    }
  }
  const unmappedPaths: string[] = [];
  let mapped = 0;
  const ingredients = content.ingredients.map((ing, i) => {
    let out = ing;
    if (ing.foodId === undefined) {
      const hits = index.get(normaliseName(ing.name));
      const [only] = hits?.size === 1 ? [...hits] : [];
      if (only !== undefined && stillValid(ing, only, foods)) out = { ...ing, foodId: only };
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
