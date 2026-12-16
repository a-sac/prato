import type { IngredientUnit } from '../recipes/types';
import { PRICE_BOUNDS } from './bounds';
import type { PricePer, UnitPrice } from './types';

export interface UnitPriceInput {
  readonly priceCents: number;
  readonly packSize: number;
  readonly unit: IngredientUnit;
  readonly loose: boolean;
}

/** Pack size a loose item is priced by: 1000 g/ml or 1 unit. */
export function loosePackSize(unit: IngredientUnit): number {
  return PRICE_BOUNDS.loosePack[unit];
}

export function perOf(unit: IngredientUnit): PricePer {
  return unit === 'g' ? 'kg' : unit === 'ml' ? 'l' : 'unit';
}

/** Cents per kg, l or unit. No density or weight-per-unit conversion is ever guessed (ADR-086). */
export function unitPrice(input: UnitPriceInput): UnitPrice {
  const pack = input.loose ? loosePackSize(input.unit) : input.packSize;
  const factor = input.unit === 'unit' ? 1 : 1000;
  return { cents: (input.priceCents * factor) / pack, per: perOf(input.unit) };
}

/** −1/0/1 within one dimension, `null` across dimensions. */
export function compareUnitPrice(a: UnitPrice, b: UnitPrice): -1 | 0 | 1 | null {
  if (a.per !== b.per) return null;
  return a.cents < b.cents ? -1 : a.cents > b.cents ? 1 : 0;
}
