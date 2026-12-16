import { describe, expect, it } from 'vitest';
import { days, eater } from '../../test/arbitraries/planner';
import type { CookingRhythm } from '../context/types';
import { cellKey, mealCells } from './cells';
import { acceptsOf, cooksForOf, leftoverInfo, leftoverPlan } from './leftovers';

const rhythm = (o: Partial<CookingRhythm> = {}): CookingRhythm => ({
  kind: 'everyMeal',
  batchDays: [0],
  fridgeDays: 2,
  useFreezer: false,
  ...o,
});
const all = () => true;
const date = (i: number) => `2027-01-${String(4 + i).padStart(2, '0')}`;
const shared = (i: number, meal: 'lunch' | 'dinner') => cellKey(date(i), meal, 'shared', null);
const box = (i: number, id = 'm-a') => cellKey(date(i), 'lunch', 'lunchbox', id);

/** Tuesday: m-a takes a lunch box, m-b lunches at home. */
const boxTuesday = () =>
  mealCells(
    days(['m-a', 'm-b'], (i) =>
      i === 1 ? { lunch: { diners: ['m-b'], lunchboxes: ['m-a'] } } : {},
    ),
  );

describe('leftoverPlan candidates (032a AC1)', () => {
  it('a lunch box is a candidate; a 60-minute cell under everyMeal is not', () => {
    const p = leftoverPlan(boxTuesday(), rhythm(), all);
    expect(p.candidates).toEqual([box(1)]);
  });

  it('quick and no-time cells are candidates', () => {
    const cells = mealCells(
      days(['m-a', 'm-b'], (i) =>
        i === 3 ? { dinner: { minutes: 20 } } : i === 4 ? { lunch: { minutes: 0 } } : {},
      ),
    );
    expect(leftoverPlan(cells, rhythm(), all).candidates).toEqual([
      shared(3, 'dinner'),
      shared(4, 'lunch'),
    ]);
  });

  it('cookOnceEatTwice: every lunch; everyFewDays: every second date; batch: non-batch weekdays', () => {
    const cells = mealCells(days());
    expect(leftoverPlan(cells, rhythm({ kind: 'cookOnceEatTwice' }), all).candidates).toEqual(
      [0, 1, 2, 3, 4, 5, 6].map((i) => shared(i, 'lunch')),
    );
    expect(leftoverPlan(cells, rhythm({ kind: 'everyFewDays' }), all).candidates).toEqual(
      [1, 3, 5].flatMap((i) => [shared(i, 'lunch'), shared(i, 'dinner')]),
    );
    expect(
      leftoverPlan(cells, rhythm({ kind: 'batch', batchDays: [2, 6] }), all).candidates,
    ).toEqual([0, 1, 3, 4, 5].flatMap((i) => [shared(i, 'lunch'), shared(i, 'dinner')]));
  });

  it('every eater must accept, and fixed cells are never candidates', () => {
    const cells = mealCells(days());
    const r = rhythm({ kind: 'cookOnceEatTwice' });
    expect(leftoverPlan(cells, r, (id) => id === 'm-a').candidates).toEqual([]);
    expect(leftoverPlan(boxTuesday(), rhythm(), (id) => id === 'm-a').candidates).toEqual([box(1)]);
    expect(leftoverPlan(cells, r, all, new Set([shared(0, 'lunch')])).candidates).not.toContain(
      shared(0, 'lunch'),
    );
  });

  it('acceptsOf: absent is yes, false is no, an unknown member is no', () => {
    const a = acceptsOf([eater('m-a'), eater('m-b', { acceptsLeftovers: false })]);
    expect([a('m-a'), a('m-b'), a('m-x')]).toEqual([true, false, false]);
  });
});

