/* eslint-disable @typescript-eslint/no-non-null-assertion -- indexes into arrays the test just built */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { IsoDate } from '../dates';
import { listSections, type ListItem } from '../grocery/list';
import { basketLines, budgetStatus, summariseBasket, type BudgetState } from './basket';
import { compareBasket, type CompareStore } from './compare';
import type { EstimateLine, PricePoint, StoreProduct } from './types';

const RUN = { numRuns: 200, seed: 64_001 } as const;
const TODAY = '2026-06-15' as IsoDate;
const START = '2026-06-15' as IsoDate;
const NOW = Date.parse('2026-06-15T10:00:00Z');
const DAY = 86_400_000;

const itemArb: fc.Arbitrary<ListItem> = fc
  .record({
    id: fc.uuid(),
    start: fc.constantFrom<IsoDate | null>(START, '2026-06-22', null),
    check: fc.boolean(),
    checked: fc.boolean(),
    ageDays: fc.integer({ min: 0, max: 6 }),
    atHome: fc.boolean(),
    removed: fc.boolean(),
    qty: fc.option(fc.integer({ min: 1, max: 900 }), { nil: null }),
  })
  .map((r) => ({
    id: r.id,
    start: r.start,
    key: `name:${r.id.slice(0, 4)}`,
    name: 'Synthetic',
    aisle: 'dryGoods',
    unit: 'g',
    qty: r.qty,
    packs: [],
    cooked: false,
    check: r.check,
    origins: ['meal'],
    uses: [],
    checked: r.checked,
    checkedAt: NOW - r.ageDays * DAY,
    atHome: r.atHome,
    atHomeAt: 0,
    removed: r.removed,
    removedAt: 0,
  }));

describe('basketLines', () => {
  it('is the flattened sections minus "at home", invariant under item order', () => {
    fc.assert(
      fc.property(fc.array(itemArb, { maxLength: 12 }), fc.nat(), (items, k) => {
        const s = listSections(items, START, TODAY);
        const shown = [...s.aisles.flatMap((a) => a.items), ...s.toCheck, ...s.cart]
          .map((i) => i.id)
          .sort();
        const lines = basketLines(items, START, TODAY);
        expect(lines.map((l) => l.id)).toEqual(shown);
        for (const l of lines) expect(s.atHome.some((i) => i.id === l.id)).toBe(false);
        const rot = items.length === 0 ? [] : [...items.slice(k % items.length), ...items];
        const uniq = [...new Map(rot.map((i) => [i.id, i])).values()];
        expect(basketLines(uniq.reverse(), START, TODAY)).toEqual(
          basketLines(
            items.filter((i, n) => items.findIndex((j) => j.id === i.id) === n),
            START,
            TODAY,
          ),
        );
      }),
      RUN,
    );
  });

  it('counts manual items in both weeks and drops removed ones', () => {
    const base = fc.sample(itemArb, 1)[0]!;
    const manual: ListItem = {
      ...base,
      start: null,
      removed: false,
      atHome: false,
      checked: false,
    };
    expect(basketLines([manual], START, TODAY)).toHaveLength(1);
    expect(basketLines([manual], '2026-06-22', TODAY)).toHaveLength(1);
    expect(basketLines([{ ...manual, removed: true }], START, TODAY)).toHaveLength(0);
    expect(basketLines([{ ...manual, atHome: true }], START, TODAY)).toHaveLength(0);
    expect(basketLines([manual], START, TODAY)[0]).toEqual({
      id: manual.id,
      key: manual.key,
      unit: manual.unit,
      qty: manual.qty,
    });
  });
});

