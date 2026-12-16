import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { deepFreeze } from '../../test/arbitraries/plan-rules';
import { foodPrefsArb, HOUSE_IDS, isFood, opArb, opKey } from '../../test/arbitraries/prefs';
import { applyFoodPrefsOps } from './ops';
import { FOOD_PREFS_BOUNDS, type FoodPrefs, type FoodPrefsOp } from './types';
import { defaultFoodPrefs, validateFoodPrefs } from './validate';

const OPTS = { numRuns: 200, seed: 28_002 } as const;
const ctx = { isFood };
const [H0 = ''] = HOUSE_IDS;

const apply = (p: FoodPrefs, ops: readonly unknown[]): FoodPrefs => {
  const r = applyFoodPrefsOps(p, ops, ctx);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.value;
};
const issuesOf = (p: FoodPrefs, ops: unknown) => {
  const r = applyFoodPrefsOps(p, ops, ctx);
  return r.ok ? [] : (r.issues ?? []).map((i) => ({ code: i.code, path: i.path }));
};

/** Ops a valid doc can always take (bounds aside, which the arbitraries stay far from). */
const opsArb = fc.array(opArb, { minLength: 1, maxLength: FOOD_PREFS_BOUNDS.maxOps });

describe('applyFoodPrefsOps (AC2, P1)', () => {
  it('result always validates; every op is an idempotent set', () => {
    fc.assert(
      fc.property(foodPrefsArb, opsArb, (p, ops) => {
        deepFreeze(p);
        const once = apply(p, ops);
        expect(validateFoodPrefs(once).ok).toBe(true);
        expect(apply(once, ops)).toEqual(once);
      }),
      OPTS,
    );
  });

  it('ops on different keys commute', () => {
    fc.assert(
      fc.property(foodPrefsArb, opArb, opArb, (p, a, b) => {
        fc.pre(opKey(a) !== opKey(b));
        expect(apply(p, [a, b])).toEqual(apply(p, [b, a]));
      }),
      OPTS,
    );
  });

  it('the last op on a key wins', () => {
    fc.assert(
      fc.property(foodPrefsArb, opArb, opArb, (p, a, b) => {
        fc.pre(opKey(a) === opKey(b));
        expect(apply(p, [a, b])).toEqual(apply(p, [b]));
      }),
      OPTS,
    );
  });

  it('an invalid op rejects the whole call and leaves prefs unchanged', () => {
    fc.assert(
      fc.property(foodPrefsArb, opsArb, fc.nat(), (p, ops, at) => {
        deepFreeze(p);
        const before = JSON.stringify(p);
        const bad = [...ops];
        bad.splice(at % (ops.length + 1), 0, {
          op: 'setSensitivity',
          id: 'lactose',
          level: 'allergy',
        });
        const r = applyFoodPrefsOps(p, bad.slice(0, FOOD_PREFS_BOUNDS.maxOps), ctx);
        expect(r.ok).toBe(false);
        expect(JSON.stringify(p)).toBe(before);
      }),
      OPTS,
    );
  });

  it('setSensitivity replaces the level; null removes; result stays in canonical order', () => {
    const p = apply(defaultFoodPrefs(), [
      { op: 'setSensitivity', id: 'milk', level: 'strict' },
      { op: 'setSensitivity', id: 'gluten', level: 'allergy' },
      { op: 'setSensitivity', id: 'milk', level: 'smallOk' },
    ]);
    expect(p.sensitivities).toEqual([
      { id: 'gluten', level: 'allergy' },
      { id: 'milk', level: 'smallOk' },
    ]);
    expect(apply(p, [{ op: 'setSensitivity', id: 'gluten', level: null }]).sensitivities).toEqual([
      { id: 'milk', level: 'smallOk' },
    ]);
  });

  it('applies every kind of op', () => {
    const p = apply(defaultFoodPrefs(), [
      { op: 'setExcludedFood', foodId: 'f-rice', excluded: true },
      { op: 'setExcludedFood', foodId: 'f-bread', excluded: true },
      { op: 'setSmallOkCap', cap: 0 },
      { op: 'setAvoidTag', tag: 'fried', avoid: true },
      { op: 'setAvoidTag', tag: 'spicy', avoid: true },
      { op: 'setPersonalSlots', slots: ['supper', 'breakfast'] },
      { op: 'rate', ref: H0, rating: 'pass' },
      { op: 'setStep', step: 'avoid', done: true },
      { op: 'setStep', step: 'allergies', done: true },
      { op: 'setOnboarding', status: 'skipped' },
    ]);
    expect(p).toEqual({
      v: 1,
      sensitivities: [],
      excludedFoodIds: ['f-bread', 'f-rice'],
      smallOkWeeklyCap: 0,
      avoidTags: ['spicy', 'fried'],
      personalSlots: ['breakfast', 'supper'],
      taste: { [H0]: 'pass' },
      onboarding: { status: 'skipped', done: ['allergies', 'avoid'] },
    });
    const q = apply(p, [
      { op: 'setExcludedFood', foodId: 'f-rice', excluded: false },
      { op: 'setSmallOkCap', cap: null },
      { op: 'setAvoidTag', tag: 'fried', avoid: false },
      { op: 'setPersonalSlots', slots: null },
      { op: 'rate', ref: H0, rating: null },
      { op: 'setStep', step: 'avoid', done: false },
    ]);
    expect(q.excludedFoodIds).toEqual(['f-bread']);
    expect(q.smallOkWeeklyCap).toBeNull();
    expect(q.avoidTags).toEqual(['spicy']);
    expect(q.personalSlots).toBeNull();
    expect(q.taste).toEqual({});
    expect(q.onboarding.done).toEqual(['allergies']);
  });

  it('removing a food that left the catalog is allowed; adding one is unknownFood', () => {
    const p = { ...defaultFoodPrefs(), excludedFoodIds: ['f-gone'] };
    expect(
      apply(p, [{ op: 'setExcludedFood', foodId: 'f-gone', excluded: false }]).excludedFoodIds,
    ).toEqual([]);
    expect(issuesOf(p, [{ op: 'setExcludedFood', foodId: 'f-new', excluded: true }])).toEqual([
      { code: 'unknownFood', path: 'ops[0].foodId' },
    ]);
  });

  it.each<[string, unknown, { code: string; path: string }[]]>([
    ['not an array', {}, [{ code: 'badShape', path: 'ops' }]],
    ['empty', [], [{ code: 'badShape', path: 'ops' }]],
    [
      'more than 20',
      Array.from({ length: 21 }, () => ({ op: 'setOnboarding', status: 'done' })),
      [{ code: 'tooMany', path: 'ops' }],
    ],
    ['unknown op', [{ op: 'deleteAll' }], [{ code: 'badCode', path: 'ops[0].op' }]],
    ['op not an object', ['x'], [{ code: 'badShape', path: 'ops[0]' }]],
    [
      'unknown key (strict body)',
      [{ op: 'setOnboarding', status: 'done', personId: 'p' }],
      [{ code: 'badShape', path: 'ops[0]' }],
    ],
    ['missing key', [{ op: 'setSmallOkCap' }], [{ code: 'badShape', path: 'ops[0]' }]],
    [
      'lactose allergy',
      [{ op: 'setSensitivity', id: 'lactose', level: 'allergy' }],
      [{ code: 'badLevel', path: 'ops[0].level' }],
    ],
    [
      'bad level',
      [{ op: 'setSensitivity', id: 'milk', level: 'mild' }],
      [{ code: 'badLevel', path: 'ops[0].level' }],
    ],
    [
      'unknown sensitivity',
      [{ op: 'setSensitivity', id: 'kiwi', level: 'strict' }],
      [{ code: 'badCode', path: 'ops[0].id' }],
    ],
    [
      'off-catalog food',
      [{ op: 'setExcludedFood', foodId: 'f-nope', excluded: true }],
      [{ code: 'unknownFood', path: 'ops[0].foodId' }],
    ],
    [
      'malformed food id',
      [{ op: 'setExcludedFood', foodId: 'F NOPE', excluded: true }],
      [{ code: 'badId', path: 'ops[0].foodId' }],
    ],
    [
      'excluded not a boolean',
      [{ op: 'setExcludedFood', foodId: 'f-rice', excluded: 'yes' }],
      [{ code: 'badShape', path: 'ops[0].excluded' }],
    ],
    ['cap 8', [{ op: 'setSmallOkCap', cap: 8 }], [{ code: 'outOfBounds', path: 'ops[0].cap' }]],
    ['cap string', [{ op: 'setSmallOkCap', cap: '1' }], [{ code: 'badShape', path: 'ops[0].cap' }]],
    [
      'unknown avoid tag',
      [{ op: 'setAvoidTag', tag: 'pasta', avoid: true }],
      [{ code: 'badCode', path: 'ops[0].tag' }],
    ],
    [
      'slot not choosable',
      [{ op: 'setPersonalSlots', slots: ['preWorkout'] }],
      [{ code: 'badCode', path: 'ops[0].slots[0]' }],
    ],
    [
      'duplicate slot',
      [{ op: 'setPersonalSlots', slots: ['supper', 'supper'] }],
      [{ code: 'badOrder', path: 'ops[0].slots[1]' }],
    ],
    [
      'slots not an array',
      [{ op: 'setPersonalSlots', slots: 'x' }],
      [{ code: 'badShape', path: 'ops[0].slots' }],
    ],
    [
      'bad ref',
      [{ op: 'rate', ref: 'r-1', rating: 'like' }],
      [{ code: 'badRef', path: 'ops[0].ref' }],
    ],
    [
      'bad rating',
      [{ op: 'rate', ref: H0, rating: 'meh' }],
      [{ code: 'badCode', path: 'ops[0].rating' }],
    ],
    [
      'unknown step',
      [{ op: 'setStep', step: 'staples', done: true }],
      [{ code: 'badCode', path: 'ops[0].step' }],
    ],
    [
      'bad status',
      [{ op: 'setOnboarding', status: 'later' }],
      [{ code: 'badCode', path: 'ops[0].status' }],
    ],
  ])('%s → exactly these issues', (_name, ops, expected) => {
    expect(issuesOf(defaultFoodPrefs(), ops)).toEqual(expected);
  });

  it('a 201st excluded food is tooMany at the excluded list', () => {
    const ids = Array.from({ length: 200 }, (_, i) => `f-${String(i).padStart(3, '0')}`);
    const p = { ...defaultFoodPrefs(), excludedFoodIds: ids };
    const r = applyFoodPrefsOps(p, [{ op: 'setExcludedFood', foodId: 'f-zzz', excluded: true }], {
      isFood: () => true,
    });
    expect(r.ok ? [] : r.issues).toEqual([
      { code: 'tooMany', path: 'excludedFoodIds', params: { max: 200 } },
    ]);
  });

  it('a hole in a sparse ops or slots array is badShape, never a throw', () => {
    const ops = new Array<unknown>(2);
    ops[1] = { op: 'setOnboarding', status: 'done' };
    expect(issuesOf(defaultFoodPrefs(), ops)).toEqual([{ code: 'badShape', path: 'ops[0]' }]);
    const slots = new Array<unknown>(3);
    slots[0] = 'breakfast';
    slots[2] = 'supper';
    expect(issuesOf(defaultFoodPrefs(), [{ op: 'setPersonalSlots', slots }])).toEqual([
      { code: 'badShape', path: 'ops[0].slots[1]' },
    ]);
  });

  it('refuses ops on an invalid doc', () => {
    const broken = JSON.parse('{"v":1}') as FoodPrefs;
    expect(applyFoodPrefsOps(broken, [{ op: 'setOnboarding', status: 'done' }], ctx).ok).toBe(
      false,
    );
  });

  it('accepts a typed op list (compile-time shape)', () => {
    const ops: FoodPrefsOp[] = [{ op: 'setOnboarding', status: 'done' }];
    expect(apply(defaultFoodPrefs(), ops).onboarding.status).toBe('done');
  });
});
