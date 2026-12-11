import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays, weekStart, type IsoDate } from '../dates';
import { normaliseName } from '../foods/normalise';
import { aggregateDemand } from './aggregate';
import { AISLES } from './aisles';
import { itemKeyOf } from './convert';
import {
  frequentProducts,
  guessAisle,
  productIndex,
  resolveProduct,
  suggestProducts,
  withProductAisles,
  type HouseholdProduct,
  type ProductIndex,
} from './products';
import { recurringDemand, recurringDue, type Recurring } from './recurring';
import type { GroceryFoods, ShoppingList } from './types';
import { bumpUsage, usageScore, type ProductUsage } from './usage';

const RUN = { numRuns: 200, seed: 41_001 } as const;
const TODAY: IsoDate = '2026-12-09';
const MONDAY: IsoDate = '2026-12-07';

const catalog = [
  { id: 'arroz-cru', name: 'Arroz', aliases: ['arroz agulha'] },
  { id: 'arroz-cozido', name: 'Arroz cozido', aliases: [] },
  { id: 'leite', name: 'Leite meio-gordo', aliases: ['leite'] },
  { id: 'lentilhas', name: 'Lentilhas', aliases: [] },
  { id: 'ovos', name: 'Ovos', aliases: [] },
];
const foods: GroceryFoods = new Map([
  ['arroz-cru', { name: 'Arroz', basis: 'g', aisle: 'dryGoods', packs: [500, 1000] }],
  [
    'arroz-cozido',
    {
      name: 'Arroz cozido',
      basis: 'g',
      aisle: 'dryGoods',
      buyAs: { foodId: 'arroz-cru', factor: 0.4 },
    },
  ],
  ['leite', { name: 'Leite meio-gordo', basis: 'ml', aisle: 'dairy', packs: [1000] }],
  ['lentilhas', { name: 'Lentilhas', basis: 'g', aisle: 'dryGoods' }],
  ['ovos', { name: 'Ovos', basis: 'g', aisle: 'dairy', buyUnit: 'unit', gramsEach: 60 }],
]);
const reference = [
  { name: 'Detergente da loiça', aliases: ['lava loiça'], aisle: 'household' as const },
  { name: 'Leite de limpeza', aisle: 'household' as const },
  { name: 'Leite meio-gordo', aisle: 'other' as const },
];
const none: HouseholdProduct[] = [];
const build = (household: HouseholdProduct[] = none): ProductIndex =>
  productIndex({ catalog, foods, reference, household });
const row = (key: string, extra: Partial<HouseholdProduct> = {}): HouseholdProduct => ({
  key,
  custom: null,
  usage: { freq: 0, lastWeek: null },
  recurring: null,
  ...extra,
});

const isoDate = fc.integer({ min: 0, max: 3000 }).map((n) => addDays('2024-01-01', n));
const usageArb = fc.record({
  freq: fc.double({ min: 0, max: 50, noNaN: true }),
  lastWeek: isoDate.map(weekStart),
});
const textArb = fc.stringMatching(/^[a-z]{1,10}( [a-z]{1,8})?$/);

describe('productIndex', () => {
  it('builds food keys without buyAs foods, and name keys for the rest', () => {
    const idx = build();
    expect([...idx.products.keys()].sort()).toEqual([
      'food:arroz-cru',
      'food:leite',
      'food:lentilhas',
      'food:ovos',
      'name:detergente da loica',
      'name:leite de limpeza',
      'name:leite meio gordo',
    ]);
    expect(idx.products.get('food:ovos')?.unit).toBe('unit');
    expect(idx.products.get('food:arroz-cru')?.packs).toEqual([500, 1000]);
    expect(idx.products.get('name:leite de limpeza')?.unit).toBe('unit');
  });

  it('keys equal itemKeyOf for each source', () => {
    for (const p of build().products.values()) {
      const d = p.key.startsWith('food:') ? { foodId: p.key.slice(5) } : { name: p.name };
      expect(itemKeyOf(d, foods)).toBe(p.key);
    }
  });

  it('food beats reference beats custom, and the household row keeps usage and recurring', () => {
    const usage = { freq: 3, lastWeek: MONDAY };
    const idx = build([
      row('name:leite meio gordo', {
        usage,
        custom: { name: 'Leite meio gordo', aisle: 'bakery' },
      }),
      row('name:meu produto', { custom: { name: 'Meu produto', aisle: 'bakery' }, usage }),
      row('name:arquivado', { custom: { name: 'Arquivado', aisle: 'bakery' }, archived: true }),
    ]);
    expect(idx.products.get('name:leite meio gordo')?.source).toBe('reference');
    expect(idx.products.get('name:leite meio gordo')?.aisle).toBe('other');
    expect(idx.usage.get('name:leite meio gordo')).toEqual(usage);
    expect(idx.products.get('name:meu produto')?.source).toBe('custom');
    expect(idx.products.has('name:arquivado')).toBe(false);
  });
});

