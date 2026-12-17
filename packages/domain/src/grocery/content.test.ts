import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { groceryFoods, validateGroceryContent } from './content';

const catalog = [
  { id: 'f-raw', name: 'Raw', basis: 'g' as const },
  { id: 'f-cooked', name: 'Cooked', basis: 'g' as const },
  { id: 'f-oil', name: 'Oil', basis: 'ml' as const, densityGPerMl: 0.9 },
];
const valid = (): Record<string, Record<string, unknown>> => ({
  'f-raw': { aisle: 'dryGoods', packs: [500, 1000], buyUnit: 'unit', gramsEach: 100 },
  'f-cooked': { aisle: 'dryGoods', buyAs: { foodId: 'f-raw', factor: 0.4 } },
  'f-oil': { aisle: 'dryGoods', cookedWeight: true },
});

type Doc = Record<string, Record<string, unknown>>;
const at = (d: Doc, id: string): Record<string, unknown> => d[id] ?? {};

type Mut = [string, string, string, (d: Record<string, Record<string, unknown>>) => unknown];
const mutators: Mut[] = [
  ['unknownKey', 'f-oil.extra', 'extra key', (d) => (at(d, 'f-oil').extra = 1)],
  ['missingFood', 'f-oil', 'removed', (d) => delete d['f-oil']],
  ['unknownFood', 'ghost', 'extra food', (d) => (d.ghost = { aisle: 'other' })],
  ['badAisle', 'f-oil.aisle', 'aisle', (d) => (at(d, 'f-oil').aisle = 'moon')],
  ['badUnit', 'f-oil.buyUnit', 'unit', (d) => (at(d, 'f-oil').buyUnit = 'kg')],
  ['badPack', 'f-raw.packs[0]', 'fraction', (d) => (at(d, 'f-raw').packs = [1.5, 1000])],
  ['badPack', 'f-raw.packs[0]', 'zero', (d) => (at(d, 'f-raw').packs = [0])],
  ['badPack', 'f-raw.packs[1]', 'dup', (d) => (at(d, 'f-raw').packs = [500, 500])],
  ['badPack', 'f-raw.packs', 'five', (d) => (at(d, 'f-raw').packs = [1, 2, 3, 4, 5])],
  [
    'badFactor',
    'f-cooked.buyAs.factor',
    'low',
    (d) => (at(d, 'f-cooked').buyAs = { foodId: 'f-raw', factor: 0.1 }),
  ],
  [
    'buyAsChain',
    'f-cooked.buyAs.foodId',
    'self',
    (d) => (at(d, 'f-cooked').buyAs = { foodId: 'f-cooked', factor: 1 }),
  ],
  [
    'buyAsChain',
    'f-cooked.buyAs.foodId',
    'unknown',
    (d) => (at(d, 'f-cooked').buyAs = { foodId: 'nope', factor: 1 }),
  ],
  [
    'buyAsChain',
    'f-cooked.buyAs.foodId',
    'chain',
    (d) => (at(d, 'f-raw').buyAs = { foodId: 'f-oil', factor: 1 }),
  ],
  ['badGramsEach', 'f-raw.gramsEach', 'big', (d) => (at(d, 'f-raw').gramsEach = 5000)],
  ['unitNeedsGramsEach', 'f-raw.buyUnit', 'no grams', (d) => delete at(d, 'f-raw').gramsEach],
  ['badShape', 'f-oil', 'not object', (d) => ((d as Record<string, unknown>)['f-oil'] = 3)],
  ['badShape', 'f-oil.cookedWeight', 'not bool', (d) => (at(d, 'f-oil').cookedWeight = 'yes')],
];

describe('validateGroceryContent (AC10)', () => {
  it('accepts a valid document', () => {
    expect(validateGroceryContent(valid(), catalog)).toEqual({ ok: true, errors: [] });
  });
  it.each(mutators)('%s at %s (%s)', (code, path, _n, mutate) => {
    const d = valid();
    mutate(d);
    expect(validateGroceryContent(d, catalog).errors).toEqual([{ code, path }]);
  });
  it('rejects non-objects', () => {
    for (const v of [null, [], 'x', 3]) {
      expect(validateGroceryContent(v, catalog).errors).toEqual([{ code: 'badShape', path: '' }]);
    }
  });
  it('never throws on arbitrary JSON', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (v) => {
        expect(typeof validateGroceryContent(v, catalog).ok).toBe('boolean');
      }),
      { numRuns: 200, seed: 40_031 },
    );
  });
});

describe('groceryFoods', () => {
  it('joins catalog name and density and skips foods without a line', () => {
    const d = valid();
    delete d['f-oil'];
    const foods = groceryFoods(catalog, d as never);
    expect([...foods.keys()]).toEqual(['f-raw', 'f-cooked']);
    expect(foods.get('f-raw')).toMatchObject({ name: 'Raw', basis: 'g', packs: [500, 1000] });
    const all = groceryFoods(catalog, valid() as never);
    expect(all.get('f-oil')?.densityGPerMl).toBe(0.9);
  });
});
