import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { BANK_IDS, foodPrefsArb, HOUSE_IDS } from '../../test/arbitraries/prefs';
import { bankRef } from '../recipes/pool';
import { FOOD_PREFS_BOUNDS, type FoodPrefs } from './types';
import { defaultFoodPrefs, loadFoodPrefs, validateFoodPrefs } from './validate';

const OPTS = { numRuns: 200, seed: 28_001 } as const;
const [H0 = '', H1 = ''] = HOUSE_IDS;
const [B0 = ''] = BANK_IDS;

const base = (o: Partial<Record<keyof FoodPrefs, unknown>> = {}): unknown => ({
  ...defaultFoodPrefs(),
  ...o,
});
const issues = (doc: unknown) => {
  const r = validateFoodPrefs(doc);
  return r.ok ? [] : r.issues;
};

describe('validateFoodPrefs (AC1)', () => {
  it('accepts the defaults and every generated doc', () => {
    expect(validateFoodPrefs(defaultFoodPrefs())).toEqual({ ok: true, issues: [] });
    fc.assert(
      fc.property(foodPrefsArb, (p) => {
        expect(issues(p)).toEqual([]);
      }),
      OPTS,
    );
  });

  it('defaults: nothing set, onboarding new', () => {
    expect(defaultFoodPrefs()).toEqual({
      v: 1,
      sensitivities: [],
      excludedFoodIds: [],
      smallOkWeeklyCap: null,
      avoidTags: [],
      personalSlots: null,
      taste: {},
      onboarding: { status: 'new', done: [] },
    });
  });

  it.each<[string, unknown, string, string]>([
    ['unknown top-level key', base({ personId: 'x' } as never), 'badShape', ''],
    ['missing key', { ...defaultFoodPrefs(), taste: undefined }, 'badShape', 'taste'],
    ['wrong version', base({ v: 2 }), 'badShape', 'v'],
    ['not an object', [], 'badShape', ''],
    [
      'bad level',
      base({ sensitivities: [{ id: 'gluten', level: 'mild' }] }),
      'badLevel',
      'sensitivities[0].level',
    ],
    [
      'lactose allergy',
      base({ sensitivities: [{ id: 'lactose', level: 'allergy' }] }),
      'badLevel',
      'sensitivities[0].level',
    ],
    [
      'unknown sensitivity',
      base({ sensitivities: [{ id: 'kiwi', level: 'strict' }] }),
      'badCode',
      'sensitivities[0].id',
    ],
    [
      'sensitivity out of order',
      base({
        sensitivities: [
          { id: 'milk', level: 'strict' },
          { id: 'gluten', level: 'strict' },
        ],
      }),
      'badOrder',
      'sensitivities[1]',
    ],
    [
      'duplicate sensitivity',
      base({
        sensitivities: [
          { id: 'milk', level: 'strict' },
          { id: 'milk', level: 'allergy' },
        ],
      }),
      'badOrder',
      'sensitivities[1]',
    ],
    [
      'extra key in a sensitivity',
      base({ sensitivities: [{ id: 'milk', level: 'strict', x: 1 }] }),
      'badShape',
      'sensitivities[0]',
    ],
    [
      'excluded foods unsorted',
      base({ excludedFoodIds: ['f-rice', 'f-bread'] }),
      'badOrder',
      'excludedFoodIds[1]',
    ],
    [
      'excluded foods duplicate',
      base({ excludedFoodIds: ['f-rice', 'f-rice'] }),
      'badOrder',
      'excludedFoodIds[1]',
    ],
    [
      'excluded food id malformed',
      base({ excludedFoodIds: ['F RICE'] }),
      'badId',
      'excludedFoodIds[0]',
    ],
    [
      'too many excluded foods',
      base({
        excludedFoodIds: Array.from({ length: 201 }, (_, i) => `f-${String(i).padStart(3, '0')}`),
      }),
      'tooMany',
      'excludedFoodIds',
    ],
    ['cap above 7', base({ smallOkWeeklyCap: 8 }), 'outOfBounds', 'smallOkWeeklyCap'],
    ['cap not an integer', base({ smallOkWeeklyCap: 1.5 }), 'outOfBounds', 'smallOkWeeklyCap'],
    ['cap negative', base({ smallOkWeeklyCap: -1 }), 'outOfBounds', 'smallOkWeeklyCap'],
    ['cap a string', base({ smallOkWeeklyCap: '2' }), 'badShape', 'smallOkWeeklyCap'],
    ['unknown avoid tag', base({ avoidTags: ['pasta'] }), 'badCode', 'avoidTags[0]'],
    [
      'avoid tags out of order',
      base({ avoidTags: ['fried', 'spicy'] }),
      'badOrder',
      'avoidTags[1]',
    ],
    ['slot not choosable', base({ personalSlots: ['preWorkout'] }), 'badCode', 'personalSlots[0]'],
    [
      'slots out of order',
      base({ personalSlots: ['supper', 'breakfast'] }),
      'badOrder',
      'personalSlots[1]',
    ],
    ['taste ref malformed', base({ taste: { 'r-1': 'like' } }), 'badRef', 'taste'],
    [
      'taste uppercase uuid',
      base({ taste: { 'ABCDEF00-0000-4000-8000-000000000000': 'like' } }),
      'badRef',
      'taste',
    ],
    ['taste bad bank ref', base({ taste: { 'bank:Bad Id': 'like' } }), 'badRef', 'taste'],
    ['taste bad rating', base({ taste: { [H0]: 'meh' } }), 'badCode', 'taste'],
    ['taste not an object', base({ taste: [] }), 'badShape', 'taste'],
    [
      'onboarding bad status',
      base({ onboarding: { status: 'maybe', done: [] } }),
      'badCode',
      'onboarding.status',
    ],
    [
      'onboarding unknown step',
      base({ onboarding: { status: 'new', done: ['x'] } }),
      'badCode',
      'onboarding.done[0]',
    ],
    [
      'onboarding steps out of order',
      base({ onboarding: { status: 'new', done: ['avoid', 'allergies'] } }),
      'badOrder',
      'onboarding.done[1]',
    ],
  ])('%s gives exactly one issue', (_name, doc, code, path) => {
    expect(issues(doc).map((i) => ({ code: i.code, path: i.path }))).toEqual([{ code, path }]);
  });

  it('1,001 taste refs give exactly one issue', () => {
    const taste = Object.fromEntries(
      Array.from({ length: FOOD_PREFS_BOUNDS.maxTaste + 1 }, (_, i) => [
        `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        'like',
      ]),
    );
    expect(issues(base({ taste }))).toEqual([
      { code: 'tooMany', path: 'taste', params: { max: 1000 } },
    ]);
  });

  it('more than maxPass `pass` ratings give exactly one issue', () => {
    const taste = Object.fromEntries(
      Array.from({ length: FOOD_PREFS_BOUNDS.maxPass + 1 }, (_, i) => [
        `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        'pass',
      ]),
    );
    expect(issues(base({ taste }))).toEqual([
      { code: 'tooMany', path: 'taste', params: { max: FOOD_PREFS_BOUNDS.maxPass } },
    ]);
  });

  it('accepts household uuids and bank refs as taste refs', () => {
    expect(issues(base({ taste: { [H1]: 'love', [bankRef(B0)]: 'pass' } }))).toEqual([]);
  });

  it('issues never echo stored text', () => {
    const r = validateFoodPrefs(
      base({ taste: { 'secret-dish': 'like' }, excludedFoodIds: ['SECRET'] }),
    );
    expect(JSON.stringify(r)).not.toMatch(/secret/i);
  });
});