describe('resolveProduct', () => {
  const idx = build([
    row('name:meu produto', { custom: { name: 'Meu produto', aisle: 'bakery' } }),
  ]);

  it('finds names and aliases, including cooked foods bought as raw', () => {
    expect(resolveProduct(idx, ' LEITE ')).toMatchObject({ existing: { key: 'food:leite' } });
    expect(resolveProduct(idx, 'arroz cozido')).toMatchObject({
      existing: { key: 'food:arroz-cru' },
    });
    expect(resolveProduct(idx, 'Lava loiça')).toMatchObject({
      existing: { key: 'name:detergente da loica' },
    });
    expect(resolveProduct(idx, 'meu produto')).toMatchObject({ existing: { source: 'custom' } });
  });

  it('proposes a new product with a guessed aisle', () => {
    expect(resolveProduct(idx, 'Detergente')).toEqual({
      new: { key: 'name:detergente', name: 'Detergente', aisle: 'household' },
    });
    expect(resolveProduct(idx, 'Zzz')).toMatchObject({ new: { aisle: 'other' } });
  });

  it('rejects empty, punctuation-only and over-long text', () => {
    for (const t of ['', '   ', '...', 'a'.repeat(61)])
      expect(resolveProduct(idx, t)).toEqual({ invalid: 'badName' });
    expect(resolveProduct(idx, 'a'.repeat(60))).toHaveProperty('new');
  });

  it('is idempotent and its new key is name:<normalised>', () => {
    fc.assert(
      fc.property(textArb, (t) => {
        const r = resolveProduct(idx, t);
        if ('new' in r) expect(r.new.key).toBe(`name:${normaliseName(t)}`);
        if ('existing' in r) {
          const again = resolveProduct(idx, r.existing.name);
          expect(again).toMatchObject({ existing: { key: r.existing.key } });
        }
      }),
      RUN,
    );
  });

  it('guessAisle is other for short or unmatched text', () => {
    expect(guessAisle(idx, 'x')).toBe('other');
    expect(guessAisle(idx, 'qqqq')).toBe('other');
  });
});

describe('usage', () => {
  it('counts a product once per week', () => {
    fc.assert(
      fc.property(usageArb, isoDate, (u, d) => {
        const once = bumpUsage(u, d);
        expect(bumpUsage(once, d)).toEqual(once);
        expect(bumpUsage(once, addDays(weekStart(d), 6))).toEqual(once);
      }),
      RUN,
    );
  });

  it('ignores a week before lastWeek', () => {
    const u = { freq: 2, lastWeek: MONDAY };
    expect(bumpUsage(u, '2026-11-20')).toBe(u);
  });

  it('decays across weeks and starts from null', () => {
    expect(bumpUsage({ freq: 0, lastWeek: null }, TODAY)).toEqual({ freq: 1, lastWeek: MONDAY });
    const next = bumpUsage({ freq: 2, lastWeek: MONDAY }, '2026-12-21');
    expect(next.lastWeek).toBe('2026-12-21');
    expect(next.freq).toBeCloseTo(2 * 0.81 + 1, 10);
  });

  it('never goes negative, buying never lowers the score, and the score only decays', () => {
    fc.assert(
      fc.property(usageArb, isoDate, fc.integer({ min: 0, max: 60 }), (u, d, n) => {
        const b = bumpUsage(u, d);
        expect(b.freq).toBeGreaterThanOrEqual(0);
        expect(usageScore(b, d)).toBeGreaterThanOrEqual(usageScore(u, d) - 1e-9);
        expect(usageScore(u, addDays(d, n))).toBeLessThanOrEqual(usageScore(u, d) + 1e-9);
      }),
      RUN,
    );
  });

  it('scores 0 when never bought', () => {
    expect(usageScore({ freq: 5, lastWeek: null }, TODAY)).toBe(0);
  });
});

