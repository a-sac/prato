/**
 * The committed recipe bank (spec 027, ADR-101), loaded once per server instance. The JSON files
 * are bundled by esbuild (no filesystem read at runtime, never in a client chunk) and validated at
 * first use with `validateBank`; a bad bank fails loudly, never silently (ADR-059 pattern).
 */
import { type BankEntry, type RecipeFoods, validateBank } from '@prato/domain';
import bankA from '../../../../content/recipes/bank-a.json' with { type: 'json' };
import bankB from '../../../../content/recipes/bank-b.json' with { type: 'json' };
import bankC from '../../../../content/recipes/bank-c.json' with { type: 'json' };
import { foodReference, type FoodReference } from '../foods/catalog.ts';
import { prepareRecipe, type PreparedRecipe } from './store.ts';

/** Validates the whole bank and indexes it by id; throws on any issue (never serves partial data). */
export function loadBank(entries: unknown, foods: RecipeFoods): ReadonlyMap<string, BankEntry> {
  if (!validateBank(entries, foods).ok) throw new Error('recipe_bank_invalid');
  return new Map((entries as BankEntry[]).map((e) => [e.id, e]));
}

let cached: ReadonlyMap<string, BankEntry> | undefined;

/** Bank entries by id, in id order within each file. */
export function recipeBank(ref: FoodReference = foodReference()): ReadonlyMap<string, BankEntry> {
  if (cached) return cached;
  cached = loadBank([...bankA, ...bankB, ...bankC], ref.foods);
  return cached;
}

/**
 * Bank entries prepared exactly as a household copy would store them (027e): the planner judges a
 * ref on this content, and adoption inserts it. Throws if any entry does not prepare.
 */
export function prepareBank(
  bank: ReadonlyMap<string, BankEntry>,
  ref: FoodReference,
): ReadonlyMap<string, PreparedRecipe> {
  const out = new Map<string, PreparedRecipe>();
  for (const [id, entry] of bank) {
    const p = prepareRecipe(entry.content, ref);
    if (!p.ok) throw new Error('recipe_bank_unprepared');
    out.set(id, p);
  }
  return out;
}

let prepared: ReadonlyMap<string, PreparedRecipe> | undefined;

/** The committed bank, prepared once per server instance (bank id -> `PreparedRecipe`). */
export function preparedBank(
  ref: FoodReference = foodReference(),
): ReadonlyMap<string, PreparedRecipe> {
  prepared ??= prepareBank(recipeBank(ref), ref);
  return prepared;
}
