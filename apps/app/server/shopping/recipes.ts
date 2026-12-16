/**
 * Stored recipe content for list ids (042c review): a household recipe id, or a bank ref
 * (`bank:<id>`, 027d/e) a proposed week may hold on a shared cell. Refs resolve as the weeks
 * service does: the household's unarchived copy with that `bank_id`, else the prepared bank entry.
 * Anything else is dropped before SQL, so a ref never reaches the uuid `recipe.id` column.
 */
import { bankIdOf } from '@prato/domain';
import type { ScopedDb } from '../db/scoped.ts';
import type { PreparedRecipe } from '../recipes/store.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Bank = () => ReadonlyMap<string, PreparedRecipe>;

/** id or ref -> stored content (unvalidated). Household ids include archived recipes. */
export async function recipeContents(
  sdb: Pick<ScopedDb, 'shared'>,
  ids: readonly string[],
  bank: Bank,
): Promise<Map<string, unknown>> {
  const out = new Map<string, unknown>();
  const plain = ids.filter((id) => bankIdOf(id) === null && UUID.test(id));
  const refs = ids.filter((id) => bankIdOf(id) !== null);
  if (plain.length > 0) {
    const rows = await sdb.shared.select('recipe', { where: (t, o) => o.inArray(t.id, plain) });
    for (const r of rows) out.set(r.id, r.content);
  }
  if (refs.length > 0) {
    const bankIds = [...new Set(refs.flatMap((r) => bankIdOf(r) ?? []))];
    const copies = await sdb.shared.select('recipe', {
      where: (t, o) => o.and(o.inArray(t.bankId, bankIds), o.isNull(t.archivedAt)),
    });
    const prepared = bank();
    for (const ref of refs) {
      const id = bankIdOf(ref) ?? '';
      const content = copies.find((r) => r.bankId === id)?.content ?? prepared.get(id)?.content;
      if (content !== undefined) out.set(ref, content);
    }
  }
  return out;
}
