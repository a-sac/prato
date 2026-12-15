/* eslint-disable @typescript-eslint/no-non-null-assertion -- indexes into arrays the test just built */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { IsoDate } from '../dates';
import { PRICE_BOUNDS } from './bounds';
import { clearlyLower, compareBasket, type CompareStore } from './compare';
import { estimateStore } from './estimate';
import type { EstimateLine, PricePoint, StoreProduct } from './types';

const RUN = { numRuns: 200, seed: 61_002 } as const;
const TODAY = '2026-06-15' as IsoDate;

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
function prod(id: string, key: string, packSize: number): StoreProduct {
  return { id, key, unit: 'g', packSize, loose: false, archived: false };
}
function line(id: string, key: string, qty: number | null): EstimateLine {
  return { id, key, unit: 'g', qty };
}
/** A store selling one 500 g pack of each key at the given price. */
function store(id: string, prices: Record<string, number>): CompareStore {
  const storeProducts: StoreProduct[] = [];
  const points: PricePoint[] = [];
  for (const [k, c] of Object.entries(prices)) {
    storeProducts.push(prod(`${id}-${k}`, k, 500));
    points.push(pt(`${id}-${k}-p`, `${id}-${k}`, c));
  }
  return { id, storeProducts, points };
}
const flat = (n: number, v: number): number[] => Array.from({ length: n }, () => v);
const keys = (n: number): string[] =>
  Array.from({ length: n }, (_, i) => `k${String(i).padStart(2, '0')}`);
const linesOf = (ks: string[]): EstimateLine[] => ks.map((k) => line(`l-${k}`, k, 500));
const prices = (ks: string[], cents: number[]): Record<string, number> =>
  Object.fromEntries(ks.map((k, i) => [k, cents[i] ?? 100]));

const worldArb = fc.record({
  n: fc.integer({ min: 3, max: 8 }),
  a: fc.array(fc.integer({ min: 50, max: 2000 }), { minLength: 8, maxLength: 8 }),
  b: fc.array(fc.integer({ min: 50, max: 2000 }), { minLength: 8, maxLength: 8 }),
  c: fc.array(fc.integer({ min: 50, max: 2000 }), { minLength: 8, maxLength: 8 }),
});
function world(w: { n: number; a: number[]; b: number[]; c: number[] }) {
  const ks = keys(w.n);
  return {
    ks,
    lines: linesOf(ks),
    stores: [store('A', prices(ks, w.a)), store('B', prices(ks, w.b)), store('C', prices(ks, w.c))],
  };
}

describe('compareBasket verdicts', () => {
  const ks = keys(5);
  const lines = linesOf(ks);
  it('unknown noPrices / oneStore / lowCoverage', () => {
    expect(compareBasket({ lines, stores: [], today: TODAY }).verdict).toEqual({
      kind: 'unknown',
      reason: 'noPrices',
    });
    expect(
      compareBasket({
        lines,
        stores: [store('A', prices(ks, [100, 100, 100, 100, 100]))],
        today: TODAY,
      }).verdict,
    ).toEqual({ kind: 'unknown', reason: 'oneStore' });
    // A prices k0..k3, B prices k1..k4: each 80 % eligible, common = 3 of 5 lines = 0.6 -> ok.
    const A = store('A', prices(ks.slice(0, 4), [1, 1, 1, 1]));
    const B = store('B', prices(ks.slice(1), [1, 1, 1, 1]));
    expect(compareBasket({ lines, stores: [A, B], today: TODAY }).verdict.kind).not.toBe('unknown');
    // Ten lines of which five have no quantity: the common basket is 5 of 10 (< 0.6).
    const ks10 = keys(10);
    const l10 = ks10.map((k, i) => line(`l-${k}`, k, i < 5 ? 500 : null));
    const both = [store('A', prices(ks10, flat(10, 1))), store('B', prices(ks10, flat(10, 2)))];
    const r3 = compareBasket({ lines: l10, stores: both, today: TODAY });
    expect(r3.verdict).toEqual({ kind: 'unknown', reason: 'lowCoverage' });
  });
  it('cheapest with a clear gap, similar without', () => {
    const cheap = compareBasket({
      lines,
      stores: [
        store('A', prices(ks, [500, 500, 500, 500, 500])),
        store('B', prices(ks, [300, 300, 300, 300, 300])),
      ],
      today: TODAY,
    });
    expect(cheap.verdict.kind).toBe('cheapest');
    if (cheap.verdict.kind === 'cheapest') {
      expect(cheap.verdict.storeId).toBe('B');
      expect(cheap.verdict.saving.mid).toBe(1000);
      expect(cheap.verdict.saving.low).toBeGreaterThan(0);
    }
    const same = compareBasket({
      lines,
      stores: [store('A', prices(ks, flat(5, 300))), store('B', prices(ks, flat(5, 300)))],
      today: TODAY,
    });
    expect(same.verdict).toEqual({ kind: 'similar', storeIds: ['A', 'B'] });
    expect(same.split).toBeNull();
  });
  it('assumed lines never enter the common basket', () => {
    const l = [...lines, line('l-null', ks[0]!, null)];
    const r = compareBasket({
      lines: l,
      stores: [store('A', prices(ks, flat(5, 300))), store('B', prices(ks, flat(5, 200)))],
      today: TODAY,
    });
    expect(r.compared.notCompared).toEqual(['l-null']);
    expect(r.compared.ids).not.toContain('l-null');
  });
});

