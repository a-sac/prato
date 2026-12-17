// Per-person food preferences (spec 028, ADR-110): pure. The server stores `FoodPrefs` (person,
// `self`), reads it only through `loadFoodPrefs`, writes through `applyFoodPrefsOps`, and hands the
// planner `eaterFromPrefs`.
export * from './types';
export {
  defaultFoodPrefs,
  FOOD_PREFS_ISSUE_CODES,
  isTasteRef,
  loadFoodPrefs,
  validateFoodPrefs,
  type FoodPrefsIssue,
  type FoodPrefsIssueCode,
} from './validate';
export { applyFoodPrefsOps, type FoodPrefsOpsContext } from './ops';
export { blockedOf, eaterFromPrefs } from './eater';
export { affinityOf, DECK_SIZE, deckCards, type DeckCard, type DeckSource } from './taste';
