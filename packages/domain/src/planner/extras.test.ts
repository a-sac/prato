import { describe, expect, it } from 'vitest';
import { days, eater, input, PLAN, recipe } from '../../test/arbitraries/planner';
import { addDays } from '../dates';
import { cellKey } from './cells';
import { checkWeek } from './check';
import { batchLife, EXTRA_TAG, extraBatches } from './extras';
import { generateWeek } from './generate';
import { checkAll } from './personal';
import type { CheckedMeal, PlannedExtra, PlannedMeal, PlannerInput, WeekPlanDraft } from './types';

const run = (inp: PlannerInput): WeekPlanDraft => {
  const r = generateWeek(inp);
  if (!r.ok) throw new Error(`invalid input: ${JSON.stringify(r.issues)}`);
  return r.value;
};
const shared = (i: number, meal: 'lunch' | 'dinner') =>
  cellKey(addDays('2027-01-04', i), meal, 'shared', null);

/** Mains that never collide on protein, plus a soup (6 servings) and a dessert (4 servings). */
const mains = Array.from({ length: 14 }, (_, i) =>
  recipe(`r-${String(i).padStart(3, '0')}`, {
    protein: i % 2 === 0 ? 'none' : 'legumes',
    tags: ['packable'],
  }),
);
const soup = recipe('s-soup', {
  tags: ['soup', 'freezes'],
  protein: 'none',
  servings: 6,
  ingredients: [{ key: 'a', foodId: 'f-veg', grams: 600 }],
});
const dessert = recipe('d-cake', {
  tags: ['dessert'],
  protein: 'none',
  servings: 4,
  ingredients: [{ key: 'a', foodId: 'f-apple', grams: 400 }],
});

const noPlans = (o: Partial<PlannerInput> = {}) =>
  input({
    eaters: [eater('m-a'), eater('m-b')],
    recipes: [...mains, soup, dessert],
    extras: { starter: true, dessert: true },
    // The household prefers every main to the soup, so the soup is never a main here.
    affinity: Object.fromEntries(mains.map((r) => [r.id, 1])),
    ...o,
  });

const extraOf = (m: PlannedMeal | undefined, role: 'starter' | 'dessert') =>
  m?.extras?.find((x) => x.role === role);

describe('extras off (032f AC11)', () => {
  it('absent or both off: no meal has an extras key and the output is unchanged', () => {
    const { extras, ...base } = noPlans();
    expect(extras).toBeDefined();
    const off = noPlans({ extras: { starter: false, dessert: false } });
    const a = run(base);
    expect(a.meals.some((m) => 'extras' in m)).toBe(false);
    expect(JSON.stringify(run(off))).toBe(JSON.stringify(a));
  });
});

