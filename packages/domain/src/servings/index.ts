// Per-person servings (031): pure. Servers store only `HouseholdServing`; `PrivateServing` and
// compliance are computed on read in the subject's own scope.
export * from './types';
export { DEFAULT_PORTION_PREF, MAX_COMPONENTS, PREF_SCALES, SERVING_BOUNDS } from './bounds';
export { kitchenRound, kitchenStep, nextKitchenAmount, type RoundPurpose } from './round';
export { componentAvoid, fillGaps, type FilledComponent, type FillInput } from './components';
export {
  cookQuantities,
  groceryLines,
  servingIngredients,
  type ComponentLine,
  type CookQuantities,
  type CookRecipe,
  type GroceryLine,
  type IngredientLine,
  type ServedPart,
} from './cook';
export { dayCompliance, mealCompliance, type ComplianceOptions } from './compliance';
export {
  GUEST_BOUNDS,
  GUEST_ISSUE_CODES,
  guestParts,
  guestTotal,
  parseGuests,
  type GuestIssueCode,
  type GuestsInput,
  type MealGuests,
} from './guests';
export { parsePortionPref, toPortionPref } from './pref';
export { validateEaterProfile, validateServingRecipe } from './validate';
export {
  servingsErrorFor,
  servingsForMeal,
  type ServingsError,
  type ServingsFailure,
  type ServingsResult,
  type ServingsViewerCode,
} from './serve';
export { privateServingFacetMap, servingFacetMap } from './facets';
