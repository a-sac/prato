import {
  buildFoods,
  validateCatalog,
  validateSourceTable,
  type CatalogEntry,
  type Food,
  type ImportedSourceTable,
} from '@prato/domain';
import catalogJson from '../../../../content/foods/catalog.json' with { type: 'json' };
import ciqualJson from '../../../../content/foods/sources/ciqual-2025.json' with { type: 'json' };
import { INSA_VERSION } from '../../scripts/foods/insa-build.ts';

export interface FoodData {
  readonly foods: readonly Food[];
  byId: (id: string) => Food | undefined;
  readonly versions: { readonly 'insa-tca': string | null; readonly ciqual: string };
}

/**
 * Builds the food table once, at cold start. Throws on an invalid or unexpected INSA table, so the
 * build smoke check fails the build (spec 021b).
 */
export function createFoodData(insa: ImportedSourceTable | null): FoodData {
  const catalog = catalogJson as unknown as CatalogEntry[];
  const ciqual = ciqualJson as unknown as ImportedSourceTable;
  if (!validateCatalog(catalog).ok) throw new Error('foods: catalog invalid');
  if (!validateSourceTable(ciqual).ok) throw new Error('foods: ciqual table invalid');
  if (insa !== null) {
    if (!validateSourceTable(insa).ok) throw new Error('foods: insa table invalid');
    if (insa.source !== 'insa-tca' || insa.version !== INSA_VERSION) {
      throw new Error('foods: insa table is not the pinned version');
    }
  }
  const built = buildFoods(catalog, insa ? [insa, ciqual] : [ciqual]);
  if (built.invalid.length > 0) throw new Error('foods: invalid nutrients in built table');
  const index = new Map(built.foods.map((f) => [f.id, f]));
  return {
    foods: built.foods,
    byId: (id) => index.get(id),
    versions: { 'insa-tca': insa?.version ?? null, ciqual: ciqual.version },
  };
}
