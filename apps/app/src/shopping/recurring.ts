/**
 * Recurring items on the client (spec 041e): pure quantity helpers on the kitchen grid and the
 * optimistic mutation over `ProductsApi.setRecurring` (the server list is refetched after a failure).
 */
import { stepRecurringQty, weekStart } from '@prato/domain';
import type { HouseholdProduct, IngredientUnit, IsoDate, Product } from '@prato/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { meKey } from '@/auth/session';
import type { ProductsApi, ProductsError, RecurringInput } from './api.ts';
import { productListQuery, productsKey } from './query.ts';

export const canStep = (qty: number, unit: IngredientUnit, dir: 1 | -1): boolean =>
  stepRecurringQty(qty, unit, dir) !== qty;

interface Change {
  key: string;
  /** The new schedule, or `null` to stop repeating. */
  next: RecurringInput | null;
  /** What the row looked like before (the base for a row that left the cache). */
  prev: HouseholdProduct | undefined;
  /** A product that is not in the list cache yet (a fresh add). */
  product?: Product;
}

const MUTATION_KEY = ['products-recurring'] as const;

export type RecurringResult = { ok: true } | { ok: false; error: ProductsError };

/** Saves one recurring change with an optimistic cache update and a refetch of the server rows on failure. */
export function useSetRecurring(api: ProductsApi, today: IsoDate) {
  const client = useQueryClient();
  const listKey = productListQuery(api).queryKey;
  const apply = (
    key: string,
    make: (row: HouseholdProduct | undefined) => HouseholdProduct | null,
  ) => {
    client.setQueryData<HouseholdProduct[]>(listKey, (rows) => {
      const list = rows ?? [];
      const row = list.find((r) => r.key === key);
      const next = make(row);
      if (!row) return next ? [...list, next] : list;
      return next ? list.map((r) => (r.key === key ? next : r)) : list.filter((r) => r.key !== key);
    });
  };
  return useMutation<RecurringResult, never, Change>({
    mutationKey: MUTATION_KEY,
    networkMode: 'always',
    // Saves run one after another so the server applies them in tap order. A failure is not
    // rolled back by hand (an optimistic cache value may never have been saved): the last
    // settled save refetches the server rows, which are the only confirmed state.
    scope: { id: MUTATION_KEY[0] },
    mutationFn: async ({ key, next }) => {
      const res = await api.setRecurring(key, next);
      return res.ok ? { ok: true } : { ok: false, error: res.error };
    },
    onMutate: async ({ key, next, prev, product }) => {
      await client.cancelQueries({ queryKey: listKey });
      apply(key, (row) => {
        const base: HouseholdProduct = row ??
          prev ?? {
            key,
            custom:
              product?.source === 'custom' ? { name: product.name, aisle: product.aisle } : null,
            usage: { freq: 0, lastWeek: null },
            recurring: null,
          };
        if (!next) return { ...base, recurring: null };
        const old = base.recurring;
        const from = old?.everyWeeks === next.everyWeeks ? old.from : weekStart(today);
        return { ...base, recurring: { ...next, from } };
      });
    },
    onSuccess: (res) => {
      if (res.ok) return;
      if (res.error !== 'network' && res.error.status === 401) {
        void client.invalidateQueries({ queryKey: meKey });
      }
    },
    onSettled: () => {
      // Only this feature's own saves count: an unrelated pending mutation must not skip the refetch.
      if (client.isMutating({ mutationKey: MUTATION_KEY }) <= 1) {
        void client.invalidateQueries({ queryKey: productsKey });
      }
    },
  });
}
