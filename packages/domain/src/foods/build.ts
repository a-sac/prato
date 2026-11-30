import { validateNutrients } from './validate';
import {
  FOOD_SOURCE_IDS,
  type CatalogEntry,
  type Food,
  type FoodSourceId,
  type SourceTable,
} from './types';

export interface BuildResult {
  readonly foods: readonly Food[];
  /** Ids with no matching row in any usable table. */
  readonly missing: readonly string[];
  /** Ids whose chosen row fails validation (never silently dropped, never mixed). */
  readonly invalid: readonly string[];
}

const usable = (t: SourceTable): boolean => t.licence.trim() !== '' && t.attribution.trim() !== '';

/**
 * Each food takes all its nutrients from the first table, in preference order
 * (insa-tca > ciqual > usda-fdc), that has its code. Tables without a licence or attribution are ignored.
 */
export function buildFoods(
  catalog: readonly CatalogEntry[],
  tables: readonly SourceTable[],
): BuildResult {
  const ordered = FOOD_SOURCE_IDS.flatMap((s: FoodSourceId) =>
    tables.filter((t) => t.source === s && usable(t)),
  );
  const foods: Food[] = [];
  const missing: string[] = [];
  const invalid: string[] = [];
  for (const entry of catalog) {
    let found: Food | undefined;
    for (const table of ordered) {
      const code = entry.refs[table.source];
      if (code === undefined) continue;
      const row = table.rows.find((r) => r.code === code);
      if (row) {
        found = {
          ...entry,
          nutrients: row.nutrients,
          source: { source: table.source, version: table.version, code },
        };
        break;
      }
    }
    if (!found) missing.push(entry.id);
    else if (!validateNutrients(found.nutrients, 'nutrients').ok) invalid.push(entry.id);
    else foods.push(found);
  }
  return { foods, missing, invalid };
}
