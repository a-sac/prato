import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays, weekStart, type IsoDate } from '../dates';
import type { GroceryContent } from '../grocery/content';
import { bumpUsage, usageScore, type ProductUsage } from '../grocery/usage';
import { hashString } from '../random';
import { validateSeasonalCalendar } from './calendar';
import { SEASONAL } from './types';
import { isSeasonalRecipe, seasonalFoodIds, seasonalSuggestion, weekMonth } from './suggest';
import type { SeasonalCalendar, SeasonalIssueCode, SeasonalItem } from './types';

const catalog = [
  { id: 'fruta-a', category: 'fruit' as const },
  { id: 'fruta-b', category: 'fruit' as const },
  { id: 'veg-a', category: 'vegetables' as const },
  { id: 'veg-a-cozido', category: 'vegetables' as const },
  { id: 'veg-b', category: 'vegetables' as const },
  { id: 'pao', category: 'cereals-tubers' as const },
  { id: 'aipo', category: 'vegetables' as const },
  { id: 'fruta-bak', category: 'fruit' as const },
  { id: 'fruta-norow', category: 'fruit' as const },
  { id: 'veg-w', category: 'vegetables' as const },
  { id: 'veg-x-cozido', category: 'vegetables' as const },
];
const grocery: GroceryContent = {
  'fruta-a': { aisle: 'produce' },
  'fruta-b': { aisle: 'produce' },
  'veg-a': { aisle: 'produce' },
  'veg-a-cozido': { aisle: 'produce', buyAs: { foodId: 'veg-a', factor: 1 } },
  'veg-b': { aisle: 'produce' },
  pao: { aisle: 'bakery' },
  aipo: { aisle: 'produce' },
  'fruta-bak': { aisle: 'bakery' },
  'veg-w': { aisle: 'produce', cookedWeight: true },
  'veg-x-cozido': { aisle: 'produce' },
};
const allergens = { aipo: ['celery'], 'fruta-a': [] };
const item = (o: Partial<SeasonalItem> & { id: string }): SeasonalItem => ({
  foodIds: ['fruta-a'],
  buy: 'fruta-a',
  phrase: 'fruta',
  months: [6, 7, 8],
  sources: ['dge-2013'],
  ...o,
});
const valid = (): Record<string, unknown> => ({
  version: 1,
  region: 'PT-continente',
  items: [
    item({ id: 'a' }),
    item({ id: 'b', foodIds: ['veg-a', 'veg-a-cozido'], buy: 'veg-a', phrase: 'verdura' }),
    item({ id: 'c', foodIds: ['veg-b'], buy: null, phrase: null, months: [1] }),
  ],
});
const run = (c: unknown) => validateSeasonalCalendar(c, catalog, grocery, allergens);
type Items = Record<string, unknown>[];
const items = (c: Record<string, unknown>): Items => c.items as Items;
const at = (c: Record<string, unknown>, i: number): Record<string, unknown> => items(c)[i] ?? {};

const buyOnly = (c: Record<string, unknown>, id: string): void => {
  at(c, 0).foodIds = [id];
  at(c, 0).buy = id;
};

