export const NUTRIENT_KEYS = [
  'energyKcal',
  'proteinG',
  'carbsG',
  'fatG',
  'fibreG',
  'sugarsG',
  'saturatedFatG',
  'saltG',
  'sodiumMg',
  'waterG',
  'alcoholG',
] as const;
/** Per 100 g of edible part. `carbsG` is available carbohydrate, excluding fibre. */
export type NutrientKey = (typeof NUTRIENT_KEYS)[number];
/** `null` means unknown and is never treated as 0. */
export type Nutrients = Readonly<Record<NutrientKey, number | null>>;

export const REQUIRED_NUTRIENTS = [
  'energyKcal',
  'proteinG',
  'carbsG',
  'fatG',
  'fibreG',
] as const satisfies readonly NutrientKey[];

/** Roda dos Alimentos groups (DGS) plus `other`. */
export const EXCHANGE_CATEGORIES = [
  'cereals-tubers',
  'vegetables',
  'fruit',
  'dairy',
  'meat-fish-eggs',
  'legumes',
  'fats-oils',
  'other',
] as const;
export type ExchangeCategory = (typeof EXCHANGE_CATEGORIES)[number];

/** In order of preference (ADR-015). */
export const FOOD_SOURCE_IDS = ['insa-tca', 'ciqual', 'usda-fdc'] as const;
export type FoodSourceId = (typeof FOOD_SOURCE_IDS)[number];

export interface CatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly category: ExchangeCategory;
  readonly basis: 'g' | 'ml';
  readonly densityGPerMl?: number;
  readonly refs: Readonly<Partial<Record<FoodSourceId, string>>>;
}

export interface SourceTable {
  readonly source: FoodSourceId;
  readonly version: string;
  readonly licence: string;
  readonly attribution: string;
  readonly rows: readonly { readonly code: string; readonly nutrients: Nutrients }[];
}

export interface FoodSource {
  readonly source: FoodSourceId;
  readonly version: string;
  readonly code: string;
}

export type Food = CatalogEntry & { readonly nutrients: Nutrients; readonly source: FoodSource };

/** Same shape as the plan-rules `Issue`, declared locally. Never carries user text. */
export interface FoodIssue<C extends string = string> {
  readonly code: C;
  readonly path: string;
  readonly params?: Readonly<Record<string, number>>;
}

export interface FoodValidationResult<C extends string = string, W extends string = string> {
  readonly ok: boolean;
  readonly errors: readonly FoodIssue<C>[];
  readonly warnings: readonly FoodIssue<W>[];
}

export interface FoodTable {
  readonly foods: readonly { readonly nutrients: Nutrients }[];
}
