/**
 * The model-facing recipe input (spec 035a AC1/AC2). Claude sends a recipe without `v`, ingredient
 * keys or `foodId`: the server adds `v: 1`, default `equipment`/`tags` and positional keys, and
 * links foods only by name (`prepareRecipeInput`). Paths match the input's, so `validateRecipe`
 * issue paths need no translation. Pure; never throws; never mutates its input.
 */
import { EQUIPMENT } from '../context/types';
import type { Issue } from '../result';
import { SENSITIVITIES } from '../sensitivities';
import {
  INGREDIENT_UNITS,
  RECIPE_EFFORTS,
  RECIPE_PROTEINS,
  RECIPE_TAGS,
  type Ingredient,
  type RecipeContent,
  type RecipeFoods,
} from './types';

/** One ingredient as Claude sends it. */
export type IngredientInput = Omit<Ingredient, 'key' | 'foodId'>;
/** One recipe as Claude sends it (and as `get` full returns it, 035a3). */
export type RecipeInput = Omit<RecipeContent, 'v' | 'ingredients' | 'equipment' | 'tags'> & {
  readonly equipment?: RecipeContent['equipment'];
  readonly tags?: RecipeContent['tags'];
  readonly ingredients: readonly IngredientInput[];
};

export type RecipeInputResult =
  | { readonly ok: true; readonly value: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly issues: readonly Issue<'unknownKey' | 'badShape'>[] };

const alt = (list: readonly string[]): string => list.join('|');

/** The compact input shape: the single source for the prompt and for error hints. */
export const RECIPE_INPUT_SHAPE =
  `{name,servings,meals:[lunch|dinner],totalMinutes,activeMinutes,` +
  `effort:${alt(RECIPE_EFFORTS)},protein:${alt(RECIPE_PROTEINS)},` +
  `equipment?:[${alt(EQUIPMENT)}],tags?:[${alt(RECIPE_TAGS)}],` +
  `ingredients:[{name,qty:number|null(q.b.),unit:${alt(INGREDIENT_UNITS)},gramsEach?,contains?:[allergen]}],` +
  `steps:[text],bimby?:{steps,totalMinutes,activeMinutes},notes?,source?:{label,url?}}; ` +
  `allergen=${alt(SENSITIVITIES)}`;

type Obj = Readonly<Record<string, unknown>>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** Maps model input to a recipe document for `prepareRecipeInput` + `validateRecipe`. Total. */
export function fromRecipeInput(input: unknown): RecipeInputResult {
  if (!isObj(input)) return { ok: false, issues: [{ code: 'badShape', path: '' }] };
  const issues: Issue<'unknownKey'>[] = [];
  if (has(input, 'v')) issues.push({ code: 'unknownKey', path: 'v' });
  const raw = input.ingredients;
  if (Array.isArray(raw)) {
    raw.forEach((ing: unknown, k) => {
      if (!isObj(ing)) return;
      for (const f of ['key', 'foodId']) {
        if (has(ing, f))
          issues.push({ code: 'unknownKey', path: `ingredients[${String(k)}].${f}` });
      }
    });
  }
  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    value: {
      ...input,
      v: 1,
      equipment: input.equipment === undefined ? [] : input.equipment,
      tags: input.tags === undefined ? [] : input.tags,
      ingredients: Array.isArray(raw)
        ? raw.map((ing: unknown, k) => (isObj(ing) ? { key: `i${String(k + 1)}`, ...ing } : ing))
        : raw,
    },
  };
}

/**
 * The inverse of `fromRecipeInput` for a stored recipe: no `v`, ingredient `key` or `foodId`.
 * Dropping `foodId` must never drop that food's allergens (035a review note), so a linked
 * ingredient's `contains` becomes the `SENSITIVITIES`-ordered union of the food's and its own.
 * When the food is not in `foods`, `contains` becomes every allergen (`SENSITIVITIES`), the same
 * fail-closed rule as an unconfirmed recipe, so the ingredient's own declarations are kept even if
 * the name links again. Re-adding can only add allergens.
 */
export function toRecipeInput(content: RecipeContent, foods: RecipeFoods): RecipeInput {
  const out: Record<string, unknown> = { ...content };
  delete out.v;
  out.ingredients = content.ingredients.map((ing) => {
    const i: Record<string, unknown> = { ...ing };
    delete i.key;
    delete i.foodId;
    if (ing.foodId !== undefined) {
      const food = foods.get(ing.foodId);
      if (food === undefined) i.contains = [...SENSITIVITIES];
      else {
        const all = new Set<string>([...food.contains, ...(ing.contains ?? [])]);
        i.contains = SENSITIVITIES.filter((s) => all.has(s));
      }
    }
    return i;
  });
  return out as unknown as RecipeInput;
}