describe('soup and dessert batches (032f AC11)', () => {
  it('a 6-serving soup for two covers three meals, then a new batch starts', () => {
    const w = run(noPlans({ extras: { starter: true, dessert: false } }));
    const byKey = new Map(w.meals.map((m) => [m.key, m]));
    expect(extraOf(byKey.get(shared(0, 'lunch')), 'starter')).toEqual({
      role: 'starter',
      recipeId: 's-soup',
      leftoverOf: null,
    });
    for (const k of [shared(0, 'dinner'), shared(1, 'lunch')])
      expect(extraOf(byKey.get(k), 'starter')).toEqual({
        role: 'starter',
        recipeId: 's-soup',
        leftoverOf: shared(0, 'lunch'),
      });
    expect(extraOf(byKey.get(shared(1, 'dinner')), 'starter')?.leftoverOf).toBeNull();
    expect(w.meals.every((m) => extraOf(m, 'dessert') === undefined)).toBe(true);
    expect(checkWeek(w, noPlans()).shared).toEqual([]);
  });

  it('servings are counted down to zero, never below', () => {
    const inp = noPlans();
    const w = run(inp);
    const servings = new Map(inp.recipes.map((r) => [r.id, r.servings]));
    const batches = extraBatches(w.meals, (id) => servings.get(id), 'm-a');
    expect(batches.length).toBeGreaterThan(0);
    for (const b of batches) expect(b.left).toBeGreaterThanOrEqual(0);
    expect(batches[0]).toEqual({
      key: shared(0, 'lunch'),
      role: 'starter',
      recipeId: 's-soup',
      servings: 6,
      left: 0,
    });
  });

  it('avoid tags are soft: a member avoiding soup gets no soup unless the household likes it', () => {
    const starter = { starter: true, dessert: false };
    const avoids = [eater('m-a'), eater('m-b', { avoidTags: ['soup'] })];
    const plain = noPlans({ eaters: avoids, extras: starter });
    const w = run(plain);
    expect(w.meals.some((m) => extraOf(m, 'starter'))).toBe(false);
    expect(checkWeek(w, plain).shared).toEqual([]);
    // Without the avoid tag the same week has soup.
    expect(run(noPlans({ extras: starter })).meals.some((m) => extraOf(m, 'starter'))).toBe(true);
    // A soup the household rates highly still comes (a preference, not a hard filter).
    const liked = noPlans({
      eaters: avoids,
      extras: starter,
      affinity: { ...Object.fromEntries(mains.map((r) => [r.id, 1])), [soup.id]: 1 },
    });
    const v = run(liked);
    expect(v.meals.some((m) => extraOf(m, 'starter')?.recipeId === soup.id)).toBe(true);
    expect(checkWeek(v, liked).shared).toEqual([]);
  });

  it('a lone meal is judged on its eater’s avoid tags only', () => {
    const starter = { starter: true, dessert: false };
    // Every meal is m-a's alone: m-b avoiding soup changes nothing.
    const alone = (avoid: readonly string[]) =>
      noPlans({
        eaters: [eater('m-a'), eater('m-b', { avoidTags: avoid })],
        days: days(['m-a', 'm-b'], () => ({
          lunch: { diners: ['m-a'] },
          dinner: { diners: ['m-a'] },
        })),
        extras: starter,
      });
    const a = run(alone([]));
    expect(a.meals.some((m) => extraOf(m, 'starter'))).toBe(true);
    expect(JSON.stringify(run(alone(['soup'])).meals)).toBe(JSON.stringify(a.meals));
  });

  it('stays within the fridge days', () => {
    // One eater: the 6-serving soup could cover six meals, but fridge days 1 end it on Tuesday.
    const inp = noPlans({
      eaters: [eater('m-a')],
      days: days(['m-a']),
      household: {
        equipment: ['oven', 'microwave'],
        rhythm: { kind: 'everyMeal', batchDays: [0], fridgeDays: 1, useFreezer: false },
      },
      extras: { starter: true, dessert: false },
    });
    const w = run(inp);
    const roots = w.meals.filter((m) => extraOf(m, 'starter')?.leftoverOf === null);
    expect(roots[0]?.date).toBe('2027-01-04');
    expect(roots[1]?.date).toBe('2027-01-06');
    expect(checkWeek(w, inp).shared).toEqual([]);
  });

  it('only known recipes with the role tag, never the main itself', () => {
    const inp = noPlans({ recipes: [...mains, { ...soup, known: false }, dessert] });
    const w = run(inp);
    expect(w.meals.every((m) => extraOf(m, 'starter') === undefined)).toBe(true);
    expect(w.meals.some((m) => extraOf(m, 'dessert')?.recipeId === 'd-cake')).toBe(true);
    for (const m of w.meals) {
      for (const x of m.extras ?? []) expect(x.recipeId).not.toBe(m.recipeId);
      // A dessert is never the main dish.
      expect(m.recipeId).not.toBe('d-cake');
    }
    expect(EXTRA_TAG).toEqual({ starter: 'soup', dessert: 'dessert' });
  });

  it('no extras on lunch boxes', () => {
    const inp = noPlans({
      days: days(['m-a', 'm-b'], () => ({ lunch: { diners: ['m-b'], lunchboxes: ['m-a'] } })),
    });
    const w = run(inp);
    expect(w.meals.filter((m) => m.kind === 'lunchbox').every((m) => !m.extras)).toBe(true);
    expect(w.meals.some((m) => m.extras !== undefined)).toBe(true);
  });

  it('a decliner gets the cook-day soup but never a reheated one', () => {
    const inp = noPlans({ eaters: [eater('m-a'), eater('m-b', { acceptsLeftovers: false })] });
    const w = run(inp);
    for (const m of w.meals)
      for (const x of m.extras ?? []) if (m.eaters.includes('m-b')) expect(x.leftoverOf).toBeNull();
    expect(checkWeek(w, inp)).toEqual({ shared: [], personal: {} });
  });

  it('safety 3: an extra that would push a plan eater past the band is left out', () => {
    // A soup heavy in cereal: no scale of a lunch fits with it for m-a's plan.
    const heavy = recipe('s-heavy', {
      tags: ['soup'],
      protein: 'none',
      servings: 6,
      // 4 cereal portions a serving: past m-a's lunch band (2) and dinner band (none listed).
      ingredients: [{ key: 'a', foodId: 'f-rice', grams: 2400 }],
    });
    const inp = noPlans({
      eaters: [eater('m-a', { rules: PLAN }), eater('m-b')],
      recipes: [...mains, heavy],
      extras: { starter: true, dessert: false },
    });
    const w = run(inp);
    // Every meal is shared with m-a, so none gets it (the next case shows a light soup does).
    expect(w.meals.every((m) => extraOf(m, 'starter') === undefined)).toBe(true);
    // Without m-a's plan the same soup is served.
    const free = run({ ...inp, eaters: [eater('m-a'), eater('m-b')] });
    expect(free.meals.some((m) => extraOf(m, 'starter')?.recipeId === 's-heavy')).toBe(true);
    expect(checkAll(w, personalOf(w), inp)).toEqual({ shared: [], personal: {} });
  });

  it('a plan eater’s serving is sized with the extras (scale fits main × scale + extras)', () => {
    const inp = noPlans({ eaters: [eater('m-a', { rules: PLAN }), eater('m-b')] });
    const w = run(inp);
    expect(w.meals.some((m) => m.extras !== undefined)).toBe(true);
    expect(checkAll(w, personalOf(w), inp)).toEqual({ shared: [], personal: {} });
  });
});

