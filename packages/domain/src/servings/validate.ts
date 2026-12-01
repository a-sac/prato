import { DAY_TYPES } from '../plan-rules/types';
import { validatePlanRules } from '../plan-rules/validate';
import { PORTION_SCALE } from '../planner/bounds';
import type { PlannedMeal } from '../planner/types';
import type { Issue, Result } from '../result';
import { PREF_SCALES, SERVING_BOUNDS } from './bounds';
import type { EaterProfile, ServingIssueCode } from './types';

type ServingIssue = Issue<ServingIssueCode>;

function scaleIssues(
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
