/**
 * The reference food catalog and its allergen map (spec 026a), loaded once per server instance.
 * Both are committed reference content under `content/foods/`; esbuild bundles the JSON. A map that
 * does not cover the catalog (`validateAllergenMap`) fails loudly at first use, never silently.
 */
import {
  type CatalogEntry,
  recipeFoods,
  type RecipeFoods,
  type Sensitivity,
  validateAllergenMap,
} from '@prato/domain';
import catalogJson from '../../../../content/foods/catalog.json' with { type: 'json' };
import allergensJson from '../../../../content/foods/allergens.json' with { type: 'json' };

export interface FoodReference {
  catalog: readonly CatalogEntry[];
  foods: RecipeFoods;
}

let cached: FoodReference | undefined;

export function foodReference(): FoodReference {
  if (cached) return cached;
  const catalog = catalogJson as unknown as readonly CatalogEntry[];
  if (!validateAllergenMap(allergensJson, catalog).ok) throw new Error('allergen_map_invalid');
  cached = {
    catalog,
    foods: recipeFoods(catalog, allergensJson as unknown as Record<string, Sensitivity[]>),
  };
  return cached;
}
