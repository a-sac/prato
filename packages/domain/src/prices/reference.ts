import type { IsoDate } from '../dates';
import type { ItemKey } from '../grocery/types';
import type { IngredientUnit } from '../recipes/types';
import { effectivePrice, groupPointsByProduct, median } from './effective';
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
  const byProduct = groupPointsByProduct(input.points);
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
  return { cents: median(prices), per };
}
