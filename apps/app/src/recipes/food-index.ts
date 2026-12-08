/**
 * The food catalog and its allergen map behind a small lookup (spec 026h). The only client module
 * that imports `content/foods/`; it is loaded lazily (`use-food-index.ts`), never in the entry
 * chunk, and so are the domain functions it wraps. A map that does not cover the catalog means no
 * lookup (fail closed).
 */
import {
  catalogFood,
  catalogMatch,
  foodSuggestIndex,
  suggestFoods,
  validateAllergenMap,
} from '@prato/domain';
import type { CatalogEntry, Sensitivity } from '@prato/domain';
import catalogJson from '../../../../content/foods/catalog.json';
import allergensJson from '../../../../content/foods/allergens.json';
import type { FoodLookup } from './use-food-index.ts';

const catalog = catalogJson as unknown as readonly CatalogEntry[];

function build(): FoodLookup | undefined {
  if (!validateAllergenMap(allergensJson, catalog).ok) return undefined;
  const index = foodSuggestIndex(
    catalog,
    allergensJson as unknown as Record<string, Sensitivity[]>,
  );
  return {
    suggest: (query) => suggestFoods(index, query),
    match: (name) => catalogMatch(index, name),
    food: (id) => catalogFood(index, id),
  };
}

export const foodLookup: FoodLookup | undefined = build();
