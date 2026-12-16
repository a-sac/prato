import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  days,
  eater,
  eaterArb,
  input,
  PLAN,
  plannerInputArb,
  recipe,
  validCase,
} from '../../test/arbitraries/planner';
import type { CookingRhythm } from '../context/types';
import { daysBetween } from '../dates';
import { RECIPE_PROTEINS } from '../recipes/types';
import { mealCells } from './cells';
import { checkWeek } from './check';
import { generateWeek } from './generate';
import { acceptsOf, cooksForOf, leftoverPlan } from './leftovers';
import type { CheckedMeal, PlannedMeal, PlannerInput, WeekPlanDraft } from './types';

const run = (inp: PlannerInput): WeekPlanDraft => {
  const r = generateWeek(inp);
  if (!r.ok) throw new Error(`invalid input: ${JSON.stringify(r.issues)}`);
  return r.value;
};

const rhythmArb: fc.Arbitrary<CookingRhythm> = fc.record({
  kind: fc.constantFrom('everyMeal', 'cookOnceEatTwice', 'everyFewDays', 'batch' as const),
  batchDays: fc
    .uniqueArray(fc.integer({ min: 0, max: 6 }), { minLength: 1, maxLength: 3 })
    .map((d) => d as unknown as CookingRhythm['batchDays']),
  fridgeDays: fc.integer({ min: 1, max: 4 }),
  useFreezer: fc.boolean(),
});
const prefArb = fc.constantFrom(true, false, undefined);
const withPref = <E extends object>(e: E, pref: boolean | undefined) =>
  pref === undefined ? e : { ...e, acceptsLeftovers: pref };

/** 030's random inputs plus a rhythm with the freezer, leftover preferences and `freezes` tags. */
const randomArb: fc.Arbitrary<PlannerInput> = fc
  .record({
    inp: plannerInputArb,
    rhythm: rhythmArb,
    prefs: fc.tuple(prefArb, prefArb),
    freezes: fc.array(fc.boolean(), { minLength: 8, maxLength: 8 }),
  })
  .map(({ inp, rhythm, prefs, freezes }) => ({
    ...inp,
    household: { ...inp.household, rhythm },
    eaters: inp.eaters.map((e, i) => withPref(e, prefs[i])),
    recipes: inp.recipes.map((r, i) =>
      freezes[i] === true && !r.tags.includes('freezes')
        ? { ...r, tags: [...r.tags, 'freezes'] }
        : r,
    ),
  }));

/** Per eater: maybe a hard sensitivity, maybe a `smallOk` one with a weekly cap (S1). */
const sensArb = fc.record({
  hard: fc.constantFrom(null, 'milk', 'gluten', 'milk'),
  level: fc.constantFrom('allergy' as const, 'strict' as const),
  smallOk: fc.constantFrom(null, 'eggs', 'soy', 'eggs'),
  cap: fc.option(fc.integer({ min: 0, max: 7 }), { nil: null }),
});
type Sens = typeof sensArb extends fc.Arbitrary<infer T> ? T : never;
const sensOf = ({ hard, level, smallOk, cap }: Sens) => ({
  sensitivities: [
    ...(hard === null ? [] : [{ id: hard, level }]),
    ...(smallOk === null ? [] : [{ id: smallOk, level: 'smallOk' as const }]),
  ],
  smallOkWeeklyCap: cap,
});
/** What recipe `i` contains: the sensitivities above, so both hard and capped ones bite. */
const CONTAINS = [['milk'], ['eggs'], ['gluten', 'soy'], [], ['eggs', 'milk'], []] as const;

/** A rich pool with busy, no-time and lunch-box cells, so most weeks have leftovers. */
const richArb: fc.Arbitrary<PlannerInput> = fc
  .record({
    seed: fc.integer({ min: 0, max: 0xffffffff }),
    rhythm: rhythmArb,
    prefs: fc.tuple(prefArb, prefArb),
    known: fc.integer({ min: 10, max: 20 }),
    minutes: fc.array(fc.constantFrom(0, 15, 60, 60), { minLength: 14, maxLength: 14 }),
    lunchbox: fc.array(fc.constantFrom('none', 'm-a', 'm-b'), { minLength: 7, maxLength: 7 }),
    away: fc.array(fc.constantFrom('none', 'm-a', 'm-b', 'none'), { minLength: 14, maxLength: 14 }),
    rules: fc.boolean(),
    sens: fc.tuple(sensArb, sensArb),
  })
  .map(({ seed, rhythm, prefs, known, minutes, lunchbox, away, rules, sens }) => {
    const recipes = Array.from({ length: known + 3 }, (_, i) =>
      recipe(`r-${String(i).padStart(3, '0')}`, {
        known: i < known,
        protein: RECIPE_PROTEINS[i % RECIPE_PROTEINS.length] ?? 'none',
        totalMinutes: 5 + ((i * 7) % 40),
        tags: i % 3 === 0 ? ['packable', 'freezes'] : i % 3 === 1 ? ['packable'] : ['pasta'],
        contains: [...(CONTAINS[i % CONTAINS.length] ?? [])],
      }),
    );
    const diners = (k: number) => {
      const a = away[k];
      return a === 'm-a' ? ['m-b'] : a === 'm-b' ? ['m-a'] : ['m-a', 'm-b'];
    };
    return input({
      seed,
      household: { equipment: ['oven', 'microwave'], rhythm },
      recipes,
      eaters: [
        withPref(eater('m-a', { ...(rules ? { rules: PLAN } : {}), ...sensOf(sens[0]) }), prefs[0]),
        withPref(eater('m-b', sensOf(sens[1])), prefs[1]),
      ],
      days: days(['m-a', 'm-b'], (i) => {
        const box = lunchbox[i];
        const lunchDiners =
          box === 'none' || box === undefined ? diners(i) : diners(i).filter((x) => x !== box);
        return {
          lunch: {
            diners: lunchDiners,
            lunchboxes: box === 'none' || box === undefined ? [] : [box],
            minutes: lunchDiners.length > 0 ? (minutes[i] ?? 60) : 0,
          },
          dinner: { diners: diners(7 + i), minutes: minutes[7 + i] ?? 60 },
        };
      }),
    });
  });

