import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  days,
  eater,
  input as baseInput,
  PLAN,
  plannerInputArb,
  recipe,
} from '../../test/arbitraries/planner';
import type { CookingRhythm, DayContext } from '../context/types';
import { addDays, daysBetween } from '../dates';
import { cellKey, mealCells } from './cells';
import { checkWeek } from './check';
import { generateWeek } from './generate';
import { cooksForOf, leftoverPlan } from './leftovers';
import type {
  CarryRoot,
  CheckedMeal,
  PlannedMeal,
  PlannerInput,
  PlannerRecipe,
  WeekPlanDraft,
} from './types';
import { validatePlannerInput } from './validate';
import { generateCarried } from '../week/carry';

const START = '2027-01-04';
const input = (o: Partial<PlannerInput> = {}): PlannerInput =>
  baseInput({ eaters: [eater('m-a'), eater('m-b')], ...o });

const PROTEINS = ['fish', 'poultry', 'eggs', 'redMeat', 'pork', 'dairy', 'seafood'] as const;
const pool = (n: number, o: (i: number) => Partial<PlannerRecipe> = () => ({})) =>
  Array.from({ length: n }, (_, i) =>
    recipe(`r-${String(i).padStart(3, '0')}`, {
      protein: PROTEINS[i % PROTEINS.length] ?? 'none',
      ...o(i),
    }),
  );

/** The seven days after the week (as 029 resolves them), shifted by a week. */
const next = (d: readonly DayContext[]): DayContext[] =>
  d.map((x) => ({ ...x, date: addDays(x.date, 7) }));

const S = (i: number, meal: 'lunch' | 'dinner') => cellKey(addDays(START, i), meal, 'shared', null);
const rhythm = (o: Partial<CookingRhythm>): PlannerInput['household'] => ({
  equipment: [],
  rhythm: { kind: 'everyMeal', batchDays: [0], fridgeDays: 2, useFreezer: false, ...o },
});

function draft(inp: PlannerInput): WeekPlanDraft {
  const r = generateWeek(inp);
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r.value;
}

const SUNDAY_BATCH = rhythm({ kind: 'batch', batchDays: [6], fridgeDays: 3 });

