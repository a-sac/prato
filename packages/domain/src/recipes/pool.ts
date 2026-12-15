import { normaliseName } from '../foods/normalise';
import { recipeContains } from './allergens';
import { BANK_RULES } from './bank';
import { SENSITIVITIES } from '../sensitivities';
import { ingredientGrams } from './grams';
import type { PlannerRecipe, RecipeContent, RecipeFoods, RecipeProtein } from './types';
import { validateRecipe } from './validate';

export const PROTEIN_TAG: Readonly<Record<RecipeProtein, string | undefined>> = {
  fish: 'fish',
  seafood: 'seafood',
  poultry: 'poultry',
  redMeat: 'red-meat',
  pork: 'pork',
  eggs: 'eggs',
  legumes: 'legumes',
  dairy: 'dairy',
  none: undefined,
};

/** The planner's view of a valid recipe: main version only (not `bimby`). */
export function toPlannerRecipe(
  r: { readonly id: string; readonly content: RecipeContent; readonly known: boolean },
  foods: RecipeFoods,
): PlannerRecipe {
  const c = r.content;
  const derived = PROTEIN_TAG[c.protein];
  return {
    id: r.id,
    known: r.known,
    meals: c.meals,
    totalMinutes: c.totalMinutes,
    activeMinutes: c.activeMinutes,
    equipment: c.equipment,
    // Unconfirmed allergens (unknown food) are treated as containing everything.
    contains: recipeContains(c, foods) ?? [...SENSITIVITIES],
    tags: derived === undefined ? c.tags : [...c.tags, derived],
    protein: c.protein,
    servings: c.servings,
    ingredients: c.ingredients.map((ing) => {
      const food = ing.foodId === undefined ? undefined : foods.get(ing.foodId);
      const grams = ingredientGrams(ing, food);
      return {
        key: ing.key,
        ...(ing.foodId === undefined ? {} : { foodId: ing.foodId }),
        ...(grams === undefined ? {} : { grams }),
      };
    }),
  };
}

/** Prefix of a bank recipe's id in the planner and in stored weeks (027d, ADR-109). */
export const BANK_REF_PREFIX = 'bank:';

/** The planner id of bank entry `id`. */
export const bankRef = (id: string): string => BANK_REF_PREFIX + id;

/**
 * The bank id of a ref, or `null` for anything else. A household uuid never matches (no `:`); the
 * rest must be a valid bank id (`BANK_RULES`).
 */
export function bankIdOf(recipeId: string): string | null {
  if (!recipeId.startsWith(BANK_REF_PREFIX)) return null;
  const id = recipeId.slice(BANK_REF_PREFIX.length);
  return id.length <= BANK_RULES.idMax && BANK_RULES.idPattern.test(id) ? id : null;
}

/**
 * Bank entries the planner may propose (027d AC2): an entry is dropped when any household row
 * (archived or not) copied it, so a removed copy is never re-proposed, or when an unarchived row has
 * the same name key (the house already has that dish). A subset of `bank`, in its order.
 */
export function bankCandidates<
  T extends { readonly id: string; readonly content: { readonly name: string } },
>(
  bank: readonly T[],
  household: readonly {
    readonly bankId: string | null;
    readonly nameKey: string;
    readonly archived: boolean;
  }[],
): T[] {
  const copied = new Set(household.flatMap((h) => (h.bankId === null ? [] : [h.bankId])));
  const names = new Set(household.filter((h) => !h.archived).map((h) => h.nameKey));
  return bank.filter((b) => !copied.has(b.id) && !names.has(normaliseName(b.content.name)));
}

/**
 * Planner recipes for the refs of a stored week (027d): id = the ref, `known: false`, content from
 * the household's copy (keyed by bank id) when present and valid, else from the bank. Refs that are
 * malformed or resolve to nothing valid are skipped. Distinct, sorted by id.
 */
export function bankRefRecipes(
  refs: readonly string[],
  bank: ReadonlyMap<string, RecipeContent>,
  copies: ReadonlyMap<string, unknown>,
  foods: RecipeFoods,
): PlannerRecipe[] {
  const out: PlannerRecipe[] = [];
  for (const ref of [...new Set(refs)].sort()) {
    const id = bankIdOf(ref);
    if (id === null) continue;
    const content = [copies.get(id), bank.get(id)].find(
      (c) => c !== undefined && validateRecipe(c, foods).ok,
    );
    if (content !== undefined)
      out.push(
        toPlannerRecipe({ id: ref, content: content as RecipeContent, known: false }, foods),
      );
  }
  return out;
}

const byId = (a: { id: string }, b: { id: string }): number =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/**
 * Planner input: household rows are `known`; bank recipes are not, carry the id `bankRef(id)`, and
 * are dropped when a household row copied them (`bankId`). Invalid content is skipped and counted, never thrown.
 */
export function recipePool(
  input: {
    readonly household: readonly {
      readonly id: string;
      readonly content: unknown;
      readonly bankId?: string | null;
    }[];
    readonly bank: readonly { readonly id: string; readonly content: unknown }[];
  },
  foods: RecipeFoods,
): { readonly recipes: readonly PlannerRecipe[]; readonly skipped: number } {
  const valid = (content: unknown): boolean => validateRecipe(content, foods).ok;
  // AC11: any household copy hides its bank original, even an invalid one (that copy is skipped
  // and counted, never silently replaced by the bank version).
  const copied = new Set(input.household.filter((h) => h.bankId != null).map((h) => h.bankId));
  const rows = [
    ...input.household.map((h) => ({ id: h.id, content: h.content, known: true })),
    ...input.bank
      .filter((b) => !copied.has(b.id))
      .map((b) => ({ id: bankRef(b.id), content: b.content, known: false })),
  ];
  const recipes: PlannerRecipe[] = [];
  let skipped = 0;
  for (const row of rows) {
    if (valid(row.content))
      recipes.push(toPlannerRecipe({ ...row, content: row.content as RecipeContent }, foods));
    else skipped += 1;
  }
  return { recipes: recipes.sort(byId), skipped };
}