const bothArb = fc.oneof(randomArb, richArb);

function leftoverLaws(d: WeekPlanDraft, inp: PlannerInput): void {
  const byKey = new Map(d.meals.map((m) => [m.key, m]));
  const recipes = new Map(inp.recipes.map((r) => [r.id, r]));
  const accepts = acceptsOf(inp.eaters);
  const { fridgeDays, useFreezer } = inp.household.rhythm;
  const per = new Map<string, number>();
  const order = (m: PlannedMeal) => `${m.date}:${m.meal === 'lunch' ? '0' : '1'}`;
  for (const m of d.meals) {
    if (m.minutes === 0 && m.kind !== 'lunchbox' && m.recipeId !== null)
      expect(m.leftoverOf).not.toBeNull(); // L4
    if (m.leftoverOf === null) continue;
    const root = byKey.get(m.leftoverOf);
    if (!root) throw new Error('missing root');
    // L2
    expect(root.leftoverOf).toBeNull();
    expect(m.recipeId).toBe(root.recipeId);
    expect(order(root) < order(m)).toBe(true);
    expect(m.eaters.every((id) => root.eaters.includes(id))).toBe(true);
    expect(root.kind).not.toBe('lunchbox');
    // L3
    expect(m.eaters.every(accepts)).toBe(true);
    const age = daysBetween(root.date, m.date);
    if (age > fridgeDays) {
      expect(useFreezer).toBe(true);
      expect(age).toBeLessThanOrEqual(7);
      expect(recipes.get(m.recipeId ?? '')?.tags).toContain('freezes');
    }
    per.set(root.key, (per.get(root.key) ?? 0) + 1);
    expect(m.cooksFor).toEqual([]);
    expect(m.why.at(-1)).toBe('leftover');
  }
  for (const n of per.values()) expect(n).toBeLessThanOrEqual(6);
  expect(d.meals.map((m) => m.cooksFor)).toEqual(cooksForOf(d.meals));
}

describe('leftover properties (032a)', () => {
  it('L1–L4: generated weeks pass checkWeek and every leftover keeps the laws', () => {
    let withLeftovers = 0;
    let sensitiveEater = 0;
    let smallOkServed = 0;
    fc.assert(
      fc.property(bothArb, (inp) => {
        const d = run(inp);
        expect(checkWeek(d, inp)).toEqual({ shared: [], personal: {} });
        leftoverLaws(d, inp);
        const leftovers = d.meals.filter((m) => m.leftoverOf !== null);
        if (leftovers.length > 0) withLeftovers += 1;
        // Coverage (S1): leftovers reach eaters whose sensitivities the pool's dishes contain.
        const byId = new Map(inp.eaters.map((e) => [e.memberId, e]));
        const contains = new Map(inp.recipes.map((r) => [r.id, r.contains]));
        const sensOfMeal = (m: PlannedMeal, level?: 'smallOk') =>
          m.eaters.some((id) =>
            (byId.get(id)?.sensitivities ?? []).some(
              (x) =>
                (level === undefined || x.level === level) &&
                (level === undefined
                  ? inp.recipes.some((r) => r.contains.includes(x.id))
                  : (contains.get(m.recipeId ?? '') ?? []).includes(x.id)),
            ),
          );
        if (leftovers.some((m) => sensOfMeal(m))) sensitiveEater += 1;
        if (leftovers.some((m) => sensOfMeal(m, 'smallOk'))) smallOkServed += 1;
      }),
      { seed: 3201, numRuns: 300 },
    );
    expect(withLeftovers).toBeGreaterThan(100);
    expect(sensitiveEater).toBeGreaterThan(60);
    expect(smallOkServed).toBeGreaterThan(8);
  }, 120_000);

  it('L5: leftoverPlan does not move with rules, sensitivities, blocked or excluded foods', () => {
    fc.assert(
      fc.property(bothArb, eaterArb('m-a'), eaterArb('m-b'), (inp, a, b) => {
        const swapped = inp.eaters.map((e) => {
          const o = e.memberId === 'm-a' ? a : b;
          return withPref(o, e.acceptsLeftovers);
        });
        const cells = mealCells(inp.days);
        expect(leftoverPlan(cells, inp.household.rhythm, acceptsOf(swapped))).toEqual(
          leftoverPlan(cells, inp.household.rhythm, acceptsOf(inp.eaters)),
        );
      }),
      { seed: 3202, numRuns: 200 },
    );
  });

  it('L6: same input, same week; recipe order does not matter', () => {
    fc.assert(
      fc.property(
        bothArb.chain((inp) =>
          fc
            .shuffledSubarray([...inp.recipes], { minLength: inp.recipes.length })
            .map((rs) => ({ inp, shuffled: { ...inp, recipes: rs } })),
        ),
        ({ inp, shuffled }) => {
          const d = run(inp);
          expect(run(inp)).toEqual(d);
          expect(run(shuffled)).toEqual(d);
        },
      ),
      { seed: 3203, numRuns: 200 },
    );
  }, 120_000);
});

