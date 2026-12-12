/**
 * Recurring items on the client (spec 041e): pure quantity helpers on the kitchen grid and the
 * optimistic mutation over `ProductsApi.setRecurring` (rollback to the previous value on failure).
 */
import {
  addDays,
  daysBetween,
  kitchenStep,
  nextKitchenAmount,
  validRecurringQty,
  weekStart,
} from '@prato/domain';
import type { HouseholdProduct, IngredientUnit, IsoDate, Product, Recurring } from '@prato/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { meKey } from '@/auth/session';
import type { ProductsApi, ProductsError, RecurringInput } from './api.ts';
import { productListQuery, productsKey } from './query.ts';

const MASS_MIN = 1;
const MASS_MAX = 25_000;
const UNIT_MIN = 1;
const UNIT_MAX = 50;

/** One stepper press up or down; stays on the grid and inside the bounds (never leaves them). */
export function stepQty(qty: number, unit: IngredientUnit, dir: 1 | -1): number {
  if (unit === 'unit') return Math.min(UNIT_MAX, Math.max(UNIT_MIN, Math.round(qty) + dir));
  if (dir === 1) return Math.min(MASS_MAX, nextKitchenAmount(qty));
  return Math.max(MASS_MIN, qty - kitchenStep(qty - 1));
}

export const canStep = (qty: number, unit: IngredientUnit, dir: 1 | -1): boolean =>
  stepQty(qty, unit, dir) !== qty;

/** The smallest pack when it is an allowed amount, else 1 for units or 500 for g/ml. */
export function defaultQty(p: Pick<Product, 'unit' | 'packs'>): number {
  const pack = p.packs && p.packs.length > 0 ? Math.min(...p.packs) : undefined;
  if (pack !== undefined && validRecurringQty(pack, p.unit)) return pack;
  return p.unit === 'unit' ? 1 : 500;
}

/** The Monday of the next week (this one included) in which the item is due. */
export function nextDueWeek(r: Recurring, today: IsoDate): IsoDate {
  const week = weekStart(today);
  const weeks = daysBetween(weekStart(r.from), week) / 7;
  if (weeks <= 0) return weekStart(r.from);
  return addDays(week, (Math.ceil(weeks / r.everyWeeks) * r.everyWeeks - weeks) * 7);
}

interface Change {
  key: string;
  /** The new schedule, or `null` to stop repeating. */
  next: RecurringInput | null;
  /** What the row looked like before (rolled back to on failure). */
  prev: HouseholdProduct | undefined;
  /** A product that is not in the list cache yet (a fresh add). */
  product?: Product;
}

export type RecurringResult = { ok: true } | { ok: false; error: ProductsError };

/** Saves one recurring change with an optimistic cache update and a per-row rollback. */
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
  return useMutation<RecurringResult, never, Change, { prevRecurring: Recurring | null }>({
    networkMode: 'always',
    // Same-row changes run one after another, so rollbacks never cross.
    scope: { id: 'products-recurring' },
    mutationFn: async ({ key, next }) => {
      const res = await api.setRecurring(key, next);
      return res.ok ? { ok: true } : { ok: false, error: res.error };
    },
    onMutate: async ({ key, next, prev, product }) => {
      await client.cancelQueries({ queryKey: listKey });
      const before = client.getQueryData<HouseholdProduct[]>(listKey)?.find((r) => r.key === key);
      const prevRecurring = before?.recurring ?? prev?.recurring ?? null;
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
      return { prevRecurring };
    },
    onSuccess: (res, { key }, ctx) => {
      if (res.ok) return;
      apply(key, (row) => (row ? { ...row, recurring: ctx.prevRecurring } : null));
      if (res.error !== 'network' && res.error.status === 401) {
        void client.invalidateQueries({ queryKey: meKey });
      }
    },
    onSettled: () => {
      if (client.isMutating() <= 1) {
        void client.invalidateQueries({ queryKey: productsKey });
      }
    },
  });
}
