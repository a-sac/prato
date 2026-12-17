import type { IsoDate } from '../dates';
import type { ItemKey } from '../grocery/types';
import type { PackPick } from './cover';
import type { IngredientUnit } from '../recipes/types';

export const PRICE_SOURCES = ['manual', 'receipt', 'claude', 'web'] as const;
export type PriceSource = (typeof PRICE_SOURCES)[number];

export const CONFIDENCE_LEVELS = ['high', 'medium', 'low'] as const;
export type ConfidenceLevel = (typeof CONFIDENCE_LEVELS)[number];

export interface Store {
  readonly id: string;
  readonly name: string;
}

export interface StoreProduct {
  readonly id: string;
  readonly key: ItemKey;
  readonly unit: IngredientUnit;
  readonly packSize: number;
  readonly loose: boolean;
  /** Archived store products never count. */
  readonly archived: boolean;
}

export interface PricePoint {
  readonly id: string;
  readonly storeProductId: string;
  readonly priceCents: number;
  readonly observedOn: IsoDate;
  readonly source: PriceSource;
  readonly confidence: ConfidenceLevel;
  /** Set on promotion points only (with `promoMinPacks`). */
  readonly promoUntil: IsoDate | null;
  readonly promoMinPacks: number | null;
}

export type PricePer = 'kg' | 'l' | 'unit';

export interface UnitPrice {
  /** Unrounded cents per kg, l or unit. */
  readonly cents: number;
  readonly per: PricePer;
}

/** A 042 list item: `qty` is in the item's unit, `null` for a manual item without quantity. */
export interface EstimateLine {
  /** The 042 list item id. */
  readonly id: string;
  readonly key: ItemKey;
  readonly unit: IngredientUnit;
  readonly qty: number | null;
}

/** One priced line: what the store sells for it and the range it costs, in unrounded cents. */
export interface PricedLine {
  readonly id: string;
  readonly key: ItemKey;
  readonly unit: IngredientUnit;
  readonly qty: number | null;
  /** Amount bought, in the line's unit (>= the quantity). */
  readonly buy: number;
  readonly surplus: number;
  readonly picks: readonly PackPick[];
  readonly low: number;
  readonly mid: number;
  readonly high: number;
  readonly promo: boolean;
  /** No quantity: counted as one smallest pack. */
  readonly assumed: boolean;
  /** A price used is old or untrusted (worth a re-check). */
  readonly stale: boolean;
}

export interface StoreEstimate {
  /** Priced lines, sorted by id. */
  readonly lines: readonly PricedLine[];
  /** Cents, unrounded. */
  readonly low: number;
  readonly mid: number;
  readonly high: number;
  /** Lines with a price. */
  readonly priced: number;
  /** Lines with no price at this store; they add nothing. */
  readonly missing: readonly { readonly id: string; readonly key: ItemKey }[];
  /** Lines without a quantity, counted as one smallest pack. */
  readonly assumed: number;
  /** Lines priced with a promotion. */
  readonly promoLines: number;
  readonly confidence: ConfidenceLevel;
}