describe('validateFoodPrefs on sparse arrays (total)', () => {
  /** An array of `length` with only the `at` entries set: every other index is a hole. */
  const sparse = (length: number, at: Readonly<Record<number, unknown>>): unknown[] => {
    const a = new Array<unknown>(length);
    for (const [i, v] of Object.entries(at)) a[Number(i)] = v;
    return a;
  };

  it.each([
    [
      'sensitivities',
      base({ sensitivities: sparse(2, { 1: { id: 'gluten', level: 'strict' } }) }),
      'sensitivities[0]',
    ],
    [
      'excludedFoodIds',
      base({ excludedFoodIds: sparse(3, { 0: 'f-a', 2: 'f-c' }) }),
      'excludedFoodIds[1]',
    ],
    ['avoidTags', base({ avoidTags: sparse(2, { 0: 'spicy' }) }), 'avoidTags[1]'],
    ['personalSlots', base({ personalSlots: sparse(1, {}) }), 'personalSlots[0]'],
    [
      'onboarding.done',
      base({ onboarding: { status: 'new', done: sparse(2, { 1: 'avoid' }) } }),
      'onboarding.done[0]',
    ],
  ])('a hole in %s is badShape at its index, never a throw', (_name, doc, path) => {
    expect(issues(doc)).toEqual([{ code: 'badShape', path }]);
    expect(loadFoodPrefs(doc).ok).toBe(false);
  });
});

describe('loadFoodPrefs (AC1, ADR-056)', () => {
  it('null or missing → defaults', () => {
    expect(loadFoodPrefs(null)).toEqual({ ok: true, value: defaultFoodPrefs() });
    expect(loadFoodPrefs(undefined)).toEqual({ ok: true, value: defaultFoodPrefs() });
  });

  it('round-trips any valid doc', () => {
    fc.assert(
      fc.property(foodPrefsArb, (p) => {
        expect(loadFoodPrefs(JSON.parse(JSON.stringify(p)))).toEqual({ ok: true, value: p });
      }),
      OPTS,
    );
  });

  it('an invalid doc is an error, never a silent default', () => {
    const r = loadFoodPrefs({ v: 1 });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe('invalid');
      expect(r.issues?.length).toBeGreaterThan(0);
    }
    expect(loadFoodPrefs('x').ok).toBe(false);
    expect(loadFoodPrefs({}).ok).toBe(false);
  });
});
