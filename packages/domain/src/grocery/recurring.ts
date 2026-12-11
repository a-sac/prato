import { daysBetween, weekStart, type IsoDate } from '../dates';
import type { IngredientUnit } from '../recipes/types';
import { kitchenRound } from '../servings/round';
import { PRODUCT_BOUNDS } from './bounds';
import type { ProductIndex } from './products';
import type { Demand } from './types';

export const RECURRING_EVERY = [1, 2, 4] as const;

/** A product the household buys on a schedule. `from` is the Monday it started. */
export interface Recurring {
  readonly everyWeeks: 1 | 2 | 4;
  readonly qty: number;
  readonly from: IsoDate;
}

/** Whether `qty` is an allowed recurring amount in `unit` (integer 1-50, or the kitchen grid up to 25 000). */
export function validRecurringQty(qty: number, unit: IngredientUnit): boolean {
  if (typeof qty !== 'number' || !Number.isFinite(qty)) return false;
  const b = unit === 'unit' ? PRODUCT_BOUNDS.recurringQty.unit : PRODUCT_BOUNDS.recurringQty.mass;
  if (qty < b.min || qty > b.max) return false;
  return unit === 'unit' ? Number.isInteger(qty) : kitchenRound(qty, unit) === qty;
}

/** True iff the week is on or after `from` and a whole number of periods away from it. */
export function recurringDue(r: Recurring, week: IsoDate): boolean {
  const days = daysBetween(weekStart(r.from), weekStart(week));
  if (days < 0) return false;
  return (days / 7) % r.everyWeeks === 0;
}

/** The demand the recurring products add to one week, sorted by key. */
export function recurringDemand(index: ProductIndex, week: IsoDate): Demand[] {
  const out: { key: string; d: Demand }[] = [];
  for (const [key, r] of index.recurring) {
    const p = index.products.get(key);
    if (!p || !recurringDue(r, week)) continue;
    out.push({
      key,
      d: key.startsWith('food:')
        ? { foodId: key.slice(5), unit: p.unit, qty: r.qty }
        : { name: p.name, unit: 'unit', qty: r.qty },
    });
  }
  out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return out.map((x) => x.d);
}