describe('days ahead (032e AC10)', () => {
  it('a Sunday batch with 3 fridge days covers next Monday to Wednesday, and nothing later', () => {
    const inp = input({
      recipes: pool(20),
      household: SUNDAY_BATCH,
      ahead: { days: next(days()) },
    });
    const d = draft(inp);
    const ahead = d.ahead ?? [];
    expect(ahead.map((m) => m.key).sort()).toEqual(
      [7, 8, 9].flatMap((i) => [S(i, 'lunch'), S(i, 'dinner')]).sort(),
    );
    const sunday = new Set([S(6, 'lunch'), S(6, 'dinner')]);
    const byKey = new Map(d.meals.map((m) => [m.key, m]));
    for (const m of ahead) {
      expect(sunday.has(m.leftoverOf ?? '')).toBe(true);
      expect(m).toMatchObject({ cooksFor: [], why: ['leftover'] });
      expect(m.recipeId).toBe(byKey.get(m.leftoverOf ?? '')?.recipeId);
    }
    // The Sunday cooks cover them: `cooksFor` is derived over the week and the meals ahead.
    const want = cooksForOf([...d.meals, ...ahead]);
    d.meals.forEach((m, i) => {
      expect(m.cooksFor).toEqual(want[i]);
    });
    expect(byKey.get(S(6, 'dinner'))?.cooksFor.some((k) => k.startsWith('2027-01-11'))).toBe(true);
    // The week's own numbers leave the meals ahead out.
    expect(d.stats.cells).toBe(14);
    expect(d.meals).toHaveLength(14);
    expect(checkWeek({ meals: d.meals, ahead }, inp)).toEqual({ shared: [], personal: {} });
  });

  it('without `ahead` (or with nobody accepting) there is no `ahead` key, as before 032e', () => {
    const base = input({ recipes: pool(20), household: SUNDAY_BATCH });
    expect('ahead' in draft(base)).toBe(false);
    const declined = input({
      recipes: pool(20),
      household: SUNDAY_BATCH,
      ahead: { days: next(days()) },
      eaters: [
        eater('m-a', { acceptsLeftovers: false }),
        eater('m-b', { acceptsLeftovers: false }),
      ],
    });
    const d = draft(declined);
    expect('ahead' in d).toBe(false);
    expect(d).toEqual(
      draft({
        ...input({ recipes: pool(20), household: SUNDAY_BATCH }),
        eaters: declined.eaters,
      }),
    );
  });

  it('only a known dish is eaten next week too', () => {
    const d = draft(
      input({
        recipes: pool(20, () => ({ known: false })),
        household: SUNDAY_BATCH,
        ahead: { days: next(days()) },
        novelty: { maxNew: 7 },
      }),
    );
    expect(d.ahead).toBeUndefined();
    expect(d.stats.filled).toBeGreaterThan(0);
  });

  it('a cell ahead with no cook to reheat is left out, never cooked fresh', () => {
    // everyMeal: only quick or no-time cells and lunch boxes are candidates.
    const inp = input({
      recipes: pool(20),
      household: rhythm({ fridgeDays: 2 }),
      ahead: {
        days: next(days(['m-a', 'm-b'], (i) => (i === 3 ? { lunch: { minutes: 0 } } : {}))),
      },
    });
    const d = draft(inp);
    expect(d.ahead).toBeUndefined();
  });

  it('the freezer: 7 days old is reheated, 8 days old is not (032a review B1)', () => {
    const away = (i: number) =>
      i === 0
        ? { lunch: { diners: [] as string[] } }
        : { lunch: { diners: [] as string[] }, dinner: { diners: [] as string[] } };
    const week = days(['m-a', 'm-b'], away);
    const ahead = next(
      days(['m-a', 'm-b'], (i) =>
        i <= 1
          ? { lunch: { minutes: 0 }, dinner: { diners: [] as string[] } }
          : { lunch: { diners: [] as string[] }, dinner: { diners: [] as string[] } },
      ),
    );
    const cells = [...mealCells(week), ...mealCells(ahead)];
    const plan = leftoverPlan(
      cells,
      { kind: 'everyMeal', batchDays: [0], fridgeDays: 1, useFreezer: true },
      () => true,
      new Set(),
      new Set(mealCells(ahead).map((c) => c.key)),
    );
    expect(plan.groups).toEqual([{ source: S(0, 'dinner'), leftovers: [S(7, 'lunch')] }]);

    const inp = input({
      recipes: pool(8, () => ({ tags: ['packable', 'freezes'] })),
      household: rhythm({ fridgeDays: 1, useFreezer: true }),
      days: week,
      ahead: { days: ahead },
    });
    const d = draft(inp);
    expect(d.ahead?.map((m) => [m.key, m.leftoverOf])).toEqual([[S(7, 'lunch'), S(0, 'dinner')]]);
    expect(checkWeek({ meals: d.meals, ahead: d.ahead ?? [] }, inp)).toEqual({
      shared: [],
      personal: {},
    });
    // The same leftover a day later is refused by the oracle.
    const src = d.meals.find((m) => m.key === S(0, 'dinner'));
    const late = { ...src, key: S(8, 'lunch'), date: addDays(START, 8), meal: 'lunch' as const };
    const bad = checkWeek(
      { meals: d.meals, ahead: [{ ...late, leftoverOf: S(0, 'dinner') } as CheckedMeal] },
      inp,
    );
    expect(bad.shared).toContainEqual({ code: 'badLeftover', key: S(8, 'lunch') });
  });

  it('personal servings are per cell, the meals ahead included', () => {
    const inp = input({
      recipes: pool(20),
      household: SUNDAY_BATCH,
      ahead: { days: next(days()) },
      eaters: [eater('m-a', { rules: baseInput().eaters[0]?.rules ?? null }), eater('m-b')],
    });
    const d = draft(inp);
    const keys = new Set(d.personal['m-a']?.servings.map((s) => s.key));
    for (const m of d.ahead ?? []) expect(keys.has(m.key)).toBe(true);
    expect(d.personal['m-a']?.meals.every((m) => m.date < addDays(START, 7))).toBe(true);
  });

  it('property: checkWeek accepts every generated week with its meals ahead', () => {
    fc.assert(
      fc.property(
        plannerInputArb,
        fc.integer({ min: 1, max: 4 }),
        fc.boolean(),
        (inp, fridgeDays, useFreezer) => {
          const i: PlannerInput = {
            ...inp,
            household: {
              ...inp.household,
              rhythm: { kind: 'batch', batchDays: [6], fridgeDays, useFreezer },
            },
            ahead: { days: next(inp.days) },
          };
          const r = generateWeek(i);
          if (!r.ok) return;
          const ahead = r.value.ahead ?? [];
          expect(checkWeek({ meals: r.value.meals, ahead }, i)).toEqual({
            shared: [],
            personal: {},
          });
          const roots = new Map(r.value.meals.map((m) => [m.key, m]));
          for (const m of ahead) {
            const root = roots.get(m.leftoverOf ?? '');
            expect(root?.leftoverOf).toBeNull();
            expect(m.eaters.every((id) => root?.eaters.includes(id))).toBe(true);
            expect(daysBetween(root?.date ?? '', m.date)).toBeLessThanOrEqual(7);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('carry-in (032e AC10)', () => {
  const ROOT: CarryRoot = {
    key: cellKey('2027-01-03', 'dinner', 'shared', null),
    date: '2027-01-03',
    meal: 'dinner',
    eaters: ['m-a', 'm-b'],
    recipeId: 'r-000',
  };
  const carried = (o: Partial<PlannerInput> = {}) =>
    input({
      recipes: pool(20),
      household: rhythm({ fridgeDays: 3 }),
      carryIn: [ROOT],
      fixed: [{ key: S(0, 'lunch'), recipeId: 'r-000', leftoverOf: ROOT.key }],
      ...o,
    });

  it('a fixed leftover of last week’s cook stays as is, resolved through carryIn', () => {
    const inp = carried();
    const d = draft(inp);
    const m = d.meals.find((x) => x.key === S(0, 'lunch'));
    expect(m).toMatchObject({
      recipeId: 'r-000',
      leftoverOf: ROOT.key,
      cooksFor: [],
      why: ['leftover'],
    } satisfies Partial<PlannedMeal>);
    expect(checkWeek(d, inp)).toEqual({ shared: [], personal: {} });
  });

  it('without its root in carryIn the fixed leftover is refused', () => {
    const v = validatePlannerInput(carried({ carryIn: [] }));
    expect(v.errors).toContainEqual({ code: 'badCell', path: 'fixed[0].leftoverOf' });
  });

  it('the oracle refuses a carried leftover of another dish, too old, or for someone else', () => {
    const inp = carried();
    const d = draft(inp);
    const swap = (o: Partial<CarryRoot>) =>
      checkWeek(d, { ...inp, carryIn: [{ ...ROOT, ...o }] }).shared;
    const bad = { code: 'badLeftover', key: S(0, 'lunch') };
    expect(swap({ recipeId: 'r-001' })).toContainEqual(bad);
    expect(swap({ eaters: ['m-a'] })).toContainEqual(bad);
    expect(swap({ date: '2026-12-28', key: ROOT.key })).toContainEqual(bad);
    expect(checkWeek(d, { ...inp, carryIn: [] }).shared).toContainEqual(bad);
  });

  it('validation: carryIn dates in the 7 days before, distinct keys, known recipes', () => {
    const at = (o: Partial<CarryRoot>) =>
      validatePlannerInput(carried({ carryIn: [{ ...ROOT, ...o }], fixed: [] })).errors;
    expect(at({})).toEqual([]);
    expect(at({ date: '2027-01-04' })).toContainEqual({ code: 'badDate', path: 'carryIn[0].date' });
    expect(at({ date: '2026-12-27' })).toContainEqual({ code: 'badDate', path: 'carryIn[0].date' });
    expect(at({ recipeId: 'nope' })).toContainEqual({
      code: 'unknownRecipe',
      path: 'carryIn[0].recipeId',
    });
    expect(at({ eaters: ['m-x'] })).toContainEqual({
      code: 'unknownMember',
      path: 'carryIn[0].eaters[0]',
    });
    expect(at({ key: S(0, 'lunch') })).toContainEqual({
      code: 'duplicateId',
      path: 'carryIn[0].key',
    });
  });

  it('validation: the days ahead follow the week, at most seven', () => {
    const errs = (ahead: unknown) => validatePlannerInput({ ...input(), ahead }).errors;
    expect(errs({ days: next(days()).slice(0, 3) })).toEqual([]);
    expect(errs({ days: days() })).toContainEqual({ code: 'badDate', path: 'ahead.days[0].date' });
    expect(errs({ days: [...next(days()), ...next(days())] })).toContainEqual({
      code: 'tooMany',
      path: 'ahead.days',
      params: { max: 7 },
    });
    expect(errs([])).toContainEqual({ code: 'badShape', path: 'ahead' });
  });
});

describe('checkWeek on meals ahead (032e)', () => {
  const inp = input({ recipes: pool(20), household: SUNDAY_BATCH, ahead: { days: next(days()) } });
  const d = draft(inp);
  const [first] = d.ahead ?? [];
  if (!first) throw new Error('fixture: no meal ahead');

  it('a meal ahead must be a leftover of a cook of this week', () => {
    const fresh = { ...first, leftoverOf: null };
    expect(checkWeek({ meals: d.meals, ahead: [fresh] }, inp).shared).toContainEqual({
      code: 'badLeftover',
      key: first.key,
    });
  });

  it('a meal ahead outside next week, or not one of its cells, is wrongEaters', () => {
    const odd = { ...first, key: 'x', eaters: ['m-a'] };
    expect(checkWeek({ meals: d.meals, ahead: [odd] }, inp).shared).toContainEqual({
      code: 'wrongEaters',
      key: 'x',
    });
    // Without the days ahead the meal describes its own cell, and that must still be consistent.
    const noDays = { ...inp };
    delete (noDays as { ahead?: unknown }).ahead;
    expect(checkWeek({ meals: d.meals, ahead: d.ahead ?? [] }, noDays).shared).toEqual([]);
    expect(checkWeek({ meals: d.meals, ahead: [odd] }, noDays).shared).toContainEqual({
      code: 'wrongEaters',
      key: 'x',
    });
  });
});

describe.each([
  ['m-a', 'm-b'],
  ['m-b', 'm-a'],
] as const)(
  'shared tier first with carry-in (032e, ADR-110): %s’s carried leftover never moves what %s sees',
  (owner, viewer) => {
    // The owner's lunch box on Monday is a leftover of their own cook of the Sunday before (their
    // own, possibly hidden, meal); the viewer eats alone at home that lunch.
    const ROOT = cellKey('2027-01-03', 'dinner', 'individual', owner);
    const BOX = cellKey(START, 'lunch', 'lunchbox', owner);
    const base = (seed: number, o: Partial<PlannerInput> = {}) =>
      input({
        seed,
        recipes: pool(12),
        eaters: [eater('m-a'), eater('m-b')],
        household: rhythm({ fridgeDays: 3 }),
        days: days(['m-a', 'm-b'], (i) =>
          i === 0 ? { lunch: { diners: [viewer], lunchboxes: [owner] } } : {},
        ),
        ...o,
      });
    const carry = (inp: PlannerInput, recipeId = 'r-000'): PlannerInput => ({
      ...inp,
      carryIn: [{ key: ROOT, date: '2027-01-03', meal: 'dinner', eaters: [owner], recipeId }],
      fixed: [{ key: BOX, recipeId, leftoverOf: ROOT }],
    });
    const seen = (d: WeekPlanDraft) =>
      JSON.stringify({
        meals: d.meals.filter((m) => m.eaters.includes(viewer)),
        ahead: (d.ahead ?? []).filter((m) => m.eaters.includes(viewer)),
        personal: d.personal[viewer],
      });

    it('present or absent, the viewer’s meals and personal output are byte-identical', () => {
      const FISH = new Set(pool(12).flatMap((r) => (r.protein === 'fish' ? [r.id] : [])));
      let blind = 0;
      for (let seed = 1; seed <= 40; seed += 1) {
        const absent = draft(base(seed));
        const inp = carry(base(seed));
        const present = draft(inp);
        expect(seen(present)).toBe(seen(absent));
        expect(present.meals.find((m) => m.key === BOX)).toMatchObject({
          recipeId: 'r-000',
          leftoverOf: ROOT,
        });
        expect(checkWeek(present, inp)).toEqual({ shared: [], personal: {} });
        // Not vacuous: the shared Monday dinner sometimes has the carried box's protein (fish),
        // which it would have avoided had it seen the box (one protein a day, per eater-set).
        const dinner = present.meals.find((m) => m.key === S(0, 'dinner'))?.recipeId ?? '';
        if (FISH.has(dinner)) blind += 1;
      }
      expect(blind).toBeGreaterThan(0);
    });

    it('a hard rule the shared picks then break refuses the carried leftover; generateCarried drops it', () => {
      // The owner may eat fried food at most once a week. The household loves a fried dish; the
      // shared tier, blind to the owner's fried carried box, places it once.
      const recipes = [
        recipe('r-fry', { tags: ['packable', 'fried'], protein: 'none' }),
        recipe('r-fry-box', { tags: ['packable', 'fried'], protein: 'none' }),
        ...pool(10),
      ];
      const eaters = [eater(owner, { rules: PLAN }), eater(viewer)].sort((x, y) =>
        x.memberId < y.memberId ? -1 : 1,
      );
      const absentInp = base(7, { recipes, eaters, affinity: { 'r-fry': 1 } });
      const absent = draft(absentInp);
      expect(absent.meals.some((m) => m.kind === 'shared' && m.recipeId === 'r-fry')).toBe(true);
      const inp = carry(absentInp, 'r-fry-box');
      const r = generateWeek(inp);
      expect(r).toEqual({
        ok: false,
        error: 'fixedViolates',
        issues: [],
        personal: { [owner]: [{ code: 'fixedViolates', path: 'fixed[0]' }] },
      });
      const again = generateCarried(inp);
      if (!again.ok) throw new Error(JSON.stringify(again));
      expect(again.value.meals.find((m) => m.key === BOX)?.leftoverOf).not.toBe(ROOT);
      expect(checkWeek(again.value, { ...inp, fixed: [] })).toEqual({ shared: [], personal: {} });
      expect(seen(again.value)).toBe(seen(absent));
    });
  },
);
