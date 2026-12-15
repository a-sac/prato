import type { ShoppingSettings } from '../context/types';
import { checkBudget, checkId, isRec, type Issues } from '../context/validate';

/**
 * The 064 shopping settings of a raw household context document. Reads only the `shopping` key and
 * never a member field; total, and any bad document or value reads as unset (fail closed). Value
 * rules are the context validator's, so the reader and the writer cannot disagree.
 */
export function shoppingSettingsOf(raw: unknown): ShoppingSettings {
  const none: ShoppingSettings = { budgetCents: null, mainStoreId: null };
  if (!isRec(raw) || !isRec(raw.shopping)) return none;
  const { budgetCents, mainStoreId } = raw.shopping;
  const sink: Issues = [];
  return {
    budgetCents: checkBudget(budgetCents, 'budgetCents', sink) ?? null,
    mainStoreId: checkId(mainStoreId, 'mainStoreId', sink) ?? null,
  };
}
