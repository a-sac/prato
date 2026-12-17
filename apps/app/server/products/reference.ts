/**
 * The static half of the product index (spec 041c): the food catalog, its grocery reference and
 * the generic non-food list, all committed content under `content/`. Built once per server
 * instance; the household's own rows are merged per request by `buildIndex`.
 */
import {
  groceryFoods,
  type GroceryContent,
  type GroceryFoods,
  type HouseholdProduct,
  productIndex,
  type ProductIndex,
  type ProductReferenceEntry,
} from '@prato/domain';
import groceryJson from '../../../../content/foods/grocery.json' with { type: 'json' };
import referenceJson from '../../../../content/products/reference.json' with { type: 'json' };
import { foodReference } from '../foods/catalog.ts';

interface ProductReference {
  catalog: ReturnType<typeof foodReference>['catalog'];
  foods: GroceryFoods;
  reference: readonly ProductReferenceEntry[];
}

let cached: ProductReference | undefined;

export function productReference(): ProductReference {
  if (cached) return cached;
  const { catalog } = foodReference();
  cached = {
    catalog,
    foods: groceryFoods(catalog, groceryJson as unknown as GroceryContent),
    reference: referenceJson as unknown as readonly ProductReferenceEntry[],
  };
  return cached;
}

/** The product index for one household's rows. */
export function buildIndex(household: readonly HouseholdProduct[]): ProductIndex {
  return productIndex({ ...productReference(), household });
}