const faults: [SeasonalIssueCode, string, (c: Record<string, unknown>) => void][] = [
  ['badShape', '', (c) => (c.version = 2)],
  ['badShape', 'items[0]', (c) => (items(c)[0] = 3 as never)],
  ['badId', 'items[0].id', (c) => (at(c, 0).id = 'Bad Id')],
  ['badId', 'items[1].id', (c) => (at(c, 1).id = '0')],
  ['duplicate', 'items[1].id', (c) => (at(c, 1).id = 'a')],
  ['duplicate', 'items[2].foodIds[0]', (c) => (at(c, 2).foodIds = ['fruta-a'])],
  [
    'unknownFood',
    'items[0].foodIds[0]',
    (c) => {
      at(c, 0).foodIds = ['ghost'];
      at(c, 0).buy = null;
      at(c, 0).phrase = null;
    },
  ],
  ['notProduce', 'items[2].foodIds[0]', (c) => (at(c, 2).foodIds = ['pao'])],
  ['allergen', 'items[2].foodIds[0]', (c) => (at(c, 2).foodIds = ['aipo'])],
  ['badMonths', 'items[0].months', (c) => (at(c, 0).months = [8, 6])],
  ['badMonths', 'items[0].months', (c) => (at(c, 0).months = [0, 13])],
  ['badMonths', 'items[0].months', (c) => (at(c, 0).months = [])],
  [
    'yearRound',
    'items[0].months',
    (c) => (at(c, 0).months = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
  ],
  ['badBuy', 'items[0].buy', (c) => (at(c, 0).buy = 'veg-b')],
  ['badBuy', 'items[1].buy', (c) => (at(c, 1).buy = 'veg-a-cozido')],
  [
    'badBuy',
    'items[0].buy',
    (c) => {
      buyOnly(c, 'fruta-bak');
    },
  ],
  [
    'badBuy',
    'items[0].buy',
    (c) => {
      buyOnly(c, 'fruta-norow');
    },
  ],
  [
    'badBuy',
    'items[0].buy',
    (c) => {
      buyOnly(c, 'veg-w');
    },
  ],
  [
    'badBuy',
    'items[0].buy',
    (c) => {
      buyOnly(c, 'veg-x-cozido');
    },
  ],
  ['badPhrase', 'items[0].phrase', (c) => (at(c, 0).phrase = 'Fruta')],
  ['badPhrase', 'items[0].phrase', (c) => (at(c, 0).phrase = 'f')],
  ['badPhrase', 'items[0].phrase', (c) => (at(c, 0).phrase = null)],
  ['badPhrase', 'items[2].phrase', (c) => (at(c, 2).phrase = 'verdura')],
  ['badSource', 'items[0].sources', (c) => (at(c, 0).sources = ['blog'])],
  ['badSource', 'items[0].sources', (c) => (at(c, 0).sources = [])],
];

describe('validateSeasonalCalendar', () => {
  it('accepts a valid calendar', () => {
    expect(run(valid())).toEqual({ ok: true, errors: [] });
  });
  it.each(faults)('S3 %s at %s', (code, path, mutate) => {
    const c = valid();
    mutate(c);
    const r = run(c);
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual([{ code, path }]);
  });
  it('S1 never throws on any JSON', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (v) => {
        run(v);
        run({ version: 1, region: 'PT-continente', items: [v] });
      }),
      { numRuns: 300 },
    );
  });
  it('S2 generated valid calendars are ok', () => {
    const monthsArb = fc
      .uniqueArray(fc.integer({ min: 1, max: 11 }), { minLength: 1 })
      .map((m) => m.sort((a, b) => a - b));
    fc.assert(
      fc.property(monthsArb, monthsArb, (m1, m2) => {
        const c = {
          ...valid(),
          items: [
            item({ id: 'a', months: m1 }),
            item({ id: 'b', foodIds: ['fruta-b'], buy: 'fruta-b', months: m2 }),
          ],
        };
        expect(run(c).ok).toBe(true);
      }),
      { numRuns: 200 },
    );
  });
});

const cal = (its: SeasonalItem[]): SeasonalCalendar => ({
  version: 1,
  region: 'PT-continente',
  items: its,
});
const mondayArb = fc
  .integer({ min: 0, max: 3000 })
  .map((n): IsoDate => addDays('2024-01-01', n * 7));
const itemsArb = fc
  .uniqueArray(fc.integer({ min: 0, max: 9 }), { minLength: 0, maxLength: 8 })
  .chain((ns) =>
    fc.tuple(
      ...ns.map((n) =>
        fc.uniqueArray(fc.integer({ min: 1, max: 12 }), { minLength: 1, maxLength: 11 }).map((m) =>
          item({
            id: `i${String(n)}`,
            foodIds: [`f${String(n)}`],
            buy: `f${String(n)}`,
            phrase: `p${String(n)}`,
            months: m.sort((a, b) => a - b),
          }),
        ),
      ),
    ),
  );
const usageArb = fc.array(fc.tuple(fc.integer({ min: 0, max: 9 }), fc.integer({ min: 0, max: 6 })));
const toUsage = (rows: [number, number][], week: IsoDate): Map<string, ProductUsage> => {
  const m = new Map<string, ProductUsage>();
  for (const [n, times] of rows) {
    let u: ProductUsage = { freq: 0, lastWeek: null };
    for (let i = 0; i < times; i++) u = bumpUsage(u, addDays(week, -7 * i));
    m.set(`food:f${String(n)}`, u);
  }
  return m;
};
const listArb = fc.uniqueArray(fc.integer({ min: 0, max: 9 }));

describe('weekMonth / seasonalFoodIds', () => {
  it('S7 is the month of the Thursday', () => {
    fc.assert(
      fc.property(mondayArb, (mon) => {
        expect(weekStart(mon)).toBe(mon);
        expect(weekMonth(mon)).toBe(Number(addDays(mon, 3).slice(5, 7)));
      }),
      { numRuns: 200 },
    );
    expect(weekMonth('2025-09-29')).toBe(10);
    expect(weekMonth('2025-12-29')).toBe(1);
  });
  it('returns a sorted unique set', () => {
    const c = cal([
      item({ id: 'a', foodIds: ['z', 'b'], months: [7] }),
      item({ id: 'b', foodIds: ['b', 'c'], months: [7] }),
      item({ id: 'c', foodIds: ['q'], months: [8] }),
    ]);
    expect(seasonalFoodIds(c, 7)).toEqual(['b', 'c', 'z']);
    expect(seasonalFoodIds(c, 1)).toEqual([]);
  });
});

