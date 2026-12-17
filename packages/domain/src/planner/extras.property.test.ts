import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { days, eater, input, PLAN, plannerInputArb, recipe } from '../../test/arbitraries/planner';
import type { CookingRhythm } from '../context/types';
import { RECIPE_PROTEINS } from '../recipes/types';
import { PREF_SCALES } from '../servings/bounds';
import { FIT_EPSILON } from './bounds';
import { checkWeek } from './check';
import { needsFor, prepareEaters } from './eligible';
import { extraBatches } from './extras';
import { exceeds } from './fit';
import { generateWeek } from './generate';
import { portionsWith } from './needs';
import { checkAll } from './personal';
import type { Eater, PlannedMeal, PlannerInput, WeekPlanDraft } from './types';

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
const CONTAINS = [['milk'], ['eggs'], [], ['gluten'], []] as const;
const EXTRA_FOODS = ['f-veg', 'f-apple', 'f-rice', 'f-beans', 'f-cheese', 'f-fish'] as const;

/** Busy, no-time and lunch-box weeks with plans, preferences, portions and soup/dessert pools. */
const extrasArb: fc.Arbitrary<PlannerInput> = fc
  .record({
    seed: fc.integer({ min: 0, max: 0xffffffff }),
    rhythm: rhythmArb,
    prefs: fc.tuple(prefArb, prefArb),
    portion: fc.option(fc.constantFrom(...PREF_SCALES), { nil: undefined }),
    rules: fc.tuple(fc.boolean(), fc.boolean()),
    minutes: fc.array(fc.constantFrom(0, 15, 60, 60), { minLength: 14, maxLength: 14 }),
    lunchbox: fc.array(fc.constantFrom('none', 'm-a', 'm-b'), { minLength: 7, maxLength: 7 }),
    away: fc.array(fc.constantFrom('none', 'm-a', 'm-b', 'none'), { minLength: 14, maxLength: 14 }),
    extras: fc.record({ starter: fc.boolean(), dessert: fc.boolean() }),
    pool: fc.array(
      fc.record({
        role: fc.constantFrom('soup', 'dessert'),
        servings: fc.integer({ min: 1, max: 10 }),
        food: fc.constantFrom(...EXTRA_FOODS),
        grams: fc.integer({ min: 50, max: 500 }),
        freezes: fc.boolean(),
        minutes: fc.constantFrom(10, 30, 90),
        contains: fc.constantFrom(...CONTAINS),
        known: fc.constantFrom(true, true, false),
        smallOk: fc.boolean(),
      }),
      { minLength: 1, maxLength: 5 },
    ),
    cap: fc.option(fc.integer({ min: 0, max: 5 }), { nil: null }),
  })
  .map(({ seed, rhythm, prefs, portion, rules, minutes, lunchbox, away, extras, pool, cap }) => {
    const mains = Array.from({ length: 14 }, (_, i) =>
      recipe(`r-${String(i).padStart(3, '0')}`, {
        protein: RECIPE_PROTEINS[i % RECIPE_PROTEINS.length] ?? 'none',
        totalMinutes: 5 + ((i * 7) % 40),
        tags: i % 3 === 0 ? ['packable', 'freezes'] : i % 3 === 1 ? ['packable'] : ['pasta'],
        contains: i % 4 === 0 ? ['eggs'] : [],
      }),
    );
    const extraRecipes = pool.map((x, i) =>
      recipe(`x-${String(i)}`, {
        known: x.known,
        protein: 'none',
        servings: x.servings,
        totalMinutes: x.minutes,
        tags: [x.role, ...(x.freezes ? ['freezes'] : []), ...(i % 2 === 0 ? ['pasta'] : [])],
        contains: [...x.contains, ...(x.smallOk ? (['soy'] as const) : [])],
        ingredients: [{ key: 'a', foodId: x.food, grams: x.grams * x.servings }],
      }),
    );
    const diners = (k: number) => {
      const a = away[k];
      return a === 'm-a' ? ['m-b'] : a === 'm-b' ? ['m-a'] : ['m-a', 'm-b'];
    };
    const pref = (e: ReturnType<typeof eater>, p: boolean | undefined) =>
      p === undefined ? e : { ...e, acceptsLeftovers: p };
    return input({
      seed,
      household: { equipment: ['oven', 'microwave'], rhythm },
      recipes: [...mains, ...extraRecipes],
      extras,
      eaters: [
        pref(
          eater('m-a', {
            ...(rules[0] ? { rules: PLAN } : {}),
            sensitivities: [{ id: 'soy', level: 'smallOk' }],
            smallOkWeeklyCap: cap,
          }),
          prefs[0],
        ),
        pref(
          eater('m-b', {
            ...(rules[1] ? { rules: PLAN } : {}),
            sensitivities: [{ id: 'gluten', level: 'allergy' }],
            ...(portion === undefined ? {} : { usualPortion: portion }),
          }),
          prefs[1],
        ),
      ],
      days: days(['m-a', 'm-b'], (i) => {
        const box = lunchbox[i];
        const lunchDiners = diners(2 * i).filter((d) => d !== box);
        return {
          lunch: {
            diners: lunchDiners,
            lunchboxes: box === 'none' || box === undefined ? [] : [box],
            minutes: lunchDiners.length > 0 ? (minutes[2 * i] ?? 60) : 0,
          },
          dinner: { diners: diners(2 * i + 1), minutes: minutes[2 * i + 1] ?? 60 },
        };
      }),
    });
  });