describe('checkWeek leftover faults (032a L8)', () => {
  const D = (i: number) => `2027-01-${String(4 + i).padStart(2, '0')}:dinner:shared:all`;
  const L = (i: number) => `2027-01-${String(4 + i).padStart(2, '0')}:lunch:shared:all`;
  const D0 = D(0);
  const set = (w: CheckedMeal[], key: string, o: Partial<CheckedMeal>) =>
    w.map((m) => (m.key === key ? { ...m, ...o } : m));
  const noPlan = [eater('m-a'), eater('m-b')];

  it('age: badLeftover iff past the fridge days and not a freezer-eligible dish', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 6 }), rhythmArb, fc.boolean(), (k, rhythm, tagged) => {
        const { inp, week } = validCase({
          household: { equipment: ['oven'], rhythm },
          eaters: noPlan,
          recipes: [
            recipe('r-001'),
            recipe('r-002', { tags: tagged ? ['packable', 'freezes'] : ['packable'] }),
          ],
        });
        const bad = k > rhythm.fridgeDays && !(rhythm.useFreezer && tagged && k <= 7);
        expect(checkWeek({ meals: set(week, D(k), { leftoverOf: D0 }) }, inp)).toEqual({
          shared: bad ? [{ code: 'badLeftover', key: D(k) }] : [],
          personal: {},
        });
      }),
      { seed: 3204, numRuns: 200 },
    );
  });

  it('cap: only dependents after the 6th are refused', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 12 }), (n) => {
        const { inp, week } = validCase({
          household: {
            equipment: ['oven'],
            rhythm: { kind: 'batch', batchDays: [0], fridgeDays: 4, useFreezer: true },
          },
          eaters: noPlan,
          recipes: [recipe('r-001'), recipe('r-002', { tags: ['packable', 'freezes'] })],
        });
        const after = [1, 2, 3, 4, 5, 6].flatMap((i) => [L(i), D(i)]).slice(0, n);
        let meals = week;
        for (const k of after) meals = set(meals, k, { recipeId: 'r-002', leftoverOf: D0 });
        expect(checkWeek({ meals }, inp)).toEqual({
          shared: after.slice(6).map((key) => ({ code: 'badLeftover', key })),
          personal: {},
        });
      }),
      { seed: 3205, numRuns: 50 },
    );
  });

  it('eaters ⊆ root: a lunch box from a cook its eater did not share', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<readonly string[]>(['m-a'], ['m-b'], ['m-a', 'm-b']),
        (diners) => {
          const { inp, week } = validCase({
            eaters: noPlan,
            days: days(['m-a', 'm-b'], (i) =>
              i === 0
                ? { dinner: { diners } }
                : i === 1
                  ? { lunch: { diners: ['m-b'], lunchboxes: ['m-a'] } }
                  : {},
            ),
          });
          const src = mealCells(inp.days).find(
            (c) => c.date === '2027-01-04' && c.meal === 'dinner',
          );
          const box = '2027-01-05:lunch:lunchbox:m-a';
          const meals = set(week, box, { recipeId: 'r-002', leftoverOf: src?.key ?? '' });
          expect(checkWeek({ meals }, inp)).toEqual({
            shared: diners.includes('m-a') ? [] : [{ code: 'badLeftover', key: box }],
            personal: {},
          });
        },
      ),
    );
  });

  it('noLeftovers: personal for the decliner, plus notForEveryone on a shared cell', () => {
    fc.assert(
      fc.property(fc.constantFrom('m-a', 'm-b'), fc.integer({ min: 1, max: 2 }), (who, k) => {
        const { inp, week } = validCase({
          eaters: noPlan.map((e) => (e.memberId === who ? { ...e, acceptsLeftovers: false } : e)),
        });
        expect(checkWeek({ meals: set(week, D(k), { leftoverOf: D0 }) }, inp)).toEqual({
          shared: [{ code: 'notForEveryone', key: D(k) }],
          personal: { [who]: [{ code: 'noLeftovers', key: D(k) }] },
        });
      }),
    );
  });
});