describe('suggestProducts', () => {
  const weekly = { freq: 3, lastWeek: MONDAY } satisfies ProductUsage;

  it('puts a frequently bought product before an alphabetical neighbour', () => {
    const idx = build([row('food:leite', { usage: weekly })]);
    const keys = suggestProducts(idx, 'le', TODAY).map((p) => p.key);
    expect(keys.indexOf('food:leite')).toBeLessThan(keys.indexOf('food:lentilhas'));
    expect(keys).toContain('name:leite de limpeza');
  });

  it('puts an exact match first and returns nothing below the minimum', () => {
    const idx = build([row('food:lentilhas', { usage: weekly })]);
    expect(suggestProducts(idx, 'leite', TODAY)[0]?.key).toBe('food:leite');
    expect(suggestProducts(idx, 'l', TODAY)).toEqual([]);
  });

  it('orders by tier when usage is equal: exact, name prefix, word prefix', () => {
    const keys = suggestProducts(build(), 'loica', TODAY).map((p) => p.key);
    expect(keys).toEqual(['name:detergente da loica']);
    expect(suggestProducts(build(), 'arroz', TODAY).map((p) => p.key)).toEqual(['food:arroz-cru']);
  });

  it('is deterministic, bounded, and never returns excluded keys', () => {
    const idx = build([row('food:leite', { usage: weekly })]);
    fc.assert(
      fc.property(
        fc.constantFrom('le', 'ar', 'de', 'lo', 'ov', 'zz', 'leite'),
        fc.integer({ min: 0, max: 5 }),
        fc.subarray([...idx.products.keys()]),
        (q, limit, exclude) => {
          const a = suggestProducts(idx, q, TODAY, { limit, exclude });
          expect(a).toEqual(suggestProducts(idx, q, TODAY, { limit, exclude }));
          expect(a.length).toBeLessThanOrEqual(limit);
          for (const p of a) expect(exclude).not.toContain(p.key);
        },
      ),
      RUN,
    );
  });

  it('raising one product usage never moves it down', () => {
    fc.assert(
      fc.property(fc.constantFrom('le', 'de', 'ar'), usageArb, (q, u) => {
        const key = 'food:leite';
        const pos = (freq: number): number =>
          suggestProducts(build([row(key, { usage: { ...u, freq } })]), q, TODAY).findIndex(
            (p) => p.key === key,
          );
        const lo = pos(u.freq);
        const hi = pos(u.freq + 5);
        if (lo >= 0) expect(hi).toBeLessThanOrEqual(lo);
      }),
      RUN,
    );
  });

  it('frequentProducts lists only products with a score, best first', () => {
    const idx = build([
      row('food:leite', { usage: weekly }),
      row('food:ovos', { usage: { freq: 5, lastWeek: MONDAY } }),
      row('food:arroz-cru', { usage: { freq: 0, lastWeek: null } }),
    ]);
    expect(frequentProducts(idx, TODAY).map((p) => p.key)).toEqual(['food:ovos', 'food:leite']);
    expect(frequentProducts(idx, TODAY, { exclude: ['food:ovos'] }).map((p) => p.key)).toEqual([
      'food:leite',
    ]);
    expect(frequentProducts(idx, TODAY, { limit: 1 })).toHaveLength(1);
    expect(frequentProducts(build(), TODAY)).toEqual([]);
  });
});