describe('leftoverPlan assignment (032a AC2)', () => {
  it('the owner pattern: Monday dinner covers Tuesday’s lunch box', () => {
    expect(leftoverPlan(boxTuesday(), rhythm(), all).groups).toEqual([
      { source: shared(0, 'dinner'), leftovers: [box(1)] },
    ]);
  });

  it('a quick Monday dinner cooked fresh still feeds Tuesday’s lunch box (AC1 sources)', () => {
    const cells = mealCells(
      days(['m-a', 'm-b'], (i) =>
        i === 0
          ? { lunch: { diners: ['m-b'] }, dinner: { minutes: 20 } }
          : i === 1
            ? { lunch: { diners: ['m-b'], lunchboxes: ['m-a'] } }
            : {},
      ),
    );
    const p = leftoverPlan(cells, rhythm(), all);
    expect(p.candidates).toContain(shared(0, 'dinner'));
    // Nothing earlier covers both eaters, so the dinner is cooked fresh and feeds the lunch box.
    expect(p.groups).toEqual([{ source: shared(0, 'dinner'), leftovers: [box(1)] }]);
  });

  it('a candidate that became a leftover is never a source (no chains)', () => {
    // Every cell is quick: Monday lunch is cooked fresh, every later cell reheats it.
    const cells = mealCells(
      days(['m-a', 'm-b'], () => ({ lunch: { minutes: 20 }, dinner: { minutes: 20 } })),
    );
    const p = leftoverPlan(cells, rhythm({ fridgeDays: 1 }), all);
    const sources = p.groups.map((g) => g.source);
    const leftovers = new Set(p.groups.flatMap((g) => g.leftovers));
    for (const s of sources) expect(leftovers.has(s)).toBe(false);
    expect(sources[0]).toBe(shared(0, 'lunch'));
  });

  it('a leftover only goes to someone who ate its source', () => {
    // Monday is m-b alone at home: m-a never ate it.
    const cells = mealCells(
      days(['m-a', 'm-b'], (i) =>
        i === 0
          ? { lunch: { diners: ['m-b'] }, dinner: { diners: ['m-b'] } }
          : i === 1
            ? { lunch: { diners: ['m-b'], lunchboxes: ['m-a'] } }
            : {},
      ),
    );
    expect(leftoverPlan(cells, rhythm(), all).groups).toEqual([]);
  });

  it('respects the fridge days, and the freezer extends them to 7', () => {
    const cells = mealCells(
      days(['m-a', 'm-b'], (i) =>
        i === 6
          ? { dinner: { minutes: 0 } }
          : i > 0
            ? { lunch: { minutes: 90 }, dinner: { minutes: 90 } }
            : {},
      ),
    );
    // Only Monday can be a source if Tuesday–Saturday cells are fixed.
    const fixed = new Set(
      [1, 2, 3, 4, 5]
        .flatMap((i) => [shared(i, 'lunch'), shared(i, 'dinner')])
        .concat(shared(6, 'lunch')),
    );
    expect(leftoverPlan(cells, rhythm({ fridgeDays: 4 }), all, fixed).groups).toEqual([]);
    expect(
      leftoverPlan(cells, rhythm({ fridgeDays: 4, useFreezer: true }), all, fixed).groups,
    ).toEqual([{ source: shared(0, 'dinner'), leftovers: [shared(6, 'dinner')] }]);
  });

  it('at most 6 dependents per cook; ties go to the fewest, then the latest', () => {
    const cells = mealCells(days());
    const r = rhythm({ kind: 'batch', batchDays: [0], fridgeDays: 4, useFreezer: true });
    const after = [1, 2, 3, 4, 5, 6].flatMap((i) => [shared(i, 'lunch'), shared(i, 'dinner')]);
    const p = leftoverPlan(cells, r, all);
    expect(p.groups).toEqual([
      { source: shared(0, 'lunch'), leftovers: after.filter((_, i) => i % 2 === 1) },
      { source: shared(0, 'dinner'), leftovers: after.filter((_, i) => i % 2 === 0) },
    ]);
    const one = leftoverPlan(cells, r, all, new Set([shared(0, 'lunch')]));
    // Friday lunch finds Sunday's dinner full, so it is cooked fresh and covers the rest (AC1).
    expect(one.groups).toEqual([
      { source: shared(0, 'dinner'), leftovers: after.slice(0, 6) },
      { source: shared(4, 'lunch'), leftovers: after.slice(7) },
    ]);
  });
});

describe('cooksForOf and leftoverInfo (032a AC5)', () => {
  const meals = [
    { key: 'a', date: date(0), meal: 'dinner' as const, leftoverOf: null },
    { key: 'b', date: date(1), meal: 'lunch' as const, leftoverOf: 'a' },
    { key: 'c', date: date(1), meal: 'dinner' as const, leftoverOf: null },
    { key: 'd', date: date(5), meal: 'lunch' as const, leftoverOf: 'b' },
    { key: 'e', date: date(5), meal: 'dinner' as const, leftoverOf: 'zz' },
  ];

  it('derives cooksFor from leftoverOf through chains', () => {
    expect(cooksForOf(meals)).toEqual([['a', 'b', 'd'], [], ['c'], [], []]);
    expect(
      cooksForOf([
        { key: 'x', leftoverOf: 'y' },
        { key: 'y', leftoverOf: 'x' },
      ]),
    ).toEqual([[], []]);
  });

  it('names the root and whether it is past the fridge days', () => {
    const [a, b, , d, e] = meals;
    if (!a || !b || !d || !e) throw new Error('fixture');
    expect(leftoverInfo(a, meals, { fridgeDays: 2 })).toBeNull();
    expect(leftoverInfo(e, meals, { fridgeDays: 2 })).toBeNull();
    expect(leftoverInfo(b, meals, { fridgeDays: 2 })).toEqual({
      root: { key: 'a', date: date(0), meal: 'dinner' },
      frozen: false,
    });
    expect(leftoverInfo(d, meals, { fridgeDays: 2 })?.frozen).toBe(true);
  });
});
