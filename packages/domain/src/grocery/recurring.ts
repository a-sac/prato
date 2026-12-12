import { addDays, daysBetween, weekStart, type IsoDate } from '../dates';
import type { IngredientUnit } from '../recipes/types';
import { kitchenRound, kitchenStep, nextKitchenAmount } from '../servings/round';
import { PRODUCT_BOUNDS } from './bounds';
import type { Product, ProductIndex } from './products';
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

/** The Monday of the first week, this one included, on or after `today`'s week in which `r` is due. */
export function nextRecurringWeek(r: Recurring, today: IsoDate): IsoDate {
  const week = weekStart(today);
  const weeks = daysBetween(weekStart(r.from), week) / 7;
  if (weeks <= 0) return weekStart(r.from);
  return addDays(week, (Math.ceil(weeks / r.everyWeeks) * r.everyWeeks - weeks) * 7);
}

/** One stepper press up or down; stays on the grid and inside `PRODUCT_BOUNDS.recurringQty`. */
export function stepRecurringQty(qty: number, unit: IngredientUnit, dir: 1 | -1): number {
  const b = PRODUCT_BOUNDS.recurringQty;
  if (unit === 'unit') return Math.min(b.unit.max, Math.max(b.unit.min, Math.round(qty) + dir));
  if (dir === 1) return Math.min(b.mass.max, nextKitchenAmount(qty));
  return Math.max(b.mass.min, qty - kitchenStep(qty - 1));
}

/** The smallest pack when it is an allowed amount, else 1 for units or 500 for g/ml. */
export function defaultRecurringQty(p: Pick<Product, 'unit' | 'packs'>): number {
  const pack = p.packs && p.packs.length > 0 ? Math.min(...p.packs) : undefined;
  if (pack !== undefined && validRecurringQty(pack, p.unit)) return pack;
  return p.unit === 'unit' ? 1 : 500;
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
