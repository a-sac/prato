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

/** How well a source row matches the catalog entry; `approx` means a proxy row (consumers show "estimate"). */
export const REF_MATCHES = ['exact', 'approx'] as const;
export type RefMatch = (typeof REF_MATCHES)[number];
export interface RefNote {
  readonly match: RefMatch;
  /** Plain text, at most `FOOD_BOUNDS.refNoteMaxLength` characters. */
  readonly note: string;
}

export interface CatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly category: ExchangeCategory;
  readonly basis: 'g' | 'ml';
  readonly densityGPerMl?: number;
  readonly refs: Readonly<Partial<Record<FoodSourceId, string>>>;
  /** Optional per source, only for sources present in `refs`. Absent means exact. */
  readonly refNotes?: Readonly<Partial<Record<FoodSourceId, RefNote>>>;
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

/** Left-censored source value: `trace`, or "below `lt`". The value itself is then 0. */
export type CensoredValue = 'trace' | { readonly lt: number };

export interface ImportedRow {
  readonly code: string;
  /** Source-language name, kept for review only. Never shown in the UI. */
  readonly name: string;
  readonly nutrients: Nutrients;
  /** Only where the value is exactly 0. */
  readonly censored?: Readonly<Partial<Record<NutrientKey, CensoredValue>>>;
  /** Set when the source states values per 100 ml and they were converted with this density. */
  readonly fromMlDensity?: number;
}

/** Structurally a `SourceTable`, so `buildFoods` takes it unchanged. */
export interface ImportedSourceTable extends SourceTable {
  /** The source header each nutrient was read from. */
  readonly columns: Readonly<Record<NutrientKey, string>>;
  readonly file: { readonly name: string; readonly sha256: string };
  readonly rows: readonly ImportedRow[];
}
