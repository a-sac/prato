import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { resolveWeek } from '../context/resolve';
import { validHouseholdArb } from '../../test/arbitraries/context';
import { days, START } from '../../test/arbitraries/planner';
import { QUICK_MAX_MINUTES } from '../context/bounds';
import { mealCells } from './cells';

describe('mealCells (AC5)', () => {
  it('yields shared, individual and lunch-box cells in order; out members get nothing', () => {
    const ds = days(['m-a', 'm-b'], (i) =>
      i === 0
        ? {
            lunch: { diners: [], lunchboxes: ['m-a', 'm-b'], cook: null, minutes: 0 },
            dinner: { diners: ['m-b'], out: ['m-a'], cook: 'm-b', minutes: 30 },
          }
        : i === 1
          ? { lunch: { diners: ['m-a'], lunchboxes: ['m-b'], cook: 'm-a', minutes: 0 } }
          : {},
    );
    const cells = mealCells(ds);
    expect(cells.slice(0, 5)).toEqual([
      {
        key: '2027-01-04:lunch:lunchbox:m-a',
        date: '2027-01-04',
        meal: 'lunch',
        kind: 'lunchbox',
        eaters: ['m-a'],
        cook: null,
        minutes: QUICK_MAX_MINUTES,
        packable: true,
      },
      expect.objectContaining({ key: '2027-01-04:lunch:lunchbox:m-b', eaters: ['m-b'] }),
      expect.objectContaining({
        key: '2027-01-04:dinner:individual:m-b',
        kind: 'individual',
        eaters: ['m-b'],
        cook: 'm-b',
        minutes: 30,
        packable: false,
      }),
      expect.objectContaining({ key: '2027-01-05:lunch:individual:m-a', minutes: 0 }),
      expect.objectContaining({ key: '2027-01-05:lunch:lunchbox:m-b' }),
    ]);
    expect(cells[5]).toMatchObject({
      key: '2027-01-05:dinner:shared:all',
      kind: 'shared',
      eaters: ['m-a', 'm-b'],
      cook: 'm-a',
      minutes: 60,
    });
    expect(cells).toHaveLength(5 + 11);
  });

  it('C1: per meal, cell eaters partition diners and lunch boxes; no one out eats', () => {
    fc.assert(
      fc.property(
        fc
          .constantFrom<readonly string[]>(['m-a'], ['m-a', 'm-b'])
          .chain((ms) => validHouseholdArb(ms).map((h) => ({ ms, h }))),
        ({ ms, h }) => {
          const week = resolveWeek({ household: h, memberIds: ms, start: START });
          const cells = mealCells(week.days);
          expect(cells.length).toBeLessThanOrEqual(21);
          expect(new Set(cells.map((c) => c.key)).size).toBe(cells.length);
          for (const d of week.days) {
            for (const meal of ['lunch', 'dinner'] as const) {
              const m = d.meals[meal];
              const here = cells.filter((c) => c.date === d.date && c.meal === meal);
              const eaters = here.flatMap((c) => c.eaters);
              expect([...eaters].sort()).toEqual([...m.diners, ...m.lunchboxes].sort());
              for (const o of m.out) expect(eaters).not.toContain(o);
              for (const c of here) {
                if (c.kind === 'lunchbox') expect(meal).toBe('lunch');
                if (c.kind === 'shared') expect(c.eaters.length).toBeGreaterThanOrEqual(2);
                if (c.kind === 'individual') expect(c.eaters).toHaveLength(1);
              }
              expect(here.some((c) => c.kind === 'shared')).toBe(m.diners.length >= 2);
            }
          }
        },
      ),
      { seed: 35, numRuns: 200 },
    );
  }, 60_000);
});
