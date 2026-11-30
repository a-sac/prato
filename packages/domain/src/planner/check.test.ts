import { describe, expect, it } from 'vitest';
import { days, recipe, validCase } from '../../test/arbitraries/planner';
import { checkWeek } from './check';
import type { CheckedMeal } from './types';

const L0 = '2027-01-04:lunch:shared:all';
const D0 = '2027-01-04:dinner:shared:all';
const empty = { shared: [], personal: {} };

const set = (week: CheckedMeal[], key: string, o: Partial<CheckedMeal>) =>
  week.map((m) => (m.key === key ? { ...m, ...o } : m));

describe('checkWeek (AC7)', () => {
  it('is empty for a valid week and for unfilled cells', () => {
    const { inp, week } = validCase();
    expect(checkWeek({ meals: week }, inp)).toEqual(empty);
    expect(checkWeek({ meals: set(week, L0, { recipeId: null }) }, inp)).toEqual(empty);
  });

  it('reports unknown recipes and wrong eaters', () => {
    const { inp, week } = validCase();
    expect(checkWeek({ meals: set(week, L0, { recipeId: 'r-404' }) }, inp)).toEqual({
      shared: [{ code: 'unknownRecipe', key: L0 }],
      personal: {},
    });
    expect(checkWeek({ meals: set(week, L0, { eaters: ['m-a'] }) }, inp).shared).toEqual([
      { code: 'wrongEaters', key: L0 },
    ]);
    expect(checkWeek({ meals: week.filter((m) => m.key !== L0) }, inp).shared).toEqual([
      { code: 'wrongEaters', key: L0 },
    ]);
    expect(
      checkWeek({ meals: [...week, { ...week[0], key: 'x' } as CheckedMeal] }, inp).shared,
    ).toEqual([{ code: 'wrongEaters', key: 'x' }]);
    const dup = week.find((m) => m.key === L0);
    expect(checkWeek({ meals: dup ? [...week, dup] : week }, inp).shared).toEqual([
      { code: 'wrongEaters', key: L0 },
    ]);
  });

  it('flags an eater the planner does not know without judging them', () => {
    const { inp, week } = validCase();
    expect(checkWeek({ meals: set(week, L0, { eaters: ['m-a', 'm-b', 'm-x'] }) }, inp)).toEqual({
      shared: [{ code: 'wrongEaters', key: L0 }],
      personal: {},
    });
  });

  it('flags someone who is out eating', () => {
    const { week } = validCase();
    const { inp } = validCase({
      days: days(['m-a', 'm-b'], (i) =>
        i === 0 ? { lunch: { diners: ['m-a'], out: ['m-b'] } } : {},
      ),
    });
    const ind = '2027-01-04:lunch:individual:m-a';
    const meals = week.map((m) => (m.key === L0 ? { ...m } : m));
    const r = checkWeek({ meals }, inp);
    expect(r.shared).toEqual([
      { code: 'wrongEaters', key: L0 },
      { code: 'wrongEaters', key: ind },
    ]);
  });

  it('names no member in shared violations; the reason is personal', () => {
    const { inp, week } = validCase({
      recipes: [
        recipe('r-001', { contains: ['milk'] }),
        recipe('r-002', {
          servings: 1,
          ingredients: [
            { key: 'a', foodId: 'f-fish', grams: 120 },
            { key: 'b', foodId: 'f-veg', grams: 150 },
          ],
        }),
        recipe('r-009'),
      ],
    });
    const r = checkWeek(
      { meals: set(set(week, L0, {}), '2027-01-05:lunch:shared:all', { recipeId: 'r-009' }) },
      inp,
    );
    expect(r.shared.filter((v) => v.key === L0)).toEqual([{ code: 'notForEveryone', key: L0 }]);
    expect(r.shared.find((v) => v.key === '2027-01-05:lunch:shared:all')).toEqual({
      code: 'notForEveryone',
      key: '2027-01-05:lunch:shared:all',
    });
    expect(r.personal['m-b']).toEqual(
      expect.arrayContaining([
        { code: 'sensitivity', key: L0 },
        { code: 'blocked', key: '2027-01-05:lunch:shared:all' },
      ]),
    );
    expect(r.personal['m-a']).toBeUndefined();
  });

  it('checks equipment, time and packability', () => {
    const { inp, week } = validCase({
      household: {
        equipment: [],
        rhythm: { kind: 'everyMeal', batchDays: [0], fridgeDays: 2, useFreezer: false },
      },
    });
    expect(checkWeek({ meals: week }, inp).shared.filter((v) => v.key === L0)).toEqual([
      { code: 'equipment', key: L0 },
    ]);
    const box = validCase({
      days: days(['m-a', 'm-b'], (i) =>
        i === 0
          ? {
              lunch: { diners: [], lunchboxes: ['m-a', 'm-b'], cook: null, minutes: 0 },
              dinner: { minutes: 0 },
            }
          : {},
      ),
      recipes: [
        recipe('r-001', { tags: [], totalMinutes: 25 }),
        recipe('r-002', {
          servings: 1,
          ingredients: [
            { key: 'a', foodId: 'f-fish', grams: 120 },
            { key: 'b', foodId: 'f-veg', grams: 150 },
          ],
        }),
      ],
    });
    const r = checkWeek({ meals: box.week }, box.inp);
    const boxA = '2027-01-04:lunch:lunchbox:m-a';
    expect(r.shared.filter((v) => v.key === boxA)).toEqual([
      { code: 'tooLong', key: boxA },
      { code: 'notPackable', key: boxA },
    ]);
    // No cooking time: any recipe there is too long.
    expect(r.shared.filter((v) => v.key === D0)).toEqual([{ code: 'tooLong', key: D0 }]);
  });

  it('guards leftovers', () => {
    const { inp, week } = validCase();
    const D1 = '2027-01-05:dinner:shared:all';
    const D3 = '2027-01-07:dinner:shared:all';
    const ok = set(week, D1, { leftoverOf: D0 });
    expect(checkWeek({ meals: ok }, inp)).toEqual(empty);
    const bad = (o: Partial<CheckedMeal>, key = D1) =>
      checkWeek({ meals: set(week, key, o) }, inp).shared;
    expect(bad({ leftoverOf: 'nope' })).toEqual([{ code: 'badLeftover', key: D1 }]);
    expect(bad({ leftoverOf: D1 })).toEqual([{ code: 'badLeftover', key: D1 }]);
    expect(bad({ leftoverOf: L0 })).toEqual([{ code: 'badLeftover', key: D1 }]);
    expect(bad({ leftoverOf: D0 }, D3)).toEqual([{ code: 'badLeftover', key: D3 }]);
    expect(bad({ leftoverOf: D0, recipeId: null })).toEqual([{ code: 'badLeftover', key: D1 }]);
    // Same-day lunch → dinner is earlier; dinner → lunch is not.
    const sameDay = set(set(week, L0, { recipeId: 'r-002' }), D0, {
      recipeId: 'r-002',
      leftoverOf: L0,
    });
    expect(
      checkWeek({ meals: sameDay }, inp).shared.filter((v) => v.code === 'badLeftover'),
    ).toEqual([]);
  });

  it('personal excess and tag max rules, per day and per week', () => {
    const { inp, week } = validCase({
      recipes: [
        recipe('r-001', { tags: ['packable', 'pasta', 'fried'] }),
        recipe('r-002', {
          tags: ['pasta'],
          servings: 1,
          ingredients: [
            { key: 'a', foodId: 'f-fish', grams: 120 },
            { key: 'b', foodId: 'f-veg', grams: 150 },
          ],
        }),
        recipe('r-big', { ingredients: [{ key: 'a', foodId: 'f-rice', grams: 4000 }] }),
      ],
    });
    const r = checkWeek(
      { meals: set(week, '2027-01-10:lunch:shared:all', { recipeId: 'r-big' }) },
      inp,
    );
    expect(r.shared).toEqual([]);
    const mine = r.personal['m-a'] ?? [];
    expect(mine.filter((v) => v.code === 'excess')).toEqual([
      { code: 'excess', key: '2027-01-10:lunch:shared:all' },
    ]);
    // Pasta twice a day on six days (day 7 lunch is r-big): once per day.
    expect(mine.filter((v) => v.ruleId === 'massa-dia')).toHaveLength(6);
    expect(mine.find((v) => v.ruleId === 'massa-dia')).toEqual({
      code: 'ruleMax',
      key: D0,
      ruleId: 'massa-dia',
    });
    // Fried at lunch: over the weekly max of 1 from the second lunch on, reported once.
    expect(mine.filter((v) => v.ruleId === 'fritos-semana')).toEqual([
      { code: 'ruleMax', key: '2027-01-05:lunch:shared:all', ruleId: 'fritos-semana' },
    ]);
    expect(r.personal['m-b']).toBeUndefined();
  });
});
