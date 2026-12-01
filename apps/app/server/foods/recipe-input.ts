/**
 * Request-side preparation of a recipe document (spec 026 AC3, 026a): the domain validator strips
 * nothing, so this turns `\r\n` into `\n` and trims the text fields before validation, then links
 * ingredients to catalog foods. Pure; never throws.
 */
import {
  type CatalogEntry,
  matchIngredients,
  normaliseLineBreaks,
  type RecipeContent,
  type RecipeFoods,
} from '@prato/domain';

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
  if (!input.ingredients.every((i: unknown) => isObj(i) && typeof i.name === 'string'))
    return input;
  try {
    return matchIngredients(input as unknown as RecipeContent, catalog, foods).content;
  } catch {
    return input;
  }
}
