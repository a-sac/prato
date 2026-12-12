import { normaliseName } from '../foods/normalise';
import type { IngredientUnit } from '../recipes/types';
import type { Demand, GroceryFood, GroceryFoods, ItemKey } from './types';

const ok = (n: number | undefined): n is number => n !== undefined && Number.isFinite(n) && n > 0;

/** The key of a name-only item: `name:<normalised name>`. */
export const nameItemKey = (name: string): ItemKey => `name:${normaliseName(name)}`;

/** The item a demand belongs to (AC2): `food:<id>` (via `buyAs`) or `name:<normalised>`. */
export function itemKeyOf(d: Pick<Demand, 'foodId' | 'name'>, foods: GroceryFoods): ItemKey {
  if (d.foodId !== undefined) {
    const buyAs = foods.get(d.foodId)?.buyAs;
    return `food:${buyAs ? buyAs.foodId : d.foodId}`;
  }
  return nameItemKey(d.name ?? '');
}

/**
 * Converts between g, ml and unit with a density and a weight per unit. Never guesses:
 * `null` when the conversion needs data that is missing.
 */
export function convertAmount(
  qty: number,
  from: IngredientUnit,
  to: IngredientUnit,
  density?: number,
  gramsEach?: number,
): number | null {
  if (from === to) return qty;
  let grams: number;
  if (from === 'g') grams = qty;
  else if (from === 'ml') {
    if (!ok(density)) return null;
    grams = qty * density;
  } else {
    if (!ok(gramsEach)) return null;
    grams = qty * gramsEach;
  }
  if (to === 'g') return grams;
  if (to === 'ml') return ok(density) ? grams / density : null;
  return ok(gramsEach) ? grams / gramsEach : null;
}

/** The unit an item is bought in. */
export function buyUnitOf(food: GroceryFood): IngredientUnit {
  return food.buyUnit ?? food.basis;
}

/** The food that defines the item: the `buyAs` target when there is one. */
export function targetFood(foodId: string, foods: GroceryFoods): GroceryFood | undefined {
  const f = foods.get(foodId);
  if (f?.buyAs) return foods.get(f.buyAs.foodId);
  return f;
}

export interface Converted {
  readonly item: ItemKey;
  /** The item's buy unit when the conversion was possible, else the demand's own unit. */
  readonly unit: IngredientUnit;
  readonly qty: number;
  readonly converted: boolean;
  /** A `buyAs` conversion that could not be done: the item needs a manual check. */
  readonly failed?: boolean;
}

/** AC3: an amount in the item's buy unit. `qty` must be finite and > 0. */
export function toBuyUnit(
  d: Pick<Demand, 'foodId' | 'name' | 'unit' | 'gramsEach'> & { readonly qty: number },
  foods: GroceryFoods,
): Converted {
  const item = itemKeyOf(d, foods);
  const own: Converted = { item, unit: d.unit, qty: d.qty, converted: false };
  if (d.foodId === undefined) return own;
  const food = foods.get(d.foodId);
  if (!food) return own;
  const demandEach = ok(d.gramsEach) ? d.gramsEach : food.gramsEach;
  if (food.buyAs) {
    // Failed buyAs conversion: same item key as the success path, but the cooked amount is
    // never counted as raw; the aggregate sends the item to the check list.
    const own: Converted = { item, unit: d.unit, qty: d.qty, converted: false, failed: true };
    const target = foods.get(food.buyAs.foodId);
    if (!target) return own;
    const cooked = convertAmount(d.qty, d.unit, 'g', food.densityGPerMl, demandEach);
    if (cooked === null) return own;
    const unit = buyUnitOf(target);
    const q = convertAmount(
      cooked * food.buyAs.factor,
      'g',
      unit,
      target.densityGPerMl,
      target.gramsEach,
    );
    return q === null || !Number.isFinite(q) || q <= 0
      ? own
      : { item, unit, qty: q, converted: true };
  }
  const unit = buyUnitOf(food);
  // Only the unit -> g leg may use the demand's own weight; g -> unit uses the food's.
  let q: number | null;
  if (d.unit === 'unit' && unit !== 'unit') {
    const grams = convertAmount(d.qty, 'unit', 'g', food.densityGPerMl, demandEach);
    q = grams === null ? null : convertAmount(grams, 'g', unit, food.densityGPerMl, food.gramsEach);
  } else {
    q = convertAmount(d.qty, d.unit, unit, food.densityGPerMl, food.gramsEach);
  }
  return q === null || !Number.isFinite(q) || q <= 0
    ? own
    : { item, unit, qty: q, converted: true };
}
