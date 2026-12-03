/**
 * Request-side preparation of a recipe document (spec 026 AC3, 026a): the domain validator strips
 * nothing, so this turns `\r\n` into `\n` and trims the text fields before validation, then links
 * ingredients to catalog foods. Pure; never throws.
 */
import type { CatalogEntry } from '../foods/types';
import { normaliseLineBreaks } from '../text';
import { matchIngredients } from './mapping';
import type { RecipeContent, RecipeFoods } from './types';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const clean = (v: unknown): unknown => (typeof v === 'string' ? normaliseLineBreaks(v).trim() : v);
const cleanList = (v: unknown): unknown => (Array.isArray(v) ? v.map(clean) : v);

/** A copy of `input` with the text fields normalised; anything of an unexpected shape is left as is. */
export function normaliseRecipeInput(input: unknown): unknown {
  if (!isObj(input)) return input;
  const out: Obj = { ...input };
  for (const k of ['name', 'notes']) if (k in out) out[k] = clean(out[k]);
  if ('steps' in out) out.steps = cleanList(out.steps);
  if (Array.isArray(out.ingredients)) {
    out.ingredients = out.ingredients.map((ing: unknown) =>
      isObj(ing) && 'name' in ing ? { ...ing, name: clean(ing.name) } : ing,
    );
  }
  if (isObj(out.bimby) && 'steps' in out.bimby) {
    out.bimby = { ...out.bimby, steps: cleanList(out.bimby.steps) };
  }
  if (isObj(out.source)) {
    const s: Obj = { ...out.source };
    if ('label' in s) s.label = clean(s.label);
    if ('url' in s) s.url = clean(s.url);
    out.source = s;
  }
  return out;
}

/**
 * Links ingredients to foods when the input is shaped well enough to match. Matching never makes
 * valid input invalid; on any unexpected shape the input is returned unchanged and the validator
 * reports it.
 */
export function linkIngredients(
  input: unknown,
  catalog: readonly CatalogEntry[],
  foods: RecipeFoods,
): unknown {
  if (!isObj(input) || !Array.isArray(input.ingredients)) return input;
  // `contains` is only ever merged when it is absent or a list of strings; otherwise the validator
  // reports it (badShape / unknownValue) and nothing is rewritten.
  const linkable = (i: unknown): boolean =>
    isObj(i) &&
    typeof i.name === 'string' &&
    (i.contains === undefined ||
      (Array.isArray(i.contains) && i.contains.every((x: unknown) => typeof x === 'string')));
  if (!input.ingredients.every(linkable)) return input;
  return matchIngredients(input as unknown as RecipeContent, catalog, foods).content;
}

/** Normalises the text fields, then links ingredients to foods. Idempotent; never throws. */
export function prepareRecipeInput(
  input: unknown,
  catalog: readonly CatalogEntry[],
  foods: RecipeFoods,
): unknown {
  return linkIngredients(normaliseRecipeInput(input), catalog, foods);
}
