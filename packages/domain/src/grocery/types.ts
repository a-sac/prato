import type { IngredientUnit } from '../recipes/types';
import type { Aisle } from './aisles';

/** `food:<id>` or `name:<normalised name>`. */
export type ItemKey = string;

/** One anonymous amount to buy: no member, meal, date or plan data. */
export interface Demand {
  readonly foodId?: string;
  readonly name?: string;
  readonly unit: IngredientUnit;
  /** `null` is q.b. (to taste). */
  readonly qty: number | null;
  readonly gramsEach?: number;
  /** Recipe id, only for shared meals. */
  readonly use?: string;
}

export interface GroceryFood {
  readonly name: string;
  readonly basis: 'g' | 'ml';
  readonly densityGPerMl?: number;
  readonly aisle: Aisle;
  readonly buyUnit?: IngredientUnit;
  readonly gramsEach?: number;
  readonly packs?: readonly number[];
  readonly buyAs?: { readonly foodId: string; readonly factor: number };
  readonly cookedWeight?: boolean;
}

export type GroceryFoods = ReadonlyMap<string, GroceryFood>;

export type OnHand = ReadonlyMap<
  ItemKey,
  'enough' | { readonly qty: number; readonly unit: IngredientUnit }
>;

export interface PackCount {
  readonly size: number;
  readonly count: number;
}

export interface ShoppingLine {
  readonly item: ItemKey;
  readonly foodId?: string;
  readonly name: string;
  readonly aisle: Aisle;
  readonly unit: IngredientUnit;
  readonly need: number;
  readonly covered: number;
  readonly packs: readonly PackCount[];
  readonly buy: number;
  readonly surplus: number;
  readonly cookedWeight: boolean;
  readonly uses: readonly string[];
  /** Present (true) when another demand for this item failed conversion and is not in `need`. */
  readonly unconverted?: true;
}

/** An item with no line: to check at home, or already at home. */
export interface CheckLine {
  readonly item: ItemKey;
  readonly foodId?: string;
  readonly name: string;
  readonly aisle: Aisle;
  readonly uses: readonly string[];
}

export interface ShoppingList {
  readonly lines: readonly ShoppingLine[];
  readonly toCheck: readonly CheckLine[];
  readonly atHome: readonly CheckLine[];
}
