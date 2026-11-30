import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { SYNTHETIC_PLAN, deepFreeze, validPlanArb } from '../../test/arbitraries/plan-rules';
import { DEFAULT_TOLERANCE_PCT, PLAN_BOUNDS } from './bounds';
import {
  countRuleBand,
  dailyTargetsFor,
  effectiveTolerance,
  exchangeBand,
  slotsFor,
  toleranceBand,
  withinBand,
} from './tolerance';
import { SLOT_ORDER, type CountRule, type DayType } from './types';

const runs = { numRuns: 200, seed: 2021 };
const pctArb = fc.double({ min: 0, max: PLAN_BOUNDS.tolerancePct.max, noNaN: true });
const rangeArb = fc
  .tuple(
    fc.double({ min: 0, max: 6000, noNaN: true }),
    fc.double({ min: 0, max: 6000, noNaN: true }),
  )
  .map(([a, b]) => ({ min: Math.min(a, b), max: Math.max(a, b) }));

describe('tolerance (AC7)', () => {
  it('toleranceBand matches the formula', () => {
    expect(toleranceBand({ min: 100, max: 200 }, 0.1)).toEqual({ lo: 90, hi: 220.00000000000003 });
    expect(toleranceBand({ min: 0, max: 0 }, 0.25)).toEqual({ lo: 0, hi: 0 });
  });

  it('effectiveTolerance uses the plan pct or the 10% default', () => {
    expect(effectiveTolerance(SYNTHETIC_PLAN)).toBe(0.1);
    expect(effectiveTolerance({ ...SYNTHETIC_PLAN, tolerance: { pct: 0.2 } })).toBe(0.2);
    const { groups, slots, daily, rules } = SYNTHETIC_PLAN;
    expect(effectiveTolerance({ groups, slots, daily, rules })).toBe(DEFAULT_TOLERANCE_PCT);
    expect(DEFAULT_TOLERANCE_PCT).toBe(0.1);
  });

  it('P5: band contains [min, max], lo ≥ 0, pct 0 is exact, monotone in pct', () => {
    fc.assert(
      fc.property(
        rangeArb,
        pctArb,
        pctArb,
        fc.double({ min: 0, max: 1, noNaN: true }),
        (r, p1, p2, f) => {
          const b = toleranceBand(r, p1);
          expect(b.lo).toBeGreaterThanOrEqual(0);
          expect(b.lo).toBeLessThanOrEqual(r.min);
          expect(b.hi).toBeGreaterThanOrEqual(r.max);
          expect(toleranceBand(r, 0)).toEqual({ lo: r.min, hi: r.max });
          const [a, c] = p1 <= p2 ? [p1, p2] : [p2, p1];
          const narrow = toleranceBand(r, a);
          const wide = toleranceBand(r, c);
          expect(wide.lo).toBeLessThanOrEqual(narrow.lo);
          expect(wide.hi).toBeGreaterThanOrEqual(narrow.hi);
          expect(withinBand(r.min + (r.max - r.min) * f, b)).toBe(true);
          expect(withinBand(r.min, b) && withinBand(r.max, b)).toBe(true);
        },
      ),
      runs,
    );
  });

  it('exchangeBand widens portions symmetrically', () => {
    expect(exchangeBand(2, 0.1)).toEqual({ lo: 1.8, hi: 2.2 });
    expect(withinBand(2.3, exchangeBand(2, 0.1))).toBe(false);
    expect(withinBand(-0.1, exchangeBand(0, 0.25))).toBe(false);
  });

  it('count rule minimums are hard floors, never widened', () => {
    const rule: CountRule = {
      kind: 'count',
      id: 'r',
      subject: { type: 'tag', id: 'peixe' },
      per: 'week',
      min: 3,
      text: 'Peixe',
    };
    expect(countRuleBand(rule)).toEqual({ lo: 3, hi: Infinity });
    expect(withinBand(2.99, countRuleBand(rule))).toBe(false);
    const { subject, per, text } = rule;
    expect(countRuleBand({ kind: 'count', id: 'm', subject, per, max: 2, text })).toEqual({
      lo: 0,
      hi: 2,
    });
  });
});

describe('day type (AC8)', () => {
  it('training falls back to rest', () => {
    const daily = { rest: SYNTHETIC_PLAN.daily.rest };
    const c = { ...SYNTHETIC_PLAN, daily };
    expect(dailyTargetsFor(c, 'training')).toBe(daily.rest);
    expect(dailyTargetsFor(SYNTHETIC_PLAN, 'training')).toBe(SYNTHETIC_PLAN.daily.training);
    expect(dailyTargetsFor(SYNTHETIC_PLAN, 'rest')).toBe(SYNTHETIC_PLAN.daily.rest);
  });

  it('slotsFor filters by day type in canonical order', () => {
    const kinds = (d: DayType) => slotsFor(SYNTHETIC_PLAN, d).map((s) => s.kind);
    expect(kinds('rest')).toEqual(['breakfast', 'lunch', 'dinner']);
    expect(kinds('training')).toEqual(['breakfast', 'lunch', 'dinner', 'postWorkout']);
  });

  it('slotsFor keeps input order between slots of the same kind', () => {
    const a = { kind: 'dinner', dayTypes: ['rest'], exchanges: [], notes: 'a' } as const;
    const b = { ...a, notes: 'b' };
    const c = { ...SYNTHETIC_PLAN, slots: [b, ...SYNTHETIC_PLAN.slots.slice(0, 1), a] };
    expect(slotsFor(c, 'rest').map((s) => s.notes ?? s.kind)).toEqual(['breakfast', 'b', 'a']);
  });

  it('P7: slotsFor is SLOT_ORDER filtered by dayTypes; training falls back to rest', () => {
    fc.assert(
      fc.property(validPlanArb, fc.constantFrom<DayType>('rest', 'training'), (c, d) => {
        deepFreeze(c);
        const out = slotsFor(c, d);
        expect(out.every((s) => s.dayTypes.includes(d))).toBe(true);
        expect(out.length).toBe(c.slots.filter((s) => s.dayTypes.includes(d)).length);
        const idx = out.map((s) => SLOT_ORDER.indexOf(s.kind));
        expect(idx).toEqual([...idx].sort((a, b) => a - b));
        expect(dailyTargetsFor(c, 'training')).toBe(c.daily.training ?? c.daily.rest);
      }),
      runs,
    );
  });
});
