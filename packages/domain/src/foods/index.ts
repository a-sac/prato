export * from './types';
export * from './bounds';
export { normaliseName, per100g, type Basis } from './normalise';
export {
  CATALOG_ERROR_CODES,
  FOOD_ERROR_CODES,
  validateCatalog,
  validateFoodTable,
  validateNutrients,
  type CatalogErrorCode,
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
