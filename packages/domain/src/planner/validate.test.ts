import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { validatePlanRules } from '../plan-rules/validate';
import { deepFreeze } from '../../test/arbitraries/plan-rules';
import { eater, input, PLAN, plannerInputArb, recipe } from '../../test/arbitraries/planner';
import { PLANNER_ISSUE_CODES, validatePlannerInput } from './validate';

const EA = eater('m-a', { rules: PLAN });
const EB = eater('m-b');
const codes = (v: unknown) => validatePlannerInput(v).errors.map((e) => `${e.code}@${e.path}`);

describe('validatePlannerInput (AC1)', () => {
  it('accepts the synthetic fixture and its plan', () => {
    expect(validatePlanRules(PLAN).errors).toEqual([]);
    expect(validatePlannerInput(input())).toEqual({ ok: true, errors: [] });
  });

  it('accepts every generated valid input', () => {
    fc.assert(
      fc.property(plannerInputArb, (i) => {
        expect(validatePlannerInput(i).errors).toEqual([]);
      }),
      { seed: 30, numRuns: 200 },
    );
  }, 60_000);

  it('never throws on any value and returns only known codes', () => {
    fc.assert(
      fc.property(fc.anything(), (v) => {
        const r = validatePlannerInput(v);
        expect(r.ok).toBe(r.errors.length === 0);
        for (const e of r.errors) expect(PLANNER_ISSUE_CODES).toContain(e.code);
      }),
      { seed: 31, numRuns: 300 },
    );
    expect(codes(null)).toEqual(['badShape@']);
    expect(codes({})).toContain('badDate@start');
  });

  it('reports bounds, steps and finiteness with numeric params only', () => {
    const bad = input({
      recipes: [
        recipe('r-001', { servings: 0 }),
        recipe('r-002', { servings: 1.5 }),
        recipe('r-003', { totalMinutes: Number.NaN }),
        recipe('r-004', { ingredients: [{ key: 'a', grams: 5001 }] }),
      ],
      seed: -1,
      novelty: { maxNew: 8 },
      affinity: { 'r-001': 2 },
    });
    const r = validatePlannerInput(bad);
    expect(r.errors).toEqual([
      { code: 'outOfBounds', path: 'recipes[0].servings', params: { min: 1, max: 50 } },
      { code: 'badStep', path: 'recipes[1].servings', params: { step: 1 } },
      { code: 'notFinite', path: 'recipes[2].totalMinutes' },
      {
        code: 'outOfBounds',
        path: 'recipes[3].ingredients[0].grams',
        params: { min: 0, max: 5000 },
      },
      { code: 'outOfBounds', path: 'seed', params: { min: 0, max: 0xffffffff } },
      { code: 'outOfBounds', path: 'novelty.maxNew', params: { min: 0, max: 7 } },
      { code: 'outOfBounds', path: 'affinity', params: { min: 0, max: 1 } },
    ]);
    expect(codes(input({ seed: 1.5 }))).toEqual(['badStep@seed']);
  });

  it('caps collection sizes (tooMany)', () => {
    const many = Array.from({ length: 1001 }, (_, i) => recipe(`r-${String(i)}`));
    expect(codes(input({ recipes: many }))).toEqual(['tooMany@recipes']);
    const tags = Array.from({ length: 21 }, (_, i) => `t${String(i)}`);
    expect(codes(input({ recipes: [recipe('r-001', { tags })] }))).toEqual([
      'tooMany@recipes[0].tags',
    ]);
    const ings = Array.from({ length: 61 }, (_, i) => ({ key: `k${String(i)}`, grams: 1 }));
    expect(codes(input({ recipes: [recipe('r-001', { ingredients: ings })] }))).toEqual([
      'tooMany@recipes[0].ingredients',
    ]);
    const recent = Array.from({ length: 201 }, () => ({ recipeId: 'r-001', date: '2027-01-01' }));
    expect(codes(input({ recent }))).toEqual(['tooMany@recent']);
    const fixed = Array.from({ length: 22 }, () => ({ key: 'x', recipeId: 'r-001' }));
    expect(codes(input({ fixed }))).toEqual(['tooMany@fixed']);
  });

  it('reports duplicates, unknown members, bad dates and invalid rules', () => {
    const base = input();
    expect(codes(input({ recipes: [recipe('r-001'), recipe('r-001')] }))).toEqual([
      'duplicateId@recipes[1].id',
    ]);
    expect(codes(input({ start: '2027-01-05' }))).toEqual(['badDate@start']);
    expect(codes(input({ start: '2027-02-30' }))).toEqual(['badDate@start']);
    expect(codes(input({ eaters: [EA] }))).toEqual(
      expect.arrayContaining(['unknownMember@days[0].meals.lunch.diners[1]']),
    );
    expect(
      codes(input({ eaters: [{ ...EA, rules: { ...PLAN, tolerance: { pct: 1 } } }, EB] })),
    ).toEqual(['invalidRules@eaters[0].rules']);
    const shifted = base.days.map((d, i) => (i === 3 ? { ...d, date: '2027-01-01' } : d));
    expect(codes(input({ days: shifted }))).toEqual(['badDate@days[3].date']);
    expect(codes(input({ recent: [{ recipeId: 'r-001', date: 'nope' }] }))).toEqual([
      'badDate@recent[0].date',
    ]);
  });

  it('checks fixed cells and recipes', () => {
    const key = '2027-01-04:lunch:shared:all';
    expect(codes(input({ fixed: [{ key, recipeId: 'r-001' }] }))).toEqual([]);
    expect(codes(input({ fixed: [{ key, recipeId: 'r-404' }] }))).toEqual([
      'unknownRecipe@fixed[0].recipeId',
    ]);
    expect(
      codes(input({ fixed: [{ key: '2027-01-04:lunch:individual:m-a', recipeId: 'r-001' }] })),
    ).toEqual(['badCell@fixed[0].key']);
    expect(
      codes(
        input({
          fixed: [
            { key, recipeId: 'r-001' },
            { key, recipeId: 'r-001' },
          ],
        }),
      ),
    ).toEqual(['duplicateId@fixed[1].key']);
    expect(
      codes(
        input({
          fixed: [{ key: '2027-01-05:lunch:shared:all', recipeId: 'r-001', leftoverOf: 'x' }],
        }),
      ),
    ).toEqual(['badCell@fixed[0].leftoverOf']);
  });

  it('reports bad shapes in nested containers in input order', () => {
    const base = input();
    const v = {
      ...base,
      household: { equipment: ['laser'], rhythm: { fridgeDays: 9 } },
      eaters: [{ ...EA, dayTypes: ['rest'], sensitivities: [{ id: 'milk', level: 'x' }] }, EB],
      categoryOfFood: { 'f-a': 'sweets' },
    };
    expect(codes(v)).toEqual([
      'badShape@household.equipment[0]',
      'outOfBounds@household.rhythm.fridgeDays',
      'badShape@eaters[0].dayTypes',
      'badShape@eaters[0].sensitivities[0].level',
      'badShape@categoryOfFood',
    ]);
  });

  it('reports mistyped ids, lunch boxes at dinner and unknown cooks', () => {
    const base = input();
    const ds = base.days.map((d, i) =>
      i === 0
        ? {
            ...d,
            meals: {
              lunch: { ...d.meals.lunch, cook: 'm-x', diners: ['m-a', 7] },
              dinner: { ...d.meals.dinner, lunchboxes: ['m-b'], diners: ['m-a'] },
            },
          }
        : d,
    );
    expect(codes({ ...base, days: ds, recent: [{ recipeId: 1, date: '2027-01-01' }] })).toEqual([
      'badShape@days[0].meals.lunch.diners[1]',
      'unknownMember@days[0].meals.lunch.cook',
      'badShape@days[0].meals.dinner.lunchboxes',
      'badShape@recent[0].recipeId',
    ]);
  });

  it('never throws on deep-frozen input and never echoes ids', () => {
    const v = deepFreeze(input({ recipes: [recipe('§secret', { servings: 0 })] }));
    const r = validatePlannerInput(v);
    expect(JSON.stringify(r)).not.toContain('§');
  });
});