const personalOf = (w: WeekPlanDraft) =>
  Object.fromEntries(Object.entries(w.personal).map(([id, p]) => [id, p.meals]));

describe('extras properties (032f, ≥ 200 runs)', () => {
  it('E1 checkAll(generateWeek(i)) is empty', () => {
    fc.assert(
      fc.property(extrasArb, (inp) => {
        const w = run(inp);
        expect(checkAll(w, personalOf(w), inp)).toEqual({ shared: [], personal: {} });
      }),
      { numRuns: 200 },
    );
  });

  it('E2 batch servings never go below zero; at most one extra per role on a home meal', () => {
    fc.assert(
      fc.property(extrasArb, (inp) => {
        const w = run(inp);
        const servings = new Map(inp.recipes.map((r) => [r.id, r.servings]));
        const batches = extraBatches(w.meals, (id) => servings.get(id));
        for (const b of batches) expect(b.left).toBeGreaterThanOrEqual(-FIT_EPSILON);
        for (const m of w.meals) {
          const roles = (m.extras ?? []).map((x) => x.role);
          expect(new Set(roles).size).toBe(roles.length);
          if (m.extras) {
            expect(m.extras.length).toBeGreaterThan(0);
            expect(m.kind).not.toBe('lunchbox');
            expect(m.recipeId).not.toBeNull();
          }
          if (!inp.extras?.starter) expect(roles).not.toContain('starter');
          if (!inp.extras?.dessert) expect(roles).not.toContain('dessert');
        }
      }),
      { numRuns: 200 },
    );
  });

  const MEMBERS = ['m-a', 'm-b'] as const;
  const recipeIdsOf = (inp: PlannerInput) => inp.recipes.map((r) => r.id);
  /** A rating for every recipe, so the twin really moves the member's own picks. */
  const tasteArb = (inp: PlannerInput) =>
    fc
      .array(fc.constantFrom(0, 0.5, 1), {
        minLength: inp.recipes.length,
        maxLength: inp.recipes.length,
      })
      .map((v) => Object.fromEntries(recipeIdsOf(inp).map((id, i) => [id, v[i] ?? 0])));
  const withEater = (inp: PlannerInput, id: string, o: Partial<Eater>): PlannerInput => ({
    ...inp,
    eaters: inp.eaters.map((e) => (e.memberId === id ? { ...e, ...o } : e)),
  });
  const other = (who: string) => (who === 'm-a' ? 'm-b' : 'm-a');

  it('E7 twin runs: one member’s private data reaches the other’s own cells only through shared cells', () => {
    // A member's leftovers preference, smallOk cap, plan, own ratings and sensitivities act on
    // their hidden lone meals too; when every shared cell and the other member's own mains come
    // out the same, the other member's lone cells must be byte-identical (ADR-094). Both ways.
    let compared = 0;
    fc.assert(
      fc.property(
        extrasArb.chain((inp) =>
          fc.record({
            inp: fc.constant(inp),
            who: fc.constantFrom(...MEMBERS),
            o: fc.record(
              {
                acceptsLeftovers: fc.boolean(),
                smallOkWeeklyCap: fc.option(fc.integer({ min: 0, max: 3 }), { nil: null }),
                rules: fc.constantFrom(PLAN, null),
                affinity: tasteArb(inp),
                sensitivities: fc.constantFrom(
                  [],
                  [{ id: 'soy', level: 'smallOk' }],
                  [{ id: 'milk', level: 'allergy' }],
                  [
                    { id: 'soy', level: 'smallOk' },
                    { id: 'eggs', level: 'strict' },
                  ],
                ),
              },
              { requiredKeys: [] },
            ),
          }),
        ),
        ({ inp, who, o }) => {
          const twin = withEater(inp, who, o);
          const [a, b] = [run(inp), run(twin)];
          const of = (w: WeekPlanDraft, f: (eaters: readonly string[]) => boolean) =>
            w.meals.filter((m) => f(m.eaters));
          const sharedCells = (e: readonly string[]) => e.length > 1;
          const alone = (e: readonly string[]) => e.length === 1 && e[0] === other(who);
          const mainsOnly = (ms: readonly PlannedMeal[]) =>
            JSON.stringify(ms.map((m) => ({ ...m, extras: undefined })));
          // The mains are the main planner's (028e, 032a); this property isolates the extras.
          if (JSON.stringify(of(a, sharedCells)) !== JSON.stringify(of(b, sharedCells))) return;
          if (mainsOnly(of(a, alone)) !== mainsOnly(of(b, alone))) return;
          compared += 1;
          expect(JSON.stringify(of(b, alone))).toBe(JSON.stringify(of(a, alone)));
        },
      ),
      { numRuns: 300 },
    );
    expect(compared).toBeGreaterThan(20);
  });

  it('E8 data that only touches a member’s own cells never changes a cell the other eats', () => {
    // A member's own ratings only rank their lone cells (028e) and their usual portion only sizes
    // their own servings (one serving per eater in a batch, ADR-094). No gate: every cell the other
    // member eats, mains and extras, must be byte-identical. Both ways.
    fc.assert(
      fc.property(
        extrasArb.chain((inp) =>
          fc.record({
            inp: fc.constant(inp),
            who: fc.constantFrom(...MEMBERS),
            affinity: fc.option(tasteArb(inp), { nil: undefined }),
            usualPortion: fc.option(fc.constantFrom(...PREF_SCALES), { nil: undefined }),
          }),
        ),
        ({ inp, who, affinity, usualPortion }) => {
          const twin = withEater(inp, who, {
            ...(affinity === undefined ? {} : { affinity }),
            ...(usualPortion === undefined ? {} : { usualPortion }),
          });
          const [a, b] = [run(inp), run(twin)];
          const theirs = (w: WeekPlanDraft) =>
            JSON.stringify(w.meals.filter((m) => m.eaters.includes(other(who))));
          expect(theirs(b)).toBe(theirs(a));
        },
      ),
      { numRuns: 1000 },
    );
  });

  it('the arbitrary is not vacuous: a fixed sample serves batches across meals', () => {
    const weeks = fc.sample(extrasArb, { numRuns: 300, seed: 0x032f }).map(run);
    const reheated = weeks.filter((w) =>
      w.meals.some((m) => m.extras?.some((x) => x.leftoverOf !== null)),
    );
    expect(reheated.length).toBeGreaterThan(10);
  });

  it('E3 extras never push a plan eater above band.hi at the chosen scale (safety 3)', () => {
    fc.assert(
      fc.property(extrasArb, (inp) => {
        const w = run(inp);
        const recipes = new Map(inp.recipes.map((r) => [r.id, r]));
        for (const p of prepareEaters(inp)) {
          const index = p.index;
          if (!index) continue;
          const servings = w.personal[p.eater.memberId]?.servings ?? [];
          for (const m of w.meals) {
            if (!m.extras || !m.eaters.includes(p.eater.memberId) || m.recipeId === null) continue;
            const needs = needsFor(p, m.date, m.meal);
            const s = servings.find((x) => x.key === m.key);
            const main = recipes.get(m.recipeId);
            if (!needs || !s || !main || s.fit === 'noSlot') continue;
            const base = needs.needs.map((_, b) =>
              (m.extras ?? []).reduce((sum, x) => {
                const r = recipes.get(x.recipeId);
                return sum + (r ? (portionsWith(index, r).portions[b] ?? 0) : 0);
              }, 0),
            );
            expect(exceeds(portionsWith(index, main).portions, needs, s.scale, base)).toBe(false);
          }
        }
      }),
      { numRuns: 200 },
    );
  });

  it('E4 a decliner never eats a reheated extra, and nobody eats one from a cook they missed', () => {
    fc.assert(
      fc.property(extrasArb, (inp) => {
        const w = run(inp);
        const byKey = new Map(w.meals.map((m) => [m.key, m]));
        const declines = new Set(
          inp.eaters.filter((e) => e.acceptsLeftovers === false).map((e) => e.memberId),
        );
        for (const m of w.meals)
          for (const x of m.extras ?? []) {
            if (x.leftoverOf === null) continue;
            expect(m.eaters.some((id) => declines.has(id))).toBe(false);
            const root = byKey.get(x.leftoverOf);
            expect(m.eaters.every((id) => root?.eaters.includes(id))).toBe(true);
          }
      }),
      { numRuns: 200 },
    );
  });

  it('E5 with extras off the output is byte-identical to no extras field, and deterministic', () => {
    fc.assert(
      fc.property(extrasArb, (inp) => {
        const off = run({ ...inp, extras: { starter: false, dessert: false } });
        const { extras, ...without } = inp;
        expect(extras).toBeDefined();
        expect(JSON.stringify(off)).toBe(JSON.stringify(run(without)));
        expect(JSON.stringify(run(inp))).toBe(JSON.stringify(run(inp)));
      }),
      { numRuns: 200 },
    );
  });

  it('E6 030 random inputs with extras on stay valid', () => {
    fc.assert(
      fc.property(plannerInputArb, (inp) => {
        const on = { ...inp, extras: { starter: true, dessert: true } };
        expect(checkWeek(run(on), on)).toEqual({ shared: [], personal: {} });
      }),
      { numRuns: 200 },
    );
  });
});
