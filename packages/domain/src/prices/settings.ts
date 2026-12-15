import { CONTEXT_BOUNDS as B } from '../context/bounds';
import type { ShoppingSettings } from '../context/types';

const ID_RE = new RegExp(`^[A-Za-z0-9_-]{1,${String(B.id.max)}}$`);

/**
 * The 064 shopping settings of a raw household context document. Reads only the `shopping` key and
 * never a member field; total, and any bad document or value reads as unset (fail closed).
 */
export function shoppingSettingsOf(raw: unknown): ShoppingSettings {
  const none: ShoppingSettings = { budgetCents: null, mainStoreId: null };
  if (typeof raw !== 'object' || raw === null) return none;
  const s = (raw as Record<string, unknown>).shopping;
  if (typeof s !== 'object' || s === null) return none;
  const { budgetCents, mainStoreId } = s as Record<string, unknown>;
  return {
    budgetCents:
      typeof budgetCents === 'number' &&
      Number.isInteger(budgetCents) &&
      budgetCents >= B.budgetCents.min &&
      budgetCents <= B.budgetCents.max
        ? budgetCents
        : null,
    mainStoreId: typeof mainStoreId === 'string' && ID_RE.test(mainStoreId) ? mainStoreId : null,
  };
}