function pt(id: string, spId: string, priceCents: number): PricePoint {
  return {
    id,
    storeProductId: spId,
    priceCents,
    observedOn: TODAY,
    source: 'manual',
    confidence: 'high',
    promoUntil: null,
    promoMinPacks: null,
  };
}
function store(id: string, prices: Record<string, number>): CompareStore {
  const storeProducts: StoreProduct[] = [];
  const points: PricePoint[] = [];
  for (const [k, c] of Object.entries(prices)) {
    storeProducts.push({
      id: `${id}-${k}`,
      key: k,
      unit: 'g',
      packSize: 500,
      loose: false,
      archived: false,
    });
    points.push(pt(`${id}-${k}-p`, `${id}-${k}`, c));
  }
  return { id, storeProducts, points };
}
const KEYS = ['k0', 'k1', 'k2', 'k3', 'k4', 'k5'];
const lines: EstimateLine[] = KEYS.map((k) => ({ id: `l-${k}`, key: k, unit: 'g', qty: 500 }));

const worldArb = fc.record({
  stores: fc.array(
    fc.record({
      id: fc.constantFrom('A', 'B', 'C', 'D'),
      prices: fc.array(fc.option(fc.integer({ min: 50, max: 1500 }), { nil: null }), {
        minLength: 6,
        maxLength: 6,
      }),
    }),
    { minLength: 0, maxLength: 4 },
  ),
  take: fc.integer({ min: 0, max: 6 }),
  main: fc.option(fc.constantFrom('A', 'B', 'C', 'D', 'Z'), { nil: null }),
  budget: fc.option(fc.integer({ min: 1000, max: 100_000 }), { nil: null }),
});
function build(w: { stores: { id: string; prices: (number | null)[] }[]; take: number }) {
  const seen = new Set<string>();
  const stores = w.stores
    .filter((s) => !seen.has(s.id) && seen.add(s.id))
    .map((s) =>
      store(
        s.id,
        Object.fromEntries(
          KEYS.flatMap((k, i) => (s.prices[i] === null ? [] : [[k, s.prices[i]!] as const])),
        ),
      ),
    );
  return { lines: lines.slice(0, Math.max(1, w.take)), stores };
}

const ALLOWED = ['stores', 'verdict', 'split', 'reference', 'missing', 'budget'];

describe('summariseBasket', () => {
  it('keeps its invariants and is invariant under permutations', () => {
    fc.assert(
      fc.property(worldArb, fc.nat(), (w, k) => {
        const { lines: ls, stores } = build(w);
        const opts = { mainStoreId: w.main, budgetCents: w.budget };
        const a = summariseBasket(compareBasket({ lines: ls, stores, today: TODAY }), opts);
        const rs = [...stores].reverse();
        const rl = ls.length ? [...ls.slice(k % ls.length), ...ls.slice(0, k % ls.length)] : ls;
        const b = summariseBasket(compareBasket({ lines: rl, stores: rs, today: TODAY }), opts);
        expect(b).toEqual(a);
        expect(Object.keys(a).sort()).toEqual([...ALLOWED].sort());
        const ids = new Set(ls.map((l) => l.id));
        for (const m of a.missing) expect(ids.has(m)).toBe(true);
        expect([...a.missing]).toEqual([...a.missing].sort());
        if (a.reference) {
          const refStore = a.stores.find((s) => s.id === a.reference!.storeId)!;
          const main = a.stores.find((s) => s.id === w.main);
          const mainWins = main?.eligible === true;
          expect(a.reference.storeId === w.main).toBe(mainWins);
          if (!mainWins) expect(refStore.eligible).toBe(true);
        }
        if (w.budget === null || !a.reference) expect(a.budget).toBeNull();
        else expect(a.budget).not.toBeNull();
        // ordering: a live main store first, eligible before ineligible
        const live = a.stores.some((s) => s.id === w.main);
        if (live) expect(a.stores[0]!.id).toBe(w.main);
        const rest = live ? a.stores.slice(1) : a.stores;
        const firstIneligible = rest.findIndex((s) => !s.eligible);
        if (firstIneligible >= 0)
          expect(rest.slice(firstIneligible).every((s) => !s.eligible)).toBe(true);
      }),
      RUN,
    );
  });

  it('treats an unknown main store as none', () => {
    const stores = [store('A', { k0: 100 }), store('B', { k0: 900 })];
    const c = compareBasket({ lines: lines.slice(0, 1), stores, today: TODAY });
    expect(summariseBasket(c, { mainStoreId: 'Z', budgetCents: null })).toEqual(
      summariseBasket(c, { mainStoreId: null, budgetCents: null }),
    );
  });

  it('lists ids unpriced everywhere when there is no reference', () => {
    const c = compareBasket({ lines: lines.slice(0, 2), stores: [store('A', {})], today: TODAY });
    const s = summariseBasket(c, { mainStoreId: null, budgetCents: 5000 });
    expect(s.reference).toBeNull();
    expect(s.budget).toBeNull();
    expect(s.missing).toEqual(['l-k0', 'l-k1']);
    expect(s.verdict).toEqual({ kind: 'unknown', reason: 'noPrices' });
  });

  it('prefers the cheapest verdict store over main when main is not eligible', () => {
    const stores = [
      store('A', { k0: 100, k1: 100 }),
      store('B', { k0: 900, k1: 900 }),
      store('M', {}),
    ];
    const c = compareBasket({ lines: lines.slice(0, 2), stores, today: TODAY });
    const s = summariseBasket(c, { mainStoreId: 'M', budgetCents: null });
    expect(s.stores[0]!.id).toBe('M');
    expect(s.reference?.storeId).toBe('A');
  });
});

