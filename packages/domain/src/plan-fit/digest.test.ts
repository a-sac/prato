import { describe, expect, it } from 'vitest';
import { addDays } from '../dates';
import { START } from '../../test/arbitraries/plan-fit';
import {
  DEFAULT_PLAN_FIT_PREFS,
  PLAN_REVIEW_MAX_WEEKS,
  planFitView,
  planReviewPending,
  type PlanFitStatus,
} from './index';

const energy = (since: string): PlanFitStatus => ({
  kinds: [{ kind: 'energyBelowEstimate', since }],
  planVersion: 2,
});

describe('planReviewPending (025d brief digest)', () => {
  it('is null unless the card is visible', () => {
    const none: PlanFitStatus = { kinds: [], planVersion: 2 };
    expect(planReviewPending(none, planFitView(none, DEFAULT_PLAN_FIT_PREFS, START), START)).toBe(
      null,
    );
    const s = energy(START);
    for (const prefs of [
      { enabled: false, ack: null },
      { enabled: true, ack: { kind: 'snooze' as const, until: addDays(START, 1) } },
      {
        enabled: true,
        ack: { kind: 'reviewed' as const, planVersion: 2, kinds: ['energyBelowEstimate' as const] },
      },
    ]) {
      expect(planReviewPending(s, planFitView(s, prefs, START), START)).toBeNull();
    }
  });

  it('counts the 21 days before the raise: 3 weeks on the raise day, then whole weeks', () => {
    const s = energy(START);
    const at = (d: number) =>
      planReviewPending(
        s,
        planFitView(s, DEFAULT_PLAN_FIT_PREFS, addDays(START, d)),
        addDays(START, d),
      );
    expect(at(0)).toEqual({ k: 'planReview', why: ['energyBelowEstimate'], weeks: 3 });
    expect(at(6)?.weeks).toBe(3);
    expect(at(7)?.weeks).toBe(4);
    expect(at(2000)?.weeks).toBe(PLAN_REVIEW_MAX_WEEKS);
  });

  it('uses the longest-standing kind; a skipped slot counts its three weeks', () => {
    const s: PlanFitStatus = {
      kinds: [
        { kind: 'proteinBelowEstimate', since: addDays(START, 14) },
        { kind: 'slotOftenSkipped', since: START, slot: 'lunch' },
      ],
      planVersion: 2,
    };
    const today = addDays(START, 14);
    const p = planReviewPending(s, planFitView(s, DEFAULT_PLAN_FIT_PREFS, today), today);
    expect(p).toEqual({
      k: 'planReview',
      why: ['proteinBelowEstimate', 'slotOftenSkipped'],
      weeks: 4,
    });
    // Never carries a slot, number or date beyond the count.
    expect(Object.keys(p ?? {})).toEqual(['k', 'why', 'weeks']);
  });

  it('a since after today (clock skew) never counts negative days', () => {
    const s = energy(addDays(START, 3));
    expect(planReviewPending(s, planFitView(s, DEFAULT_PLAN_FIT_PREFS, START), START)?.weeks).toBe(
      3,
    );
  });
});