const personalOf = (w: WeekPlanDraft) =>
  Object.fromEntries(Object.entries(w.personal).map(([id, p]) => [id, p.meals]));

describe('checkWeek judges extras (032f AC11)', () => {
  const inp = noPlans();
  const w = run(inp);
  const root = w.meals.find((m) => extraOf(m, 'starter')?.leftoverOf === null);
  const dep = w.meals.find((m) => typeof extraOf(m, 'starter')?.leftoverOf === 'string');
  if (!root || !dep) throw new Error('expected a soup batch');
  const patch = (key: string, f: (m: CheckedMeal) => CheckedMeal): CheckedMeal[] =>
    w.meals.map((m) => (m.key === key ? f(m) : m));
  const codes = (meals: CheckedMeal[], i = inp) =>
    checkWeek({ meals }, i).shared.map((v) => v.code);

  it('a repeated role, a wrong tag or an extra on an unfilled cell is badExtra', () => {
    const extra = { role: 'starter' as const, recipeId: 's-soup', leftoverOf: null };
    expect(codes(patch(root.key, (m) => ({ ...m, extras: [extra, extra] })))).toContain('badExtra');
    expect(
      codes(patch(root.key, (m) => ({ ...m, extras: [{ ...extra, recipeId: 'd-cake' }] }))),
    ).toContain('badExtra');
    expect(codes(patch(root.key, (m) => ({ ...m, recipeId: null, extras: [extra] })))).toContain(
      'badExtra',
    );
  });

  it('a dessert as a main, or an extra equal to its own main, is badExtra', () => {
    expect(codes(patch(root.key, (m) => ({ ...m, recipeId: 'd-cake', extras: [] })))).toContain(
      'badExtra',
    );
    expect(
      codes(
        patch(root.key, (m) => ({
          ...m,
          recipeId: 's-soup',
          extras: [{ role: 'starter', recipeId: 's-soup', leftoverOf: null }],
        })),
      ),
    ).toContain('badExtra');
  });

  it('malformed extras are badExtra in checkAll, never a throw (fail closed)', () => {
    const p = personalOf(w);
    for (const bad of [[null], 'x', ['x'], [7]] as const) {
      const meals = patch(root.key, (m) => ({ ...m, extras: bad as unknown as PlannedExtra[] }));
      const c = checkAll({ meals }, p, inp);
      expect(c.shared).toContainEqual({ code: 'badExtra', key: root.key });
    }
  });

  it('an unknown recipe, and a reheated extra with no matching cook, are refused', () => {
    expect(
      codes(
        patch(dep.key, (m) => ({
          ...m,
          extras: [{ role: 'starter', recipeId: 'nope', leftoverOf: root.key }],
        })),
      ),
    ).toContain('unknownRecipe');
    const other = w.meals.find((m) => m.key !== root.key && m.key !== dep.key && !m.extras);
    expect(
      codes(
        patch(dep.key, (m) => ({
          ...m,
          extras: [{ role: 'starter', recipeId: 's-soup', leftoverOf: other?.key ?? 'x' }],
        })),
      ),
    ).toContain('badLeftover');
  });

  it('a batch served beyond its servings is badExtra', () => {
    const later = w.meals.filter((m) => m.kind !== 'lunchbox' && m.date <= addDays(root.date, 1));
    const meals = w.meals.map((m) =>
      later.some((l) => l.key === m.key) && m.key !== root.key
        ? { ...m, extras: [{ role: 'starter' as const, recipeId: 's-soup', leftoverOf: root.key }] }
        : m,
    );
    expect(codes(meals)).toContain('badExtra');
  });

  it('a fresh extra needs cooking time', () => {
    const i = noPlans({
      days: days(['m-a', 'm-b'], (d) => (d === 0 ? { dinner: { minutes: 0 } } : {})),
    });
    const meals = w.meals.map((m) =>
      m.key === shared(0, 'dinner')
        ? { ...m, extras: [{ role: 'starter' as const, recipeId: 's-soup', leftoverOf: null }] }
        : m,
    );
    expect(codes(meals, i)).toContain('tooLong');
  });

  it('a reheated extra to a decliner is noLeftovers, and notForEveryone on a shared cell', () => {
    const i = noPlans({ eaters: [eater('m-a'), eater('m-b', { acceptsLeftovers: false })] });
    const c = checkWeek(w, i);
    expect(c.personal['m-b']?.map((v) => v.code)).toContain('noLeftovers');
    expect(c.shared.map((v) => v.code)).toContain('notForEveryone');
  });

  it('an allergen in an extra is personal (and notForEveryone on a shared cell)', () => {
    const i = noPlans({
      recipes: [...mains, { ...soup, contains: ['celery'] }, dessert],
      eaters: [eater('m-a'), eater('m-b', { sensitivities: [{ id: 'celery', level: 'allergy' }] })],
    });
    const c = checkWeek(w, i);
    expect(c.personal['m-b']?.map((v) => v.code)).toContain('sensitivity');
    expect(c.shared.map((v) => v.code)).toContain('notForEveryone');
  });

  it('beyond the fridge days a reheated extra is badLeftover', () => {
    const late = w.meals.find((m) => m.kind === 'shared' && m.date === addDays(root.date, 3));
    if (!late) throw new Error('expected a later meal');
    const meals = patch(late.key, (m) => ({
      ...m,
      extras: [{ role: 'starter', recipeId: 's-soup', leftoverOf: root.key }],
    }));
    expect(codes(meals)).toContain('badLeftover');
  });
});

