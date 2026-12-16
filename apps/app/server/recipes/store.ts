/**
 * Recipe store (spec 035a1 AC3): the create path `POST /api/recipes` (026a) had inline, shared with
 * the `recipes` MCP tool (035a2). Uses only `shared` and `transaction`, typed as `RecipeStoreDb` so
 * both `ScopedDb` and the narrowed `McpScopedDb` satisfy it: every row is the caller's household's.
 * Issues carry codes, paths and numbers only; nothing here logs recipe text.
 */
import {
  type Issue,
  normaliseName,
  prepareRecipeInput,
  type RecipeContent,
  type RecipeErrorCode,
  validateRecipe,
} from '@prato/domain';
import { isUniqueViolation } from '../db/errors.ts';
import type { ScopedDb } from '../db/scoped.ts';
import type { FoodReference } from '../foods/catalog.ts';

/** Unarchived recipes per household; keeps pool + bank within the planner's 1,000 (030). */
export const RECIPE_LIMIT = 800;

export type RecipeTxDb = Pick<ScopedDb, 'shared'>;
export type RecipeStoreDb = RecipeTxDb & {
  transaction<T>(fn: (tx: RecipeTxDb) => Promise<T>): Promise<T>;
};

/** Who wrote the recipe: the app editor or the user's Claude. */
export type RecipeOrigin = 'own' | 'claude' | 'bank';

export interface PreparedRecipe {
  readonly ok: true;
  readonly content: RecipeContent;
  readonly nameKey: string;
}
export type PrepareResult =
  PreparedRecipe | { readonly ok: false; readonly issues: readonly Issue<RecipeErrorCode>[] };

export type InsertResult =
  | { readonly ok: true; readonly value: { readonly id: string; readonly rev: number } }
  | { readonly ok: false; readonly error: 'nameTaken' | 'limit' }
  | { readonly ok: false; readonly error: 'alreadyAdded'; readonly id: string };

/** Normalises text, links ingredients to foods and validates (`validateRecipe`). Pure. */
export function prepareRecipe(input: unknown, ref: FoodReference): PrepareResult {
  const linked = prepareRecipeInput(input, ref.catalog, ref.foods);
  const v = validateRecipe(linked, ref.foods);
  if (!v.ok) return { ok: false, issues: v.errors };
  const content = linked as RecipeContent;
  return { ok: true, content, nameKey: normaliseName(content.name) };
}

/**
 * Inserts one prepared recipe on the caller's transaction `tx` (027e: adoption runs inside the
 * week's approval transaction). `limit` at `RECIPE_LIMIT` unarchived rows; with a `bankId` an
 * unarchived copy of that bank entry answers `alreadyAdded`. A unique violation (name key, or a
 * parallel copy of the same bank entry) throws and aborts `tx`: the caller decides how to retry.
 */
export async function insertRecipeTx(
  tx: RecipeTxDb,
  prepared: PreparedRecipe,
  origin: RecipeOrigin,
  bankId?: string,
): Promise<InsertResult> {
  const dup = await bankCopyOf(tx, bankId);
  if (dup !== undefined) return { ok: false, error: 'alreadyAdded', id: dup };
  const live = await tx.shared.count('recipe', (t, o) => o.isNull(t.archivedAt));
  if (live >= RECIPE_LIMIT) return { ok: false, error: 'limit' };
  const [row] = await tx.shared.insert('recipe', {
    content: prepared.content,
    nameKey: prepared.nameKey,
    origin,
    ...(bankId === undefined ? {} : { bankId }),
  });
  if (!row) throw new Error('insert_failed');
  return { ok: true, value: { id: row.id, rev: row.rev } };
}

/** The id of the household's unarchived copy of bank entry `bankId`, if any. */
async function bankCopyOf(tx: RecipeTxDb, bankId: string | undefined): Promise<string | undefined> {
  if (bankId === undefined) return undefined;
  const [row] = await tx.shared.select('recipe', {
    where: (t, o) => o.and(o.eq(t.bankId, bankId), o.isNull(t.archivedAt)),
    limit: 1,
  });
  return row?.id;
}

/**
 * Inserts one prepared recipe in one transaction: `limit` at `RECIPE_LIMIT` unarchived rows,
 * `nameTaken` on the household's unique name key (also when a parallel insert wins). With a
 * `bankId` (origin `bank`, spec 027) an unarchived copy of that bank entry answers `alreadyAdded`
 * with its id, also when a parallel add wins the `recipe_household_bank_key` index.
 */
export async function insertRecipe(
  db: RecipeStoreDb,
  prepared: PreparedRecipe,
  origin: RecipeOrigin,
  bankId?: string,
): Promise<InsertResult> {
  try {
    return await db.transaction((tx) => insertRecipeTx(tx, prepared, origin, bankId));
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    // The failed transaction is gone: tell the bank index from the name index by reading again.
    const dup = await db.transaction((tx) => bankCopyOf(tx, bankId));
    if (dup !== undefined) return { ok: false, error: 'alreadyAdded', id: dup };
    return { ok: false, error: 'nameTaken' };
  }
}