describe('seasonalSuggestion', () => {
  it('S4 S5 S6 holds', () => {
    fc.assert(
      fc.property(
        itemsArb,
        mondayArb,
        listArb,
        usageArb,
        fc.integer(),
        (its, week, list, urows, seed) => {
          const c = cal(its);
          const onList = new Set(list.map((n) => `food:f${String(n)}`));
          const usage = toUsage(urows, week);
          const s = seasonalSuggestion({ cal: c, week, onList, usage });
          if (s) {
            const it = its.find((i) => i.id === s.itemId);
            expect(it?.months).toContain(weekMonth(week));
            expect(onList.has(s.key)).toBe(false);
            const u = usage.get(s.key);
            if (u !== undefined) expect(usageScore(u, week)).toBeLessThan(SEASONAL.habitual);
            expect(s.key).toBe(`food:${it?.buy ?? ''}`);
          }
          // deterministic and order-invariant
          const shuffled = [...its].sort(
            (a, b) => ((seed ^ a.id.charCodeAt(1)) % 3) - ((seed ^ b.id.charCodeAt(1)) % 3),
          );
          const s2 = seasonalSuggestion({
            cal: cal(shuffled.reverse()),
            week,
            onList: new Set([...onList].reverse()),
            usage: new Map([...usage].reverse()),
          });
          expect(s2).toEqual(s);
          // rank stability: adding the pick to the list yields a different item or null
          if (s) {
            const s3 = seasonalSuggestion({
              cal: c,
              week,
              onList: new Set([...onList, s.key]),
              usage,
            });
            expect(s3?.itemId).not.toBe(s.itemId);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
  it('skips habitual products and null buy', () => {
    const week = '2025-07-07';
    const c = cal([
      item({ id: 'a', foodIds: ['a'], buy: 'a', phrase: 'a1', months: [7] }),
      item({ id: 'b', foodIds: ['b'], buy: null, phrase: null, months: [7] }),
    ]);
    const usage = new Map([['food:a', bumpUsage({ freq: 0, lastWeek: null }, week)]]);
    expect(seasonalSuggestion({ cal: c, week, onList: new Set(), usage })).toBeNull();
    expect(seasonalSuggestion({ cal: c, week, onList: new Set(), usage: new Map() })).toEqual({
      itemId: 'a',
      key: 'food:a',
      phrase: 'a1',
    });
  });
  it('breaks equal-hash ties by the smaller id, whatever the calendar order', () => {
    const week = '2025-07-07';
    const seen = new Map<number, string>();
    let pair: [string, string] | null = null;
    for (let n = 0; pair === null && n < 1_000_000; n += 1) {
      const id = `x${String(n)}`;
      const h = hashString(`${week}|${id}`);
      const prev = seen.get(h);
      if (prev !== undefined) pair = [prev, id];
      else seen.set(h, id);
    }
    if (pair === null) throw new Error('no hash collision found');
    const [p, q] = pair;
    const smaller = p < q ? p : q;
    const mk = (id: string) =>
      item({ id, foodIds: [`f-${id}`], buy: `f-${id}`, phrase: id, months: [7] });
    for (const order of [
      [p, q],
      [q, p],
    ] as const) {
      const s = seasonalSuggestion({
        cal: cal(order.map(mk)),
        week,
        onList: new Set(),
        usage: new Map(),
      });
      expect(s?.itemId).toBe(smaller);
    }
  });
  it('changes between weeks', () => {
    const its = [0, 1, 2, 3, 4, 5].map((n) =>
      item({
        id: `i${String(n)}`,
        foodIds: [`f${String(n)}`],
        buy: `f${String(n)}`,
        phrase: `p${String(n)}`,
        months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
      }),
    );
    const picks = new Set<string>();
    for (let w = 0; w < 8; w++) {
      const s = seasonalSuggestion({
        cal: cal(its),
        week: addDays('2025-06-02', 7 * w),
        onList: new Set(),
        usage: new Map(),
      });
      picks.add(s?.itemId ?? '');
    }
    expect(picks.size).toBeGreaterThan(1);
  });
});

describe('isSeasonalRecipe', () => {
  const r = (grams: number, servings = 2) => ({
    servings,
    ingredients: [{ key: 'x', foodId: 'melancia', grams }],
  });
  it('needs the minimum grams per serving', () => {
    const set = new Set(['melancia']);
    expect(isSeasonalRecipe(r(60), set)).toBe(true);
    expect(isSeasonalRecipe(r(59), set)).toBe(false);
    expect(isSeasonalRecipe(r(300), new Set())).toBe(false);
  });
});