describe('batchLife and extraBatches (032f)', () => {
  it('batchLife counts one serving per eater on every later home meal the cook’s eaters cover', () => {
    const ab = { eaters: ['m-a', 'm-b'] };
    const meals = [
      ab,
      { eaters: ['m-a'] },
      { kind: 'lunchbox', eaters: ['m-b'] },
      { eaters: ['m-a', 'm-b', 'm-c'] },
      ab,
    ];
    expect(batchLife(meals, 0, 0, 6)).toEqual({ left: 4, deps: 0 });
    // The lunch box and the meal with someone who missed the cook hold nothing.
    expect(batchLife(meals, 0, 4, 6)).toEqual({ left: 1, deps: 2 });
    expect(batchLife(meals, 9, 9, 6)).toEqual({ left: 6, deps: 0 });
  });

  it('a batch whose recipe is unknown is skipped; dependents count against their root', () => {
    const m = (key: string, extras: readonly PlannedExtra[]) => ({
      key,
      eaters: ['m-a', 'm-b'],
      extras,
    });
    const batches = extraBatches(
      [
        m('a', [{ role: 'dessert', recipeId: 'd', leftoverOf: null }]),
        m('b', [{ role: 'dessert', recipeId: 'd', leftoverOf: 'a' }]),
        m('c', [{ role: 'starter', recipeId: 'zz', leftoverOf: null }]),
      ],
      (id) => (id === 'd' ? 5 : undefined),
      'm-a',
    );
    expect(batches).toEqual([{ key: 'a', role: 'dessert', recipeId: 'd', servings: 5, left: 1 }]);
  });
});

