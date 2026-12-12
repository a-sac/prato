import { recipeContains } from './allergens';
import { SENSITIVITIES } from '../sensitivities';
import { ingredientGrams } from './grams';
import type { PlannerRecipe, RecipeContent, RecipeFoods, RecipeProtein } from './types';
import { validateRecipe } from './validate';

export const PROTEIN_TAG: Readonly<Record<RecipeProtein, string | undefined>> = {
  fish: 'fish',
  seafood: 'seafood',
  poultry: 'poultry',
  redMeat: 'red-meat',
  pork: 'pork',
  eggs: 'eggs',
  legumes: 'legumes',
  dairy: 'dairy',
  none: undefined,
};

/** The planner's view of a valid recipe: main version only (not `bimby`). */
export function toPlannerRecipe(
  r: { readonly id: string; readonly content: RecipeContent; readonly known: boolean },
  foods: RecipeFoods,
): PlannerRecipe {
  const c = r.content;
  const derived = PROTEIN_TAG[c.protein];
  return {
    id: r.id,
    known: r.known,
    meals: c.meals,
    totalMinutes: c.totalMinutes,
    activeMinutes: c.activeMinutes,
    equipment: c.equipment,
    // Unconfirmed allergens (unknown food) are treated as containing everything.
    contains: recipeContains(c, foods) ?? [...SENSITIVITIES],
    tags: derived === undefined ? c.tags : [...c.tags, derived],
    protein: c.protein,
    servings: c.servings,
    ingredients: c.ingredients.map((ing) => {
      const food = ing.foodId === undefined ? undefined : foods.get(ing.foodId);
      const grams = ingredientGrams(ing, food);
      return {
        key: ing.key,
        ...(ing.foodId === undefined ? {} : { foodId: ing.foodId }),
        ...(grams === undefined ? {} : { grams }),
      };
    }),
  };
}

const byId = (a: { id: string }, b: { id: string }): number =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/**
 * Planner input: household rows are `known`; bank recipes are not, and are dropped when a household
 * row copied them (`bankId`). Invalid content is skipped and counted, never thrown.
 */
export function recipePool(
  input: {
    readonly household: readonly {
      readonly id: string;
      readonly content: unknown;
      readonly bankId?: string | null;
    }[];
    readonly bank: readonly { readonly id: string; readonly content: unknown }[];
  },
  foods: RecipeFoods,
): { readonly recipes: readonly PlannerRecipe[]; readonly skipped: number } {
  const valid = (content: unknown): boolean => validateRecipe(content, foods).ok;
  // AC11: any household copy hides its bank original, even an invalid one (that copy is skipped
  // and counted, never silently replaced by the bank version).
  const copied = new Set(input.household.filter((h) => h.bankId != null).map((h) => h.bankId));
  const rows = [
    ...input.household.map((h) => ({ id: h.id, content: h.content, known: true })),
    ...input.bank.filter((b) => !copied.has(b.id)).map((b) => ({ ...b, known: false })),
  ];
  const recipes: PlannerRecipe[] = [];
  let skipped = 0;
  for (const row of rows) {
    if (valid(row.content))
      recipes.push(toPlannerRecipe({ ...row, content: row.content as RecipeContent }, foods));
    else skipped += 1;
  }
  return { recipes: recipes.sort(byId), skipped };
}
