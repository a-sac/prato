import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ESTIMATE_GOALS, GOAL_SPORT_CONTEXT_MAX, validateEstimateGoal } from './goal';

const codes = (r: ReturnType<typeof validateEstimateGoal>) =>
  r.ok ? [] : (r.issues ?? []).map((i) => `${i.code}@${i.path}`);

/** ADR-038 Q1 / ADR-060: a stated goal is stored with the profile (025b1), never an equation input. */
describe('validateEstimateGoal', () => {
  it('accepts every goal of the closed list, with or without a sport context', () => {
    for (const goal of ESTIMATE_GOALS) {
      expect(validateEstimateGoal({ goal, sportContext: null })).toEqual({
        ok: true,
        value: { goal, sportContext: null },
      });
      expect(validateEstimateGoal({ goal, sportContext: 'CrossFit' })).toEqual({
        ok: true,
        value: { goal, sportContext: 'CrossFit' },
      });
    }
  });

  it('treats absent fields as null (no goal stated)', () => {
    expect(validateEstimateGoal({})).toEqual({
      ok: true,
      value: { goal: null, sportContext: null },
    });
  });

  it('trims the sport context and stores a blank one as null', () => {
    const r = validateEstimateGoal({ goal: 'performance', sportContext: '  Corrida  ' });
    expect(r).toEqual({ ok: true, value: { goal: 'performance', sportContext: 'Corrida' } });
    expect(validateEstimateGoal({ goal: null, sportContext: '   ' })).toEqual({
      ok: true,
      value: { goal: null, sportContext: null },
    });
  });

  it('rejects an unknown goal, a non-string context, a long one and control characters', () => {
    expect(codes(validateEstimateGoal({ goal: 'loseWeight' }))).toEqual(['unknownValue@goal']);
    expect(codes(validateEstimateGoal({ goal: 1 }))).toEqual(['unknownValue@goal']);
    expect(codes(validateEstimateGoal({ sportContext: 5 }))).toEqual(['badShape@sportContext']);
    expect(
      codes(validateEstimateGoal({ sportContext: 'x'.repeat(GOAL_SPORT_CONTEXT_MAX + 1) })),
    ).toEqual(['tooLong@sportContext']);
    expect(codes(validateEstimateGoal({ sportContext: 'a\nb' }))).toEqual(['badText@sportContext']);
    expect(codes(validateEstimateGoal(null))).toEqual(['badShape@']);
    expect(codes(validateEstimateGoal([]))).toEqual(['badShape@']);
  });

  it('issues never echo the input text (numeric params only)', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), fc.string({ maxLength: 20 }), (ctx, goal) => {
        const r = validateEstimateGoal({ goal: `§${goal}`, sportContext: `§${ctx}` });
        expect(JSON.stringify(r.ok ? [] : r.issues)).not.toContain('§');
      }),
      { seed: 25, numRuns: 200 },
    );
  });
});