describe('viewer-scoped batch counts (032f review, ADR-094)', () => {
  // A shared cook and a shared reheat, then the other member's lone meal, which may or may not
  // take the extra (their leftovers preference, plan fit or caps: private data).
  const week = (lone: string, took: boolean) => [
    {
      key: 'a',
      kind: 'shared',
      eaters: ['m-a', 'm-b'],
      extras: [{ role: 'starter' as const, recipeId: 's', leftoverOf: null }],
    },
    {
      key: 'b',
      kind: 'shared',
      eaters: ['m-a', 'm-b'],
      extras: [{ role: 'starter' as const, recipeId: 's', leftoverOf: 'a' }],
    },
    {
      key: 'c',
      kind: 'individual',
      eaters: [lone],
      ...(took ? { extras: [{ role: 'starter' as const, recipeId: 's', leftoverOf: 'a' }] } : {}),
    },
  ];
  const servingsOf = (id: string) => (id === 's' ? 6 : undefined);

  for (const [viewer, lone] of [
    ['m-a', 'm-b'],
    ['m-b', 'm-a'],
  ] as const)
    it(`${viewer}'s counts never depend on whether ${lone}'s lone meal took the extra`, () => {
      const took = JSON.stringify(extraBatches(week(lone, true), servingsOf, viewer));
      const not = JSON.stringify(extraBatches(week(lone, false), servingsOf, viewer));
      expect(took).toBe(not);
      expect(extraBatches(week(lone, true), servingsOf, viewer)[0]?.left).toBe(2);
      // The member who ate the lone meal sees it.
      expect(extraBatches(week(lone, true), servingsOf, lone)[0]?.left).toBe(1);
      expect(extraBatches(week(lone, false), servingsOf, lone)[0]?.left).toBe(2);
      // A batch cooked on the other member's lone meal is not the viewer's to see.
      const own = [
        {
          key: 'x',
          kind: 'individual',
          eaters: [lone],
          extras: [{ role: 'dessert' as const, recipeId: 's', leftoverOf: null }],
        },
      ];
      expect(extraBatches(own, servingsOf, viewer)).toEqual([]);
      expect(extraBatches(own, servingsOf, lone)).toHaveLength(1);
    });
});

describe('capped extras on shared meals (032f review, ADR-094)', () => {
  // m-a lunches alone, dinners are shared. A soy dessert counts against m-a's smallOk cap.
  const soyCake = recipe('d-soy', {
    tags: ['dessert'],
    protein: 'none',
    servings: 6,
    contains: ['soy'],
    ingredients: [{ key: 'a', foodId: 'f-apple', grams: 600 }],
  });
  const dinners = Array.from({ length: 7 }, (_, i) =>
    recipe(`d-${String(i)}`, { meals: ['dinner'], protein: i % 2 === 0 ? 'none' : 'legumes' }),
  );
  const lunches = Array.from({ length: 7 }, (_, i) =>
    recipe(`l-${String(i)}`, { meals: ['lunch'], protein: i % 2 === 0 ? 'none' : 'legumes' }),
  );
  const soyLunch = recipe('l-soy', { meals: ['lunch'], protein: 'none', contains: ['soy'] });
  const split = (blocked: readonly string[]) =>
    noPlans({
      recipes: [...dinners, ...lunches, soyLunch, dessert, soyCake],
      extras: { starter: false, dessert: true },
      affinity: {},
      eaters: [
        eater('m-a', {
          sensitivities: [{ id: 'soy', level: 'smallOk' }],
          smallOkWeeklyCap: 2,
          blocked,
        }),
        eater('m-b'),
      ],
      days: days(['m-a', 'm-b'], () => ({ lunch: { diners: ['m-a'] } })),
    });

  it('what m-a’s hidden lunches hold never changes what a shared dinner gets', () => {
    // The twin only blocks dishes that only m-a's own lunches can hold, so m-a's lunches turn to
    // the soy dish (or stay unfilled).
    const base = split([]);
    const twin = split(lunches.map((r) => r.id));
    const [a, b] = [run(base), run(twin)];
    const mbEats = (w: WeekPlanDraft) =>
      JSON.stringify(w.meals.filter((m) => m.eaters.includes('m-b')));
    expect(a.meals.some((m) => m.recipeId === 'l-soy')).toBe(false);
    expect(b.meals.some((m) => m.recipeId === 'l-soy')).toBe(true);
    expect(mbEats(b)).toBe(mbEats(a));
    for (const w of [a, b]) {
      // A capped extra never reaches a meal shared with someone who also eats elsewhere.
      for (const m of w.meals)
        if (m.eaters.length > 1)
          expect(m.extras?.some((x) => x.recipeId === 'd-soy')).not.toBe(true);
      expect(w.meals.some((m) => m.extras?.some((x) => x.role === 'dessert'))).toBe(true);
    }
    expect(checkWeek(a, base)).toEqual({ shared: [], personal: {} });
    expect(checkWeek(b, twin)).toEqual({ shared: [], personal: {} });
  });

  it('when every meal is shared the cap is counted and a capped extra can still be served', () => {
    const inp = noPlans({
      recipes: [...mains, soyCake],
      extras: { starter: false, dessert: true },
      eaters: [
        eater('m-a', { sensitivities: [{ id: 'soy', level: 'smallOk' }], smallOkWeeklyCap: 2 }),
        eater('m-b'),
      ],
    });
    const w = run(inp);
    const served = w.meals.filter((m) => m.extras?.some((x) => x.recipeId === 'd-soy'));
    expect(served.length).toBe(2);
    expect(checkWeek(w, inp)).toEqual({ shared: [], personal: {} });
  });
});
