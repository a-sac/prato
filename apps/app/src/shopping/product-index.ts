/**
 * The static half of the product index in the browser (spec 041d): the food catalog, its grocery
 * reference and the generic non-food list. The only client module that imports `content/products/`
 * and `grocery.json`; it is loaded lazily (`use-product-index.ts`), never in the entry chunk.
 */
import { groceryFoods, productIndex } from '@prato/domain';
import type {
  SeasonalCalendar,
  CatalogEntry,
  GroceryContent,
  HouseholdProduct,
  ProductIndex,
  ProductReferenceEntry,
} from '@prato/domain';
import catalogJson from '../../../../content/foods/catalog.json';
import groceryJson from '../../../../content/foods/grocery.json';
import seasonalJson from '../../../../content/seasonal/calendar.json';
import referenceJson from '../../../../content/products/reference.json';

const catalog = catalogJson as unknown as readonly CatalogEntry[];
const foods = groceryFoods(catalog, groceryJson as unknown as GroceryContent);
const reference = referenceJson as unknown as readonly ProductReferenceEntry[];

/** The index for the household's rows (merged with the committed lists). */
export function buildProductIndex(household: readonly HouseholdProduct[]): ProductIndex {
  return productIndex({ catalog, foods, reference, household });
}

/** The seasonal calendar (spec 047b), bundled with the lazy index chunk, not the entry. */
export const seasonalCalendar = seasonalJson as unknown as SeasonalCalendar;
