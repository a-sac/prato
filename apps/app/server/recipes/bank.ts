/**
 * The committed recipe bank (spec 027, ADR-101), loaded once per server instance. The JSON files
 * are bundled by esbuild (no filesystem read at runtime, never in a client chunk) and validated at
 * first use with `validateBank`; a bad bank fails loudly, never silently (ADR-059 pattern).
 */
import { type BankEntry, validateBank } from '@prato/domain';
import bankA from '../../../../content/recipes/bank-a.json' with { type: 'json' };
import bankB from '../../../../content/recipes/bank-b.json' with { type: 'json' };
import { foodReference, type FoodReference } from '../foods/catalog.ts';

let cached: ReadonlyMap<string, BankEntry> | undefined;

/** Bank entries by id, in id order within each file. */
export function recipeBank(ref: FoodReference = foodReference()): ReadonlyMap<string, BankEntry> {
  if (cached) return cached;
  const entries = [...bankA, ...bankB] as unknown as BankEntry[];
  if (!validateBank(entries, ref.foods).ok) throw new Error('recipe_bank_invalid');
  cached = new Map(entries.map((e) => [e.id, e]));
  return cached;
}
