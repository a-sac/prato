import { isPlainText } from '../text';
import type { Issue, Result } from '../result';

/**
 * A goal the person may state (ADR-038 Q1). Never an equation input: estimates stay
 * maintenance-only; 025c only checks qualitatively whether the active plan is consistent with it.
 */
export const ESTIMATE_GOALS = [
  'muscleGain',
  'recomposition',
  'performance',
  'maintenance',
] as const;
export type EstimateGoal = (typeof ESTIMATE_GOALS)[number];

/** Optional sport context ("CrossFit", "corrida"): one plain line, trimmed. */
export const GOAL_SPORT_CONTEXT_MAX = 60;

export interface GoalStatement {
  readonly goal: EstimateGoal | null;
  readonly sportContext: string | null;
}

export type GoalIssueCode = 'badShape' | 'unknownValue' | 'tooLong' | 'badText';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * `{ goal?, sportContext? }` from untrusted input: absent or null means not stated, a blank
 * context is null. Issues carry codes and paths only, never the text.
 */
export function validateEstimateGoal(
  raw: unknown,
): Result<GoalStatement, 'invalid', GoalIssueCode> {
  if (!isObj(raw)) return { ok: false, error: 'invalid', issues: [{ code: 'badShape', path: '' }] };
  const issues: Issue<GoalIssueCode>[] = [];
  const g = raw.goal ?? null;
  const goal =
    g === null || (typeof g === 'string' && (ESTIMATE_GOALS as readonly string[]).includes(g))
      ? (g as EstimateGoal | null)
      : null;
  if (g !== null && goal === null) issues.push({ code: 'unknownValue', path: 'goal' });
  const c = raw.sportContext ?? null;
  let sportContext: string | null = null;
  if (c !== null && typeof c !== 'string') issues.push({ code: 'badShape', path: 'sportContext' });
  else if (typeof c === 'string') {
    const t = c.trim();
    if (!isPlainText(t)) issues.push({ code: 'badText', path: 'sportContext' });
    else if (t.length > GOAL_SPORT_CONTEXT_MAX)
      issues.push({
        code: 'tooLong',
        path: 'sportContext',
        params: { max: GOAL_SPORT_CONTEXT_MAX },
      });
    else sportContext = t === '' ? null : t;
  }
  return issues.length > 0
    ? { ok: false, error: 'invalid', issues }
    : { ok: true, value: { goal, sportContext } };
}
