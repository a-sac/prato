import type { IsoDate } from '../dates';
import type { ItemKey } from '../grocery/types';
import type { IngredientUnit } from '../recipes/types';
import { effectivePrice } from './effective';
import type { PricePer, PricePoint, StoreProduct, UnitPrice } from './types';
import { perOf, unitPrice } from './unit-price';

export interface ReferenceInput {
  readonly key: ItemKey;
  readonly unit: IngredientUnit;
  /** Live store products of the household, at any store. */
  readonly storeProducts: readonly StoreProduct[];
  readonly points: readonly PricePoint[];
  readonly today: IsoDate;
}

/**
 * The median effective unit price of one product key and dimension over the household's live
 * store products (any store), or `null` when none is priced. Order-invariant; within min..max.
 */
export function referenceUnitPrice(input: ReferenceInput): UnitPrice | null {
  const per: PricePer = perOf(input.unit);
  const byProduct = new Map<string, PricePoint[]>();
  for (const p of input.points) {
    const l = byProduct.get(p.storeProductId);
    if (l) l.push(p);
    else byProduct.set(p.storeProductId, [p]);
  }
  const prices: number[] = [];
  for (const sp of input.storeProducts) {
    if (sp.archived || sp.key !== input.key || perOf(sp.unit) !== per) continue;
    const e = effectivePrice(byProduct.get(sp.id) ?? [], input.today);
    if (!e) continue;
    prices.push(
      unitPrice({
        priceCents: e.point.priceCents,
        packSize: sp.packSize,
        unit: sp.unit,
        loose: sp.loose,
      }).cents,
    );
  }
  if (prices.length === 0) return null;
  prices.sort((a, b) => a - b);
  const m = prices.length >> 1;
  const lo = prices[m - 1];
  const hi = prices[m] ?? 0;
  const cents = prices.length % 2 === 1 ? hi : ((lo ?? hi) + hi) / 2;
  return {
    cents: Math.min(Math.max(cents, prices[0] ?? cents), prices[prices.length - 1] ?? cents),
    per,
  };
}
