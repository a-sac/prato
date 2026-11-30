import type { CatalogEntry } from '../foods/types';
import type { Issue } from '../result';
import { SENSITIVITIES, type Sensitivity } from '../sensitivities';
import type { RecipeContent, RecipeFoods } from './types';

export const ALLERGEN_ISSUE_CODES = [
  'missingFood',
  'unknownFoodId',
  'unknownValue',
  'duplicate',
  'badShape',
] as const;
export type AllergenIssueCode = (typeof ALLERGEN_ISSUE_CODES)[number];

/**
 * Sorted union of the foods' and the ingredients' own allergens, in `SENSITIVITIES` order.
 * Fails closed: `undefined` (allergens unconfirmed) when any ingredient's `foodId` is not in
 * `foods`, never a list that silently omits that food's allergens.
 */
export function recipeContains(
  content: Pick<RecipeContent, 'ingredients'>,
  foods: RecipeFoods,
): Sensitivity[] | undefined {
  const found = new Set<string>();
  for (const ing of content.ingredients) {
    for (const s of ing.contains ?? []) found.add(s);
    if (ing.foodId === undefined) continue;
    const food = foods.get(ing.foodId);
    if (food === undefined) return undefined;
    for (const s of food.contains) found.add(s);
  }
  return SENSITIVITIES.filter((s) => found.has(s));
}

/** Every catalog id needs an entry (`[]` = reviewed, none); values are distinct `SENSITIVITIES`. */
export function validateAllergenMap(
  map: unknown,
  catalog: readonly Pick<CatalogEntry, 'id'>[],
): { readonly ok: boolean; readonly errors: readonly Issue<AllergenIssueCode>[] } {
  const errors: Issue<AllergenIssueCode>[] = [];
  if (typeof map !== 'object' || map === null || Array.isArray(map)) {
    return { ok: false, errors: [{ code: 'badShape', path: '' }] };
  }
  const entries = Object.entries(map);
  const ids = new Set(catalog.map((c) => c.id));
  const present = new Set(entries.map(([k]) => k));
  for (const c of catalog) if (!present.has(c.id)) errors.push({ code: 'missingFood', path: c.id });
  for (const [id, list] of entries) {
    if (!ids.has(id)) errors.push({ code: 'unknownFoodId', path: id });
    if (!Array.isArray(list)) {
      errors.push({ code: 'badShape', path: id });
      continue;
    }
    const seen = new Set<unknown>();
    list.forEach((v: unknown, i) => {
      const p = `${id}[${String(i)}]`;
      if (typeof v !== 'string' || !(SENSITIVITIES as readonly string[]).includes(v))
        errors.push({ code: 'unknownValue', path: p });
      else if (seen.has(v)) errors.push({ code: 'duplicate', path: p });
      seen.add(v);
    });
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Joins the catalog with the allergen map. Fails closed: a food with no map entry is left out, so a
 * recipe using it is invalid (`unknownFoodId`) instead of looking allergen-free.
 */
export function recipeFoods(
  catalog: readonly Pick<CatalogEntry, 'id' | 'category' | 'densityGPerMl'>[],
  map: Readonly<Record<string, readonly Sensitivity[]>>,
): RecipeFoods {
  return new Map(
    catalog
      .filter((c) => Object.prototype.hasOwnProperty.call(map, c.id))
      .map((c) => [
        c.id,
        {
          category: c.category,
          ...(c.densityGPerMl === undefined ? {} : { densityGPerMl: c.densityGPerMl }),
          contains: SENSITIVITIES.filter((s) => (map[c.id] ?? []).includes(s)),
        },
      ]),
  );
}
