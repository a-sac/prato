// Public planner API. Internals (buckets, portions, fit, eligibility) stay inside the domain package
// for 030a/030b/031; servers only build inputs, validate them and check weeks.
export * from './types';
export {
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
  fixedRefusalFor,
  generateWeek,
  type FixedRefusal,
  type FixedRefusalCode,
  type GenerateResult,
} from './generate';
