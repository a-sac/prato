export * from './types';
export * from './bounds';
export { normaliseName, per100g, type Basis } from './normalise';
export {
  CATALOG_ERROR_CODES,
  FOOD_ERROR_CODES,
  validateCatalog,
  validateFoodTable,
  validateNutrients,
  validateSourceTable,
  type CatalogErrorCode,
  type SourceTableErrorCode,
  type FoodErrorCode,
  type FoodWarningCode,
} from './validate';
export { buildFoods, type BuildResult } from './build';
export {
  buildNameIndex,
  matchEquivalents,
  uniqueHit,
  type Coverage,
  type GroupLike,
  type MatchResult,
} from './mapping';
export {
  SUGGEST_MIN_CHARS,
  catalogFood,
  catalogMatch,
  foodSuggestIndex,
  suggestFoods,
  type FoodSuggestIndex,
  type FoodSuggestion,
} from './suggest';
