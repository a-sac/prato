import { describe, expect, it } from 'vitest';
import { DERIVED_PLAN, SYNTHETIC_FOODS } from '../../test/fixtures/synthetic-plan-foods';
import type { Target } from '../plan-rules/types';
import { deriveTargets } from './derive';
import { effectiveTarget, targetsSideBySide } from './view';

const derived = (() => {
  const r = deriveTargets(DERIVED_PLAN, SYNTHETIC_FOODS);
  if (!r.ok) throw new Error('fixture');
  return r.value;
})();

const dt = (min: number, max: number): Target => ({
  min,
  max,
  source: 'derived',
  reviewStatus: 'pending',
  method: 'composition-v1',
});

describe('targetsSideBySide (AC7)', () => {
  const view = targetsSideBySide(DERIVED_PLAN, derived, 'rest');

  it('pairs the stored plan target as-is with the derived one, per slot by index', () => {
    expect(view.slots.map((s) => s.slotIndex)).toEqual([0, 1, 2]);
    expect(view.slots[1]?.kind).toBe('lunch');
    expect(view.slots[1]?.macros.kcal).toEqual({
      plan: DERIVED_PLAN.slots[1]?.targets?.kcal,
      derived: dt(305, 310),
      derivedPartial: true,
    });
    expect(view.slots[0]?.macros.proteinG).toEqual({ derived: dt(6, 8), derivedPartial: false });
    expect(view.slots[2]?.macros.kcal).toEqual({});
  });

  it('uses dailyTargetsFor for the plan daily value', () => {
    expect(view.daily.kcal).toEqual({
      plan: DERIVED_PLAN.daily.rest.kcal,
      derived: dt(655, 670),
      derivedPartial: true,
    });
    const training = targetsSideBySide(DERIVED_PLAN, derived, 'training');
    expect(training.daily.kcal.plan).toBe(DERIVED_PLAN.daily.rest.kcal);
    expect(training.slots.map((s) => s.slotIndex)).toEqual([0, 1, 2]);
  });
});

describe('effectiveTarget (AC7)', () => {
  const plan: Target = { min: 1, max: 2, source: 'estimated', reviewStatus: 'pending' };

  it('lets the plan value win, else the derived one', () => {
    expect(effectiveTarget({ plan, derived: dt(5, 6) })).toBe(plan);
    expect(effectiveTarget({ derived: dt(5, 6) })).toEqual(dt(5, 6));
    expect(effectiveTarget({})).toBeUndefined();
  });
});
