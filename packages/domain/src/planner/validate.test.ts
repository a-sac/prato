import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { validatePlanRules } from '../plan-rules/validate';
import { deepFreeze } from '../../test/arbitraries/plan-rules';
import { eater, input, PLAN, plannerInputArb, recipe } from '../../test/arbitraries/planner';
import { SENSITIVITIES } from '../sensitivities';
import { generateWeek } from './generate';
import type { PlannerInput } from './types';
import { PLANNER_ISSUE_CODES, validatePlannerInput } from './validate';

type Path = readonly (string | number)[];
/** Every path into a JSON value (containers and leaves), root first. */
function pathsOf(v: unknown, at: Path = []): Path[] {
  const out: Path[] = [at];
  if (Array.isArray(v)) v.forEach((x, i) => out.push(...pathsOf(x, [...at, i])));
  else if (typeof v === 'object' && v !== null)
    for (const [k, x] of Object.entries(v)) out.push(...pathsOf(x, [...at, k]));
  return out;
}
/** Mutates `v` (a fresh clone) at `path`, which must be non-empty. */
function setAt(v: unknown, path: Path, x: unknown): unknown {
  let cur = v as Record<string | number, unknown>;
  for (const k of path.slice(0, -1)) cur = cur[k] as Record<string | number, unknown>;
  const last = path[path.length - 1];
  if (last !== undefined) cur[last] = x;
  return v;
}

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

  it('never throws when any one path of a valid input is replaced by junk', () => {
    const junk = fc.constantFrom<unknown>(
      null,
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      -1,
      1.5,
      'junk',
      true,
      [],
      [null],
      { a: { b: [1] } },
    );
    fc.assert(
      fc.property(plannerInputArb, fc.nat(), junk, (valid, n, j) => {
        const v = JSON.parse(JSON.stringify(valid)) as unknown;
        const paths = pathsOf(v);
        const path = paths[n % paths.length] ?? [];
        const mutated = path.length === 0 ? j : setAt(v, path, j);
        const r = validatePlannerInput(mutated);
        expect(r.ok).toBe(r.errors.length === 0);
        for (const e of r.errors) expect(PLANNER_ISSUE_CODES).toContain(e.code);
      }),
      { seed: 40, numRuns: 400 },
    );
  }, 60_000);

  it('validates excluded foods and the smallOk weekly cap', () => {
    expect(codes(input({ eaters: [EA, { ...EB, excludedFoodIds: ['f-a', 3] as never }] }))).toEqual(
      ['badShape@eaters[1].excludedFoodIds[1]'],
    );
    expect(codes(input({ eaters: [EA, { ...EB, smallOkWeeklyCap: 2 }] }))).toEqual([]);
    expect(codes(input({ eaters: [EA, { ...EB, smallOkWeeklyCap: 22 }] }))).toEqual([
      'outOfBounds@eaters[1].smallOkWeeklyCap',
    ]);
    expect(codes(input({ eaters: [EA, { ...EB, smallOkWeeklyCap: 1.5 }] }))).toEqual([
      'badStep@eaters[1].smallOkWeeklyCap',
    ]);
    expect(codes(input({ eaters: [EA, { ...EB, smallOkWeeklyCap: undefined as never }] }))).toEqual(
      ['badShape@eaters[1].smallOkWeeklyCap'],
    );
  });

  it('validates the leftover preference (032a): a boolean when present', () => {
    expect(codes(input({ eaters: [EA, { ...EB, acceptsLeftovers: false }] }))).toEqual([]);
    expect(codes(input({ eaters: [EA, { ...EB, acceptsLeftovers: true }] }))).toEqual([]);
    expect(codes(input({ eaters: [EA, { ...EB, acceptsLeftovers: 'no' as never }] }))).toEqual([
      'badShape@eaters[1].acceptsLeftovers',
    ]);
    expect(codes(input({ eaters: [EA, { ...EB, acceptsLeftovers: null as never }] }))).toEqual([
      'badShape@eaters[1].acceptsLeftovers',
    ]);
  });

  it("validates an eater's own affinity (028e): an object of values in [0, 1] when present", () => {
    expect(codes(input({ eaters: [EA, { ...EB, affinity: { 'r-1': 0.5 } }] }))).toEqual([]);
    expect(codes(input({ eaters: [EA, { ...EB, affinity: { 'r-1': 2 } }] }))).toEqual([
      'outOfBounds@eaters[1].affinity',
    ]);
    expect(codes(input({ eaters: [EA, { ...EB, affinity: 'x' as never }] }))).toEqual([
      'badShape@eaters[1].affinity',
    ]);
  });

  it('validates the cooking rhythm (032a S2): kind, batch days and the freezer flag', () => {
    const base = input();
    const withRhythm = (r: Record<string, unknown>) =>
      codes({
        ...base,
        household: { ...base.household, rhythm: { ...base.household.rhythm, ...r } },
      });
    expect(withRhythm({ kind: 'batch', batchDays: [6, 0] })).toEqual([]);
    expect(withRhythm({ useFreezer: 'yes' })).toEqual(['badShape@household.rhythm.useFreezer']);
    expect(withRhythm({ useFreezer: undefined })).toEqual(['badShape@household.rhythm.useFreezer']);
    expect(withRhythm({ kind: 'weekly' })).toEqual(['badShape@household.rhythm.kind']);
    expect(withRhythm({ kind: 'batch', batchDays: undefined })).toEqual([
      'badShape@household.rhythm.batchDays',
    ]);
    expect(withRhythm({ kind: 'batch', batchDays: [] })).toEqual([
      'outOfBounds@household.rhythm.batchDays',
    ]);
    // Only `batch` reads the batch days; other kinds may omit them, but never send junk.
    expect(withRhythm({ kind: 'everyMeal', batchDays: undefined })).toEqual([]);
    expect(withRhythm({ batchDays: [7, 1.5, '2', 3, 3] })).toEqual([
      'outOfBounds@household.rhythm.batchDays[0]',
      'badStep@household.rhythm.batchDays[1]',
      'badShape@household.rhythm.batchDays[2]',
      'duplicateId@household.rhythm.batchDays[4]',
    ]);
    expect(withRhythm({ batchDays: [0, 1, 2, 3, 4, 5, 6, 0] })).toEqual([
      'tooMany@household.rhythm.batchDays',
    ]);
  });

  it('a batch week without batch days is refused, not thrown on, by generateWeek', () => {
    const base = input();
    const bad = {
      ...base,
      household: {
        ...base.household,
        rhythm: { kind: 'batch', fridgeDays: 2, useFreezer: false },
      },
    } as unknown as PlannerInput;
    const r = generateWeek(bad);
    expect(r.ok).toBe(false);
    expect(validatePlannerInput(bad).errors).toEqual([
      { code: 'badShape', path: 'household.rhythm.batchDays' },
    ]);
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

  it('extras is an optional pair of booleans (032f)', () => {
    expect(codes(input({ extras: { starter: true, dessert: false } }))).toEqual([]);
    expect(codes({ ...input(), extras: { starter: 'yes', dessert: false } })).toEqual([
      'badShape@extras.starter',
    ]);
    expect(codes({ ...input(), extras: { starter: true } })).toEqual(['badShape@extras.dessert']);
    expect(codes({ ...input(), extras: true })).toEqual(['badShape@extras']);
  });

  it("validates an eater's usual portion (032f): a 031b preference scale when present", () => {
    expect(codes(input({ eaters: [EA, { ...EB, usualPortion: 1.5 }] }))).toEqual([]);
    expect(codes(input({ eaters: [EA, { ...EB, usualPortion: 3 }] }))).toEqual([
      'outOfBounds@eaters[1].usualPortion',
    ]);
    expect(codes(input({ eaters: [EA, { ...EB, usualPortion: 1.1 }] }))).toEqual([
      'badStep@eaters[1].usualPortion',
    ]);
    expect(codes(input({ eaters: [EA, { ...EB, usualPortion: '1' as never }] }))).toEqual([
      'badShape@eaters[1].usualPortion',
    ]);
  });

  it('stableDraws is an optional boolean (028g)', () => {
    expect(codes(input({ stableDraws: true }))).toEqual([]);
    expect(codes({ ...input(), stableDraws: 'yes' })).toEqual(['badShape@stableDraws']);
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
    expect(codes(input({ eaters: [EA, EB, eater('m-c')] }))).toEqual(['tooMany@eaters']);
    const sens = [...SENSITIVITIES, 'milk'].map((id) => ({ id, level: 'strict' }));
    expect(codes(input({ eaters: [EA, { ...EB, sensitivities: sens as never }] }))).toEqual([
      'tooMany@eaters[1].sensitivities',
    ]);
    const blocked = Array.from({ length: 1001 }, (_, i) => `r-${String(i)}`);
    expect(codes(input({ eaters: [EA, { ...EB, blocked }] }))).toEqual([
      'tooMany@eaters[1].blocked',
    ]);
    expect(codes(input({ eaters: [EA, { ...EB, avoidTags: tags }] }))).toEqual([
      'tooMany@eaters[1].avoidTags',
    ]);
    const excluded = Array.from({ length: 201 }, (_, i) => `f-${String(i)}`);
    expect(codes(input({ eaters: [EA, { ...EB, excludedFoodIds: excluded }] }))).toEqual([
      'tooMany@eaters[1].excludedFoodIds',
    ]);
  });

  it('bounds containsOfFood (tooMany): food count and allergens per food', () => {
    const foods = Object.fromEntries(
      Array.from({ length: 5001 }, (_, i) => [`f-${String(i)}`, []]),
    );
    expect(codes(input({ containsOfFood: foods }))).toEqual(['tooMany@containsOfFood']);
    const ok = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`f-${String(i)}`, []]));
    expect(codes(input({ containsOfFood: ok }))).toEqual([]);
    const long = Array.from({ length: 21 }, () => 'milk');
    expect(codes(input({ containsOfFood: { 'f-x': long as never } }))).toEqual([
      'tooMany@containsOfFood',
    ]);
  });

  it('checks 030b fields: personal slots and the food allergen map', () => {
    expect(
      codes(input({ eaters: [EA, { ...EB, personalSlots: ['breakfast', 'lunch'] as never }] })),
    ).toEqual(['badShape@eaters[1].personalSlots[1]']);
    expect(codes(input({ eaters: [EA, { ...EB, personalSlots: ['supper', 'supper'] }] }))).toEqual([
      'duplicateId@eaters[1].personalSlots[1]',
    ]);
    expect(codes(input({ eaters: [EA, { ...EB, personalSlots: 'breakfast' as never }] }))).toEqual([
      'badShape@eaters[1].personalSlots',
    ]);
    expect(codes(input({ eaters: [EA, { ...EB, personalSlots: [] }] }))).toEqual([]);
    expect(codes(input({ containsOfFood: { 'f-a': ['milk', 'pollen'] as never } }))).toEqual([
      'badShape@containsOfFood',
    ]);
    expect(codes(input({ containsOfFood: { 'f-a': 'milk' as never } }))).toEqual([
      'badShape@containsOfFood',
    ]);
    expect(codes(input({ containsOfFood: { 'f-a': ['milk', 'milk'] } }))).toEqual([
      'duplicateId@containsOfFood',
    ]);
    expect(codes({ ...input(), containsOfFood: undefined })).toEqual(['badShape@containsOfFood']);
  });

  it('reports duplicates, unknown members, bad dates and invalid rules', () => {
    const base = input();
    expect(codes(input({ recipes: [recipe('r-001'), recipe('r-001')] }))).toEqual([
      'duplicateId@recipes[1].id',
    ]);
    expect(codes(input({ start: '2027-01-05' }))).toEqual(['badDate@start']);
    // N7: a bad start is the root error; fixed cells are not each reported as `badCell`.
    const key = '2027-01-04:lunch:shared:all';
    expect(
      codes(
        input({
          start: '2027-01-05',
          fixed: [
            { key, recipeId: 'r-001' },
            { key: '2027-01-05:lunch:shared:all', recipeId: 'r-001', leftoverOf: key },
          ],
        }),
      ),
    ).toEqual(['badDate@start']);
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
      household: { equipment: ['laser'], rhythm: { ...base.household.rhythm, fridgeDays: 9 } },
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

  it('reports duplicates and non-object entries in every list', () => {
    const base = input();
    const ds = base.days.map((d, i) =>
      i === 0 ? { ...d, meals: { ...d.meals, lunch: { ...d.meals.lunch, out: ['m-a'] } } } : d,
    );
    expect(
      codes({
        ...base,
        days: ds,
        household: { ...base.household, equipment: ['oven', 'oven'] },
        recent: [7],
        fixed: [7, { key: 3, recipeId: 'r-001' }],
      }),
    ).toEqual([
      'duplicateId@days[0].meals.lunch.out[0]',
      'duplicateId@household.equipment[1]',
      'badShape@recent[0]',
      'badShape@fixed[0]',
      'badShape@fixed[1].key',
    ]);
    expect(
      codes({
        ...base,
        eaters: [
          {
            ...EA,
            sensitivities: [
              { id: 'milk', level: 'strict' },
              { id: 'milk', level: 'strict' },
              { id: 'x', level: 'strict' },
            ],
          },
          { ...EB, memberId: 'm-a' },
        ],
      }),
    ).toEqual(
      expect.arrayContaining([
        'duplicateId@eaters[0].sensitivities[1].id',
        'badShape@eaters[0].sensitivities[2].id',
        'duplicateId@eaters[1].memberId',
      ]),
    );
    expect(codes({ ...base, eaters: [EA, 7] })).toEqual(
      expect.arrayContaining(['badShape@eaters[1]']),
    );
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
