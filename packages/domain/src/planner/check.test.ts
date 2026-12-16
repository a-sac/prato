import { describe, expect, it } from 'vitest';
import { days, eater, PLAN, recipe, validCase } from '../../test/arbitraries/planner';
import { checkWeek, isWeekValid } from './check';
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

  it('flags an eater the planner does not know, failing closed', () => {
    const { inp, week } = validCase();
    expect(checkWeek({ meals: set(week, L0, { eaters: ['m-a', 'm-b', 'm-x'] }) }, inp)).toEqual({
      shared: [
        { code: 'wrongEaters', key: L0 },
        { code: 'unknownEater', key: L0 },
      ],
      personal: {},
    });
    // An input missing a diner's constraints never clears that diner's meals (N1).
    const { inp: full, week: all } = validCase();
    const r = checkWeek({ meals: all }, { ...full, eaters: full.eaters.slice(0, 1) });
    expect(r.shared).toHaveLength(14);
    expect(r.shared.every((v) => v.code === 'unknownEater')).toBe(true);
    expect(isWeekValid(r)).toBe(false);
  });

  it('B1: a hit on a one-person cell stays personal, with no shared trace', () => {
    const { inp, week } = validCase({
      days: days(['m-a', 'm-b'], (i) =>
        i === 0 ? { lunch: { diners: ['m-b'], lunchboxes: ['m-a'], cook: 'm-b' } } : {},
      ),
      recipes: [
        recipe('r-001', { contains: ['milk'] }),
        recipe('r-002', {
          servings: 1,
          ingredients: [
            { key: 'a', foodId: 'f-fish', grams: 120 },
            { key: 'b', foodId: 'f-veg', grams: 150 },
          ],
        }),
      ],
      eaters: [
        eater('m-a', { rules: PLAN, sensitivities: [{ id: 'milk', level: 'allergy' }] }),
        eater('m-b', { sensitivities: [{ id: 'milk', level: 'allergy' }] }),
      ],
    });
    const ind = '2027-01-04:lunch:individual:m-b';
    const box = '2027-01-04:lunch:lunchbox:m-a';
    const r = checkWeek({ meals: week }, inp);
    expect(r.shared.map((v) => v.key)).not.toContain(ind);
    expect(r.shared.map((v) => v.key)).not.toContain(box);
    expect(r.shared.every((v) => v.key.endsWith(':all'))).toBe(true);
    expect(r.personal['m-b']).toContainEqual({ code: 'sensitivity', key: ind });
    expect(r.personal['m-a']).toContainEqual({ code: 'sensitivity', key: box });
    expect(r.personal['m-a']).not.toContainEqual({ code: 'sensitivity', key: ind });
  });

  it('flags a dish served at a meal it is not for (wrongMeal)', () => {
    const { inp, week } = validCase({
      recipes: [
        recipe('r-001', { equipment: ['oven'] }),
        recipe('r-002', {
          meals: ['lunch'],
          servings: 1,
          ingredients: [
            { key: 'a', foodId: 'f-fish', grams: 120 },
            { key: 'b', foodId: 'f-veg', grams: 150 },
          ],
        }),
      ],
    });
    const r = checkWeek({ meals: week }, inp);
    expect(r.shared).toHaveLength(7);
    expect(r.shared).toContainEqual({ code: 'wrongMeal', key: D0 });
  });

  it('measures leftover chains from the first cook and rejects loops (S3)', () => {
    const { inp, week } = validCase();
    const D = (d: number) => `2027-01-${String(4 + d).padStart(2, '0')}:dinner:shared:all`;
    // D0 cooked; D1 ← D0; D2 ← D1 (2 days from D0: ok); D3 ← D2 (3 days > fridgeDays 2).
    let chain = week;
    for (let d = 1; d <= 3; d++) chain = set(chain, D(d), { leftoverOf: D(d - 1) });
    expect(checkWeek({ meals: chain }, inp).shared).toEqual([{ code: 'badLeftover', key: D(3) }]);
    // A loop has no fresh cook: every member of it is rejected.
    const loop = set(set(week, D(1), { leftoverOf: D(2) }), D(2), { leftoverOf: D(1) });
    expect(checkWeek({ meals: loop }, inp).shared).toEqual([
      { code: 'badLeftover', key: D(1) },
      { code: 'badLeftover', key: D(2) },
    ]);
  });

  it('excluded foods are personal and hard (ADR-035)', () => {
    const { inp, week } = validCase({
      eaters: [eater('m-a', { rules: PLAN }), eater('m-b', { excludedFoodIds: ['f-veg'] })],
    });
    const r = checkWeek({ meals: week }, inp);
    expect(r.shared).toHaveLength(7);
    expect(r.shared.every((v) => v.code === 'notForEveryone')).toBe(true);
    expect(r.personal['m-b']).toHaveLength(7);
    expect(r.personal['m-b']?.[0]).toEqual({ code: 'excluded', key: D0 });
  });

  it('caps smallOk dishes per week: default 2 until configured, lactose counts milk', () => {
    const milkDinner = recipe('r-002', {
      contains: ['milk'],
      servings: 1,
      ingredients: [
        { key: 'a', foodId: 'f-fish', grams: 120 },
        { key: 'b', foodId: 'f-veg', grams: 150 },
      ],
    });
    const run = (cap: number | null) => {
      const { inp, week } = validCase({
        recipes: [recipe('r-001', { equipment: ['oven'] }), milkDinner],
        eaters: [
          eater('m-a', { rules: PLAN }),
          eater('m-b', {
            sensitivities: [{ id: 'lactose', level: 'smallOk' }],
            smallOkWeeklyCap: cap,
          }),
        ],
      });
      return checkWeek({ meals: week }, inp);
    };
    const def = run(null);
    expect(def.shared).toEqual([]);
    expect(def.personal['m-b']).toEqual([
      { code: 'smallOkCap', key: '2027-01-06:dinner:shared:all' },
    ]);
    expect(run(7)).toEqual(empty);
    expect(run(0).personal['m-b']).toEqual([{ code: 'smallOkCap', key: D0 }]);
  });

  it('isWeekValid is true iff nothing is reported for anyone', () => {
    expect(isWeekValid(empty)).toBe(true);
    expect(isWeekValid({ shared: [], personal: { 'm-b': [] } })).toBe(true);
    expect(isWeekValid({ shared: [{ code: 'tooLong', key: L0 }], personal: {} })).toBe(false);
    expect(isWeekValid({ shared: [], personal: { 'm-b': [{ code: 'excess', key: L0 }] } })).toBe(
      false,
    );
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
    // A later source is never valid, even within the fridge days.
    expect(bad({ leftoverOf: D3 })).toEqual([{ code: 'badLeftover', key: D1 }]);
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

  it('032a: a leftover only reaches people who ate its root (eaters ⊆ root)', () => {
    const lone = days(['m-a', 'm-b'], (i) =>
      i === 0
        ? { dinner: { diners: ['m-b'] } }
        : i === 1
          ? { lunch: { diners: ['m-b'], lunchboxes: ['m-a'] } }
          : {},
    );
    const { inp, week } = validCase({ days: lone, eaters: [eater('m-a'), eater('m-b')] });
    const src = '2027-01-04:dinner:individual:m-b';
    const boxA = '2027-01-05:lunch:lunchbox:m-a';
    const meals = set(week, boxA, { recipeId: 'r-002', leftoverOf: src });
    expect(checkWeek({ meals }, inp).shared).toEqual([{ code: 'badLeftover', key: boxA }]);
  });

  it('032a: beyond the fridge days only a freezes dish with the freezer on, up to 7 days', () => {
    const D4 = '2027-01-08:dinner:shared:all';
    const rhythm = { kind: 'everyMeal', batchDays: [0], fridgeDays: 2, useFreezer: true } as const;
    const tagged = [recipe('r-001'), recipe('r-002', { tags: ['packable', 'freezes'] })];
    const meals = (w: CheckedMeal[]) => set(w, D4, { leftoverOf: D0 });
    const plain = validCase({ household: { equipment: ['oven'], rhythm } });
    expect(checkWeek({ meals: meals(plain.week) }, plain.inp).shared).toEqual([
      { code: 'badLeftover', key: D4 },
    ]);
    const noPlan = [eater('m-a'), eater('m-b')];
    const frozen = validCase({
      household: { equipment: ['oven'], rhythm },
      recipes: tagged,
      eaters: noPlan,
    });
    expect(checkWeek({ meals: meals(frozen.week) }, frozen.inp)).toEqual(empty);
    const off = validCase({
      household: { equipment: ['oven'], rhythm: { ...rhythm, useFreezer: false } },
      recipes: tagged,
      eaters: noPlan,
    });
    expect(checkWeek({ meals: meals(off.week) }, off.inp).shared).toEqual([
      { code: 'badLeftover', key: D4 },
    ]);
  });

  it('032a: a chain is judged by its root’s eaters, not the direct source’s', () => {
    // Monday dinner shared; Tuesday m-a's lunch box reheats it, then m-b alone reheats the box.
    const { inp, week } = validCase({
      days: days(['m-a', 'm-b'], (i) =>
        i === 1
          ? {
              lunch: { diners: ['m-b'], lunchboxes: ['m-a'] },
              dinner: { diners: ['m-b'], out: ['m-a'] },
            }
          : {},
      ),
      eaters: [eater('m-a'), eater('m-b')],
    });
    const boxA = '2027-01-05:lunch:lunchbox:m-a';
    const indB = '2027-01-05:dinner:individual:m-b';
    const meals = set(set(week, boxA, { recipeId: 'r-002', leftoverOf: D0 }), indB, {
      leftoverOf: boxA,
    });
    // m-b never ate the box itself, but ate its root: valid.
    expect(checkWeek({ meals }, inp)).toEqual(empty);
  });

  it('032a: a root’s 7th dependent is a badLeftover', () => {
    const rhythm = { kind: 'batch', batchDays: [0], fridgeDays: 4, useFreezer: true } as const;
    const { inp, week } = validCase({
      household: { equipment: ['oven'], rhythm },
      recipes: [recipe('r-001'), recipe('r-002', { tags: ['packable', 'freezes'] })],
      eaters: [eater('m-a'), eater('m-b')],
    });
    const D = (d: number) => `2027-01-${String(4 + d).padStart(2, '0')}:dinner:shared:all`;
    let meals = week;
    for (let d = 1; d <= 6; d++) meals = set(meals, D(d), { leftoverOf: D0 });
    expect(checkWeek({ meals }, inp)).toEqual(empty);
    const L1 = '2027-01-05:lunch:shared:all';
    meals = set(meals, L1, { recipeId: 'r-002', leftoverOf: D0 });
    expect(checkWeek({ meals }, inp).shared).toEqual([{ code: 'badLeftover', key: D(6) }]);
  });

  it('032a: noLeftovers is personal; on a shared cell notForEveryone too', () => {
    const lone = days(['m-a', 'm-b'], (i) =>
      i === 1 ? { lunch: { diners: ['m-a'], lunchboxes: ['m-b'] } } : {},
    );
    const { inp, week } = validCase({
      days: lone,
      eaters: [eater('m-a'), eater('m-b', { acceptsLeftovers: false })],
    });
    const D1 = '2027-01-05:dinner:shared:all';
    const boxB = '2027-01-05:lunch:lunchbox:m-b';
    expect(checkWeek({ meals: set(week, D1, { leftoverOf: D0 }) }, inp)).toEqual({
      shared: [{ code: 'notForEveryone', key: D1 }],
      personal: { 'm-b': [{ code: 'noLeftovers', key: D1 }] },
    });
    expect(
      checkWeek({ meals: set(week, boxB, { recipeId: 'r-002', leftoverOf: D0 }) }, inp),
    ).toEqual({ shared: [], personal: { 'm-b': [{ code: 'noLeftovers', key: boxB }] } });
    const yes = { ...inp, eaters: [eater('m-a'), eater('m-b')] };
    expect(checkWeek({ meals: set(week, D1, { leftoverOf: D0 }) }, yes)).toEqual(empty);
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
  describe('032a: per-eater rules apply to leftover cells too (S1)', () => {
    const D1 = '2027-01-05:dinner:shared:all';
    const dinner = (id: string, o: Parameters<typeof recipe>[1] = {}) =>
      recipe(id, {
        servings: 1,
        ingredients: [
          { key: 'a', foodId: 'f-fish', grams: 120 },
          { key: 'b', foodId: 'f-veg', grams: 150 },
        ],
        ...o,
      });
    /** Monday dinner cooks `id` fresh; Tuesday dinner reheats it. */
    const pair = (w: CheckedMeal[], id: string) =>
      set(set(w, D0, { recipeId: id }), D1, { recipeId: id, leftoverOf: D0 });
    const run = (extra: Parameters<typeof recipe>[1], eaters: Parameters<typeof validCase>[0]) => {
      const { inp, week } = validCase({
        recipes: [recipe('r-001', { equipment: ['oven'] }), dinner('r-002'), dinner('r-x', extra)],
        ...eaters,
      });
      return checkWeek({ meals: pair(week, 'r-x') }, inp);
    };
    const shared2 = [
      { code: 'notForEveryone', key: D0 },
      { code: 'notForEveryone', key: D1 },
    ];

    it('an allergen: sensitivity on the leftover and notForEveryone on its shared cell', () => {
      expect(run({ contains: ['milk'] }, {})).toEqual({
        shared: shared2,
        personal: {
          'm-b': [
            { code: 'sensitivity', key: D0 },
            { code: 'sensitivity', key: D1 },
          ],
        },
      });
    });

    it('an excluded food', () => {
      const chicken = {
        ingredients: [
          { key: 'a', foodId: 'f-chicken', grams: 100 },
          { key: 'b', foodId: 'f-veg', grams: 150 },
        ],
      };
      const eaters = [
        eater('m-a', { rules: PLAN }),
        eater('m-b', { excludedFoodIds: ['f-chicken'] }),
      ];
      expect(run(chicken, { eaters })).toEqual({
        shared: shared2,
        personal: {
          'm-b': [
            { code: 'excluded', key: D0 },
            { code: 'excluded', key: D1 },
          ],
        },
      });
    });

    it('a blocked dish', () => {
      const r = run(
        {},
        { eaters: [eater('m-a', { rules: PLAN }), eater('m-b', { blocked: ['r-x'] })] },
      );
      expect(r).toEqual({
        shared: shared2,
        personal: {
          'm-b': [
            { code: 'blocked', key: D0 },
            { code: 'blocked', key: D1 },
          ],
        },
      });
    });

    it('excess: a lunch reheated at dinner can exceed the dinner slot', () => {
      const { inp, week } = validCase({ eaters: [eater('m-a', { rules: PLAN }), eater('m-b')] });
      const meals = set(week, D0, { recipeId: 'r-001', leftoverOf: L0 });
      expect(checkWeek({ meals }, inp)).toEqual({
        shared: [],
        personal: { 'm-a': [{ code: 'excess', key: D0 }] },
      });
    });

    it('notPackable on a lunch-box leftover', () => {
      const { inp, week } = validCase({
        days: days(['m-a', 'm-b'], (i) =>
          i === 1 ? { lunch: { diners: ['m-b'], lunchboxes: ['m-a'] } } : {},
        ),
        recipes: [recipe('r-001', { equipment: ['oven'] }), dinner('r-002', { tags: [] })],
        eaters: [eater('m-a'), eater('m-b')],
      });
      const boxA = '2027-01-05:lunch:lunchbox:m-a';
      const meals = set(week, boxA, { recipeId: 'r-002', leftoverOf: D0 });
      expect(checkWeek({ meals }, inp)).toEqual({
        shared: [{ code: 'notPackable', key: boxA }],
        personal: {},
      });
    });

    it('the smallOk weekly cap counts the leftover', () => {
      const eaters = [
        eater('m-a', { rules: PLAN }),
        eater('m-b', { sensitivities: [{ id: 'lactose', level: 'smallOk' }], smallOkWeeklyCap: 1 }),
      ];
      expect(run({ contains: ['milk'] }, { eaters })).toEqual({
        shared: [],
        personal: { 'm-b': [{ code: 'smallOkCap', key: D1 }] },
      });
    });

    it('a tag max rule counts the leftover', () => {
      expect(run({ tags: ['packable', 'fried'] }, {})).toEqual({
        shared: [],
        personal: { 'm-a': [{ code: 'ruleMax', key: D1, ruleId: 'fritos-semana' }] },
      });
    });
  });
});