describe('split', () => {
  it('suggests a split worth ~6 EUR and not one worth 1 EUR', () => {
    const ks = keys(40);
    const lines = linesOf(ks);
    const at = (head: number, rest: number) =>
      prices(
        ks,
        Array.from({ length: 40 }, (_, i) => (i < 10 ? head : rest)),
      );
    const P = at(160, 100);
    const r = compareBasket({
      lines,
      stores: [store('P', P), store('T', at(100, 150))],
      today: TODAY,
    });
    expect(r.verdict).toMatchObject({ kind: 'cheapest', storeId: 'P' });
    expect(r.split).toMatchObject({ primary: 'P', secondary: 'T' });
    expect(r.split!.moved).toHaveLength(10);
    const r1 = compareBasket({
      lines,
      stores: [store('P', P), store('T', at(135, 150))],
      today: TODAY,
    });
    expect(r1.verdict).toMatchObject({ kind: 'cheapest', storeId: 'P' });
    expect(r1.split).toBeNull();
  });
});

describe('compareBasket properties', () => {
  it('is invariant under store and line order', () => {
    fc.assert(
      fc.property(worldArb, (w) => {
        const x = world(w);
        const a = compareBasket({ lines: x.lines, stores: x.stores, today: TODAY });
        const b = compareBasket({
          lines: [...x.lines].reverse(),
          stores: [...x.stores].reverse(),
          today: TODAY,
        });
        expect(b).toEqual(a);
      }),
      RUN,
    );
  });
  it('cheapest implies a clear gap over every other eligible store', () => {
    fc.assert(
      fc.property(worldArb, (w) => {
        const x = world(w);
        const r = compareBasket({ lines: x.lines, stores: x.stores, today: TODAY });
        if (r.verdict.kind !== 'cheapest') return;
        const common = new Set(r.compared.ids);
        const tot = (id: string) => {
          const e = r.stores.find((s) => s.id === id)!.estimate;
          let low = 0,
            mid = 0,
            high = 0;
          for (const l of e.lines)
            if (common.has(l.id)) {
              low += l.low;
              mid += l.mid;
              high += l.high;
            }
          return { low, mid, high };
        };
        const best = tot(r.verdict.storeId);
        for (const s of r.stores) {
          if (s.id === (r.verdict as { storeId: string }).storeId || !s.eligible) continue;
          expect(clearlyLower(best, tot(s.id))).toBe(true);
        }
      }),
      RUN,
    );
  });
  it('each estimate equals estimateStore alone; a price elsewhere changes no other store', () => {
    fc.assert(
      fc.property(worldArb, (w) => {
        const x = world(w);
        const r = compareBasket({ lines: x.lines, stores: x.stores, today: TODAY });
        for (const s of x.stores) {
          const solo = estimateStore({
            lines: x.lines,
            storeProducts: s.storeProducts,
            points: s.points,
            today: TODAY,
          });
          expect(r.stores.find((c) => c.id === s.id)!.estimate).toEqual(solo);
        }
        const A2 = store(
          'A',
          prices(
            x.ks,
            w.a.map((v) => v + 7),
          ),
        );
        const r2 = compareBasket({
          lines: x.lines,
          stores: [A2, ...x.stores.slice(1)],
          today: TODAY,
        });
        expect(r2.stores[1]).toEqual(r.stores[1]);
      }),
      RUN,
    );
  });
  it('identical prices give similar and no split', () => {
    fc.assert(
      fc.property(worldArb, (w) => {
        const ks = keys(w.n);
        const r = compareBasket({
          lines: linesOf(ks),
          stores: [
            store('A', prices(ks, w.a)),
            store('B', prices(ks, w.a)),
            store('C', prices(ks, w.a)),
          ],
          today: TODAY,
        });
        expect(r.verdict).toEqual({ kind: 'similar', storeIds: ['A', 'B', 'C'] });
        expect(r.split).toBeNull();
      }),
      RUN,
    );
  });
  it('raising a store price never makes it newly cheapest', () => {
    fc.assert(
      fc.property(worldArb, fc.integer({ min: 1, max: 500 }), (w, bump) => {
        const x = world(w);
        const before = compareBasket({ lines: x.lines, stores: x.stores, today: TODAY });
        const up = store(
          'A',
          prices(
            x.ks,
            w.a.map((v) => v + bump),
          ),
        );
        const after = compareBasket({
          lines: x.lines,
          stores: [up, ...x.stores.slice(1)],
          today: TODAY,
        });
        const isA = (v: typeof before.verdict) => v.kind === 'cheapest' && v.storeId === 'A';
        if (isA(after.verdict)) expect(isA(before.verdict)).toBe(true);
      }),
      RUN,
    );
  });
  it('lowering the cheapest store never loses cheapest', () => {
    fc.assert(
      fc.property(worldArb, fc.double({ min: 0.3, max: 0.99, noNaN: true }), (w, k) => {
        const x = world(w);
        const before = compareBasket({ lines: x.lines, stores: x.stores, today: TODAY });
        if (before.verdict.kind !== 'cheapest' || before.verdict.storeId !== 'B') return;
        const down = store(
          'B',
          prices(
            x.ks,
            w.b.map((v) => Math.max(1, Math.floor(v * k))),
          ),
        );
        const after = compareBasket({
          lines: x.lines,
          stores: [x.stores[0]!, down, x.stores[2]!],
          today: TODAY,
        });
        expect(after.verdict).toMatchObject({ kind: 'cheapest', storeId: 'B' });
      }),
      RUN,
    );
  });
  it('split: above threshold, moved lines clearly cheaper, two stores, monotone in the secondary', () => {
    fc.assert(
      fc.property(worldArb, (w) => {
        const x = world(w);
        const r = compareBasket({ lines: x.lines, stores: x.stores, today: TODAY });
        if (!r.split) return;
        const prim = r.stores.find((s) => s.id === r.split!.primary)!.estimate;
        const sec = r.stores.find((s) => s.id === r.split!.secondary)!.estimate;
        expect(r.split.saving.low).toBeGreaterThanOrEqual(
          Math.max(PRICE_BOUNDS.split.minSavingCents, PRICE_BOUNDS.split.minSavingShare * prim.mid),
        );
        for (const id of r.split.moved) {
          const p = prim.lines.find((l) => l.id === id)!;
          const t = sec.lines.find((l) => l.id === id)!;
          expect(p.low).toBeGreaterThan(t.high);
        }
        expect(Object.keys(r.split).sort()).toEqual([
          'fills',
          'moved',
          'primary',
          'saving',
          'secondary',
        ]);
      }),
      RUN,
    );
  });
  it('lowering the secondary prices never removes a split', () => {
    fc.assert(
      fc.property(worldArb, (w) => {
        const x = world(w);
        const r = compareBasket({ lines: x.lines, stores: x.stores, today: TODAY });
        if (!r.split) return;
        const sid = r.split.secondary;
        const src = { A: w.a, B: w.b, C: w.c }[sid as 'A' | 'B' | 'C'];
        const lowered = store(
          sid,
          prices(
            x.ks,
            src.map((v) => Math.max(1, v - 20)),
          ),
        );
        const stores = x.stores.map((s) => (s.id === sid ? lowered : s));
        const r2 = compareBasket({ lines: x.lines, stores, today: TODAY });
        if (r2.verdict.kind === 'cheapest' && r2.verdict.storeId === r.split.primary)
          expect(r2.split).not.toBeNull();
      }),
      RUN,
    );
  });
  it('output keys stay within the allowlist (privacy)', () => {
    const allowed = new Set([
      'stores',
      'id',
      'estimate',
      'coverage',
      'eligible',
      'compared',
      'ids',
      'notCompared',
      'verdict',
      'split',
      'kind',
      'reason',
      'storeId',
      'saving',
      'low',
      'mid',
      'high',
      'storeIds',
      'primary',
      'secondary',
      'moved',
      'fills',
      'lines',
      'key',
      'unit',
      'qty',
      'buy',
      'surplus',
      'picks',
      'promo',
      'assumed',
      'stale',
      'storeProductId',
      'size',
      'count',
      'priced',
      'missing',
      'promoLines',
      'confidence',
    ]);
    const walk = (v: unknown, out: Set<string>): void => {
      if (Array.isArray(v)) for (const x of v) walk(x, out);
      else if (v && typeof v === 'object')
        for (const [k, x] of Object.entries(v)) {
          out.add(k);
          walk(x, out);
        }
    };
    fc.assert(
      fc.property(worldArb, (w) => {
        const x = world(w);
        const out = new Set<string>();
        walk(compareBasket({ lines: x.lines, stores: x.stores, today: TODAY }), out);
        for (const k of out) expect(allowed.has(k)).toBe(true);
      }),
      RUN,
    );
  });
  it('does not mutate inputs', () => {
    const x = world({
      n: 4,
      a: [100, 200, 300, 400, 1, 1, 1, 1],
      b: [90, 190, 290, 390, 1, 1, 1, 1],
      c: [1, 1, 1, 1, 1, 1, 1, 1],
    });
    const snap = JSON.stringify(x);
    compareBasket({ lines: x.lines, stores: x.stores, today: TODAY });
    expect(JSON.stringify(x)).toBe(snap);
  });
  it('skips non-positive and non-finite quantities', () => {
    const ks = keys(3);
    const lines = [...linesOf(ks), line('bad1', 'k00', 0), line('bad2', 'k00', Number.NaN)];
    const r = compareBasket({
      lines,
      stores: [store('A', prices(ks, [100, 100, 100])), store('B', prices(ks, [100, 100, 100]))],
      today: TODAY,
    });
    expect(r.compared.notCompared).toEqual([]);
  });
});

describe('perf', () => {
  it('20 stores x 300 lines x 4 candidates under 150 ms', () => {
    const ks = keys(300);
    const lines = ks.map((k, i) => line('l' + String(i), k, 100 + ((i * 37) % 900)));
    const sizes = [7, 11, 13, 17];
    const stores: CompareStore[] = Array.from({ length: 20 }, (_, s) => {
      const storeProducts: StoreProduct[] = [];
      const points: PricePoint[] = [];
      for (const k of ks)
        sizes.forEach((sz, j) => {
          const id = ['s', s, k, j].join('-');
          storeProducts.push(prod(id, k, sz * 10 + 1));
          points.push(pt(`${id}-p`, id, 100 + sz * 13 + s));
        });
      return { id: 's' + String(s), storeProducts, points };
    });
    // Best of five: the budget is for steady state, not JIT compilation or a noisy neighbour.
    let best = Infinity;
    for (let i = 0; i < 5; i++) {
      const t0 = Date.now();
      compareBasket({ lines, stores, today: TODAY });
      best = Math.min(best, Date.now() - t0);
    }
    expect(best).toBeLessThan(150);
  });
});

/* eslint-enable @typescript-eslint/no-non-null-assertion -- end of the block above */
