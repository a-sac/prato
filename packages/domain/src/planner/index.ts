// Public planner API. Internals (buckets, portions, fit, eligibility) stay inside the domain package
// for 030a/030b/031; servers only build inputs, validate them and check weeks.
export * from './types';
export {
  FROZEN_MAX_DAYS,
  PLANNER_BOUNDS,
  PLANNER_QUOTAS,
  PLANNER_WEIGHTS,
  PORTION_SCALE,
  SMALL_OK_WEEKLY_CAP_DEFAULT,
} from './bounds';
export {
  PLANNER_ISSUE_CODES,
  validatePlannerInput,
  type PlannerIssueCode,
  type PlannerValidation,
} from './validate';
export { cellKey, mealCells } from './cells';
export { checkWeek, isWeekValid } from './check';
export {
  cooksForOf,
  leftoverInfo,
  leftoverPlan,
  leftoverState,
  type LeftoverGroup,
  type LeftoverInfo,
  type LeftoverPlan,
  type LeftoverState,
} from './leftovers';
export { canBeMain, eaterPortion, EXTRA_TAG, extraBatches, type ExtraBatch } from './extras';
export {
  fixedRefusalFor,
  generateWeek,
  householdServingsFor,
  type FixedRefusal,
  type GenerateResult,
} from './generate';
export { NO_PLAN_SLOTS_DEFAULT, PERSONAL_LIMITS } from './bounds';
export { checkAll, checkPersonal, personalKey, PERSONAL_SLOT_TAG } from './personal';
export {
  DEFAULT_LEFTOVER_PREF,
  parseLeftoverPref,
  toLeftoverPref,
  type LeftoverPref,
} from './leftover-pref';