const ORDER: BudgetState[] = ['over', 'near', 'withinSoFar', 'within'];
const rangeArb = fc
  .tuple(
    fc.integer({ min: 0, max: 50_000 }),
    fc.integer({ min: 0, max: 5000 }),
    fc.integer({ min: 0, max: 5000 }),
  )
  .map(([low, a, b]) => ({ low, mid: low + a, high: low + a + b }));

describe('budgetStatus', () => {
  it('is total, exclusive and consistent with the spec', () => {
    fc.assert(
      fc.property(
        rangeArb,
        fc.integer({ min: 0, max: 3 }),
        fc.integer({ min: 1000, max: 100_000 }),
        (r, missing, budget) => {
          const s = budgetStatus(r, missing, budget);
          expect(s.status === 'over').toBe(r.low > budget);
          expect(s.status === 'near').toBe(r.low <= budget && budget < r.high);
          if (r.high <= budget) expect(s.status).toBe(missing > 0 ? 'withinSoFar' : 'within');
          if (s.status === 'over') {
            expect(s.over).toEqual({
              low: r.low - budget,
              mid: r.mid - budget,
              high: r.high - budget,
            });
            expect(s.over!.low).toBeGreaterThan(0);
            expect(s.over!.mid).toBeGreaterThan(0);
            expect(s.over!.high).toBeGreaterThan(0);
          } else expect(s.over).toBeNull();
        },
      ),
      RUN,
    );
  });

  it('never gets worse when the budget rises, and a missing line never makes it "within"', () => {
    fc.assert(
      fc.property(
        rangeArb,
        fc.integer({ min: 0, max: 3 }),
        fc.integer({ min: 1000, max: 100_000 }),
        fc.integer({ min: 0, max: 50_000 }),
        (r, missing, budget, extra) => {
          const rank = (b: number) => {
            const s = budgetStatus(r, missing, b).status;
            return s === 'within' ? 3 : s === 'withinSoFar' ? 2 : ORDER.indexOf(s);
          };
          expect(rank(budget + extra)).toBeGreaterThanOrEqual(rank(budget));
          if (budgetStatus(r, missing, budget).status === 'withinSoFar')
            expect(budgetStatus(r, missing + 1, budget).status).not.toBe('within');
        },
      ),
      RUN,
    );
  });
});

/* eslint-enable @typescript-eslint/no-non-null-assertion -- end of fixture indexing */
