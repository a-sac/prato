import { DAY_TYPES } from '../plan-rules/types';
import { validatePlanRules } from '../plan-rules/validate';
import { PLANNER_BOUNDS, PORTION_SCALE } from '../planner/bounds';
import type { PlannedMeal, PlannerRecipe, ServingFit } from '../planner/types';
import type { Issue, Result } from '../result';
import { PREF_SCALES, SERVING_BOUNDS } from './bounds';
import type { EaterProfile, ServingIssueCode } from './types';

type ServingIssue = Issue<ServingIssueCode>;

const SERVING_FITS: readonly ServingFit[] = ['within', 'gaps', 'noSlot', 'unverified'];

export function scaleIssues(
  x: number,
  path: string,
  grid: readonly number[],
  min: number,
  max: number,
): ServingIssue[] {
  if (!Number.isFinite(x)) return [{ code: 'notFinite', path }];
  if (x < min || x > max) return [{ code: 'outOfBounds', path, params: { min, max } }];
  if (!grid.includes(x)) return [{ code: 'badStep', path }];
  return [];
}

/**
 * Checks a profile built by the server for one meal (ADR-017: code, path, numeric params only).
 * A no-plan preference is on the `PORTION_SCALE` grid within [0.5, 2]; a plan serving is 030's for
 * this meal (`keyMismatch` otherwise), on the grid, with finite non-negative gaps and plan rules
 * within `validatePlanRules` bounds.
 */
export function validateEaterProfile(
  profile: EaterProfile,
  meal: Pick<PlannedMeal, 'key'>,
): Result<EaterProfile, 'INVALID_EATER_PROFILE', ServingIssueCode> {
  const issues: ServingIssue[] = [];
  if (profile.kind === 'noPlan') {
    const { min, max } = SERVING_BOUNDS.pref;
    issues.push(...scaleIssues(profile.pref.scale, 'pref.scale', PREF_SCALES, min, max));
  } else {
    const s = profile.serving;
    // Same net as 030's `validatePlannerInput`: stored or model-provided rules are re-checked.
    if (!validatePlanRules(profile.rules).ok) issues.push({ code: 'outOfBounds', path: 'rules' });
    if (s.key !== meal.key) issues.push({ code: 'keyMismatch', path: 'serving.key' });
    const grid = PORTION_SCALE;
    issues.push(
      ...scaleIssues(s.scale, 'serving.scale', grid, Math.min(...grid), Math.max(...grid)),
    );
    s.gaps.forEach((g, i) => {
      if (!Number.isFinite(g.portions) || !Number.isFinite(g.bucket))
        issues.push({ code: 'notFinite', path: `serving.gaps.${String(i)}` });
      else if (g.portions < 0 || g.bucket < 0 || !Number.isInteger(g.bucket))
        issues.push({ code: 'outOfBounds', path: `serving.gaps.${String(i)}`, params: { min: 0 } });
    });
    if (!SERVING_FITS.includes(s.fit)) issues.push({ code: 'outOfBounds', path: 'serving.fit' });
    if (!DAY_TYPES.includes(profile.dayType)) issues.push({ code: 'outOfBounds', path: 'dayType' });
    if (profile.avoid.length > SERVING_BOUNDS.maxAvoid)
      issues.push({
        code: 'outOfBounds',
        path: 'avoid',
        params: { max: SERVING_BOUNDS.maxAvoid },
      });
  }
  return issues.length === 0
    ? { ok: true, value: profile }
    : { ok: false, error: 'INVALID_EATER_PROFILE', issues };
}

/**
 * Re-checks the recipe a meal is served from with 030's `validatePlannerInput` bounds (stored rows
 * and, later, model-created recipes): integer `servings` in [1, 50], at most 60 ingredients, each
 * `grams` finite in [0, 5000]. Recipe data is household data, so its issues may be shown to anyone.
 */
export function validateServingRecipe(
  recipe: PlannerRecipe,
): Result<PlannerRecipe, 'INVALID_RECIPE', ServingIssueCode> {
  const B = PLANNER_BOUNDS;
  const issues: ServingIssue[] = [];
  const n = recipe.servings;
  if (!Number.isFinite(n)) issues.push({ code: 'notFinite', path: 'servings' });
  else if (n < B.servings.min || n > B.servings.max)
    issues.push({ code: 'outOfBounds', path: 'servings', params: { ...B.servings } });
  else if (!Number.isInteger(n)) issues.push({ code: 'badStep', path: 'servings' });
  if (recipe.ingredients.length > B.maxIngredients)
    issues.push({ code: 'outOfBounds', path: 'ingredients', params: { max: B.maxIngredients } });
  recipe.ingredients.forEach((x, i) => {
    if (x.grams === undefined) return;
    const path = `ingredients.${String(i)}.grams`;
    if (!Number.isFinite(x.grams)) issues.push({ code: 'notFinite', path });
    else if (x.grams < B.grams.min || x.grams > B.grams.max)
      issues.push({ code: 'outOfBounds', path, params: { ...B.grams } });
  });
  return issues.length === 0
    ? { ok: true, value: recipe }
    : { ok: false, error: 'INVALID_RECIPE', issues };
}
