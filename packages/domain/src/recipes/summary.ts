import { EXCHANGE_CATEGORIES, type ExchangeCategory } from '../foods/types';
import { ingredientGrams } from './grams';
import type { RecipeContent, RecipeFoods } from './types';

export interface ServingSummary {
  readonly gramsByCategory: Readonly<Record<ExchangeCategory, number>>;
  /** Grams of ingredients with no (known) food, so no category. */
  readonly unverifiedGrams: number;
  /** Ingredients quantified "q.b.", counted as 0 g. */
  readonly qbCount: number;
}

/** Edible grams per serving. Recipe data only; the plan-specific exchange maths is 030's. */
export function servingSummary(content: RecipeContent, foods: RecipeFoods): ServingSummary {
  const by = Object.fromEntries(EXCHANGE_CATEGORIES.map((c) => [c, 0])) as Record<
    ExchangeCategory,
    number
  >;
  let unverifiedGrams = 0;
  let qbCount = 0;
  for (const ing of content.ingredients) {
    if (ing.qty === null) qbCount += 1;
    const food = ing.foodId === undefined ? undefined : foods.get(ing.foodId);
    const grams = ingredientGrams(ing, food);
    if (grams === undefined) continue;
    const perServing = grams / content.servings;
    if (food === undefined) unverifiedGrams += perServing;
    else by[food.category] += perServing;
  }
  return { gramsByCategory: by, unverifiedGrams, qbCount };
}