describe('recurring', () => {
  it('is due every N weeks from the start and never before', () => {
    fc.assert(
      fc.property(
        isoDate.map(weekStart),
        fc.constantFrom(1, 2, 4 as const),
        fc.integer({ min: -20, max: 40 }),
        (from, everyWeeks, k) => {
          const r: Recurring = { everyWeeks, qty: 1, from };
          const week = addDays(from, 7 * k);
          expect(recurringDue(r, week)).toBe(k >= 0 && k % everyWeeks === 0);
          if (k >= 0)
            expect(recurringDue(r, addDays(week, 7 * everyWeeks))).toBe(recurringDue(r, week));
        },
      ),
      RUN,
    );
  });

  const rec = (everyWeeks: 1 | 2 | 4, qty: number): Recurring => ({
    everyWeeks,
    qty,
    from: MONDAY,
  });
  const idx = build([
    row('food:leite', { recurring: rec(1, 2000) }),
    row('food:ovos', { recurring: rec(2, 12) }),
    row('name:leite de limpeza', { recurring: rec(1, 1) }),
    row('name:detergente da loica', { recurring: rec(1, 1.5) }),
    row('food:lentilhas', { recurring: rec(1, 503) }),
    row('name:meu', {
      custom: { name: 'Meu', aisle: 'other' },
      archived: true,
      recurring: rec(1, 1),
    }),
  ]);

  it('emits due, valid, non-archived demand sorted by key', () => {
    expect(recurringDemand(idx, MONDAY)).toEqual([
      { foodId: 'leite', unit: 'ml', qty: 2000 },
      { foodId: 'ovos', unit: 'unit', qty: 12 },
      { name: 'Leite de limpeza', unit: 'unit', qty: 1 },
    ]);
    expect(recurringDemand(idx, '2026-12-14').map((d) => d.foodId ?? d.name)).toEqual([
      'leite',
      'Leite de limpeza',
    ]);
    expect(recurringDemand(idx, '2026-11-30')).toEqual([]);
  });

  it('lands on the product key through aggregateDemand, without q.b.', () => {
    const list = aggregateDemand(recurringDemand(idx, MONDAY), foods);
    expect(list.toCheck).toEqual([]);
    expect(list.lines.map((l) => l.item).sort()).toEqual([
      'food:leite',
      'food:ovos',
      'name:leite de limpeza',
    ]);
  });
});

describe('withProductAisles', () => {
  it('sets aisle and name of name: lines and re-sorts, changing nothing else', () => {
    const idx = build();
    const list = aggregateDemand(
      [
        { name: 'detergente da loica', unit: 'unit', qty: 1 },
        { foodId: 'lentilhas', unit: 'g', qty: 300 },
        { name: 'coisa', unit: 'unit', qty: null },
        { name: 'Leite de limpeza', unit: 'unit', qty: 2 },
      ],
      foods,
    );
    const out = withProductAisles(list, idx);
    expect(out.lines.map((l) => [l.item, l.aisle, l.name])).toEqual([
      ['food:lentilhas', 'dryGoods', 'Lentilhas'],
      ['name:detergente da loica', 'household', 'Detergente da loiça'],
      ['name:leite de limpeza', 'household', 'Leite de limpeza'],
    ]);
    expect(out.toCheck.map((l) => l.aisle)).toEqual(['other']);
    expect(withProductAisles(out, idx)).toEqual(out);
  });

  it('keeps the multiset of items and quantities', () => {
    const idx = build();
    const names = ['detergente da loica', 'leite de limpeza', 'zzz', 'qqq'];
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            name: fc.constantFrom(...names),
            qty: fc.integer({ min: 1, max: 9 }),
          }),
          { maxLength: 8 },
        ),
        (ds) => {
          const list: ShoppingList = aggregateDemand(
            ds.map((d) => ({ ...d, unit: 'unit' as const })),
            foods,
          );
          const out = withProductAisles(list, idx);
          const sig = (l: ShoppingList): string[] =>
            l.lines.map((x) => `${x.item}|${String(x.buy)}|${x.unit}`).sort();
          expect(sig(out)).toEqual(sig(list));
          expect(out.toCheck.length).toBe(list.toCheck.length);
          expect(out.atHome.length).toBe(list.atHome.length);
          for (const l of out.lines) expect(AISLES).toContain(l.aisle);
        },
      ),
      RUN,
    );
  });
});
