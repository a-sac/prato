/* eslint-disable @typescript-eslint/no-non-null-assertion -- results the test just built */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { choosePacks } from '../grocery/packs';
import { PRICE_BOUNDS } from './bounds';
import { clearMixCache, coverLine, type CoverCandidate } from './cover';

const RUN = { numRuns: 200, seed: 61_001 } as const;

function cand(
  id: string,
  packSize: number,
  priceCents: number,
  extra: Partial<CoverCandidate> = {},
): CoverCandidate {
  return { id, unit: 'g', packSize, loose: false, priceCents, spread: 0.1, promo: null, ...extra };
}
const loose = (id: string, priceCents: number, extra: Partial<CoverCandidate> = {}) =>
  cand(id, 1000, priceCents, { loose: true, ...extra });

const SIZES = [100, 150, 200, 250, 300, 500, 1000];
const candsArb = fc
  .uniqueArray(fc.constantFrom(...SIZES), { minLength: 1, maxLength: 4 })
  .chain((sizes) =>
    fc.tuple(
      ...sizes.map((s) =>
        fc.integer({ min: 20, max: 900 }).map((p) => cand(`p${String(s)}`, s, p)),
      ),
    ),
  );
const qtyArb = fc.integer({ min: 1, max: 3000 });

/** Cheapest total over all pack counts, by exhaustive search. */
function oracle(qty: number, cands: readonly CoverCandidate[]): number {
  let best = Infinity;
  const go = (i: number, got: number, cost: number): void => {
    if (cost >= best) return;
    if (got >= qty) {
      best = cost;
      return;
    }
    if (i >= cands.length) return;
    const c = cands[i]!;
    const max = Math.ceil((qty - got) / c.packSize);
    for (let n = 0; n <= max; n++) go(i + 1, got + n * c.packSize, cost + n * c.priceCents);
  };
  go(0, 0, 0);
  return best;
}

describe('coverLine examples', () => {
  it('prefers the bigger pack when cheaper in total', () => {
    const c = coverLine(600, [cand('a', 500, 150), cand('b', 1000, 250)])!;
    expect(c.cents).toBe(250);
    expect(c.picks).toEqual([{ storeProductId: 'b', size: 1000, count: 1, promo: false }]);
    expect(c.buy).toBe(1000);
    expect(c.surplus).toBe(400);
  });
  it('prefers a pack over loose when cheaper', () => {
    const c = coverLine(450, [cand('a', 500, 150), loose('l', 400)])!;
    expect(c.cents).toBe(150);
    expect(c.picks[0]?.storeProductId).toBe('a');
  });
  it('mixes sizes', () => {
    const c = coverLine(1500, [cand('a', 500, 100), cand('b', 1000, 190)])!;
    expect(c.cents).toBe(290);
    expect(c.picks.map((p) => [p.size, p.count])).toEqual([
      [500, 1],
      [1000, 1],
    ]);
  });
  it('applies the promo minimum, and loose promo only above it', () => {
    const promo = { priceCents: 100, minPacks: 3 };
    const p = coverLine(1000, [cand('a', 1000, 200, { promo })])!;
    expect(p.cents).toBe(200);
    const q = coverLine(1000, [cand('a', 1000, 400, { promo })])!;
    expect(q.cents).toBe(300);
    expect(q.picks[0]).toMatchObject({ count: 3, promo: true });
    expect(coverLine(1000, [loose('l', 400, { promo })])!.cents).toBe(400);
    expect(coverLine(3000, [loose('l', 400, { promo })])!.cents).toBe(300);
  });
  it('rounds loose units up and is null without candidates', () => {
    const c = coverLine(2.2, [loose('l', 50, { unit: 'unit' })])!;
    expect(c.buy).toBe(3);
    expect(c.cents).toBe(150);
    expect(coverLine(5, [])).toBeNull();
    expect(coverLine(0, [loose('l', 50)])).toBeNull();
  });

  it('mixes only whole-cent prices; a fractional price falls back to single sizes', () => {
    expect(coverLine(800, [cand('a', 300, 100), cand('b', 500, 150)])!.cents).toBe(250);
    const c = coverLine(800, [cand('a', 300, 100.5), cand('b', 500, 150)])!;
    expect(c.cents).toBe(300);
    expect(c.picks).toEqual([{ storeProductId: 'b', size: 500, count: 2, promo: false }]);
  });

  it('gives the same cover cold, from the memo, and after the memo grows', () => {
    fc.assert(
      fc.property(candsArb, qtyArb, qtyArb, (cands, q1, q2) => {
        clearMixCache();
        const cold = [coverLine(q1, cands), coverLine(q2, cands)];
        clearMixCache();
        coverLine(Math.min(q1, q2), cands);
        coverLine(Math.min(q1, q2), cands);
        expect([coverLine(q1, cands), coverLine(q2, cands)]).toEqual(cold);
      }),
      RUN,
    );
  });
});

describe('coverLine properties', () => {
  it('covers qty at the oracle cost and no worse than choosePacks', () => {
    fc.assert(
      fc.property(candsArb, qtyArb, (cands, qty) => {
        const c = coverLine(qty, cands)!;
        expect(c.buy).toBeGreaterThanOrEqual(qty);
        expect(c.cents).toBe(oracle(qty, cands));
        const gen = choosePacks(
          qty,
          cands.map((x) => x.packSize),
        );
        const price = new Map(cands.map((x) => [x.packSize, x.priceCents]));
        const genCost = gen.reduce((s, p) => s + p.count * (price.get(p.size) ?? 0), 0);
        expect(c.cents).toBeLessThanOrEqual(genCost);
      }),
      RUN,
    );
  });

  it('wastes less than its smallest picked pack', () => {
    fc.assert(
      fc.property(candsArb, qtyArb, (cands, qty) => {
        const c = coverLine(qty, cands)!;
        expect(c.surplus).toBeLessThan(Math.min(...c.picks.map((p) => p.size)));
        expect(c.low).toBeLessThanOrEqual(c.cents);
        expect(c.high).toBeGreaterThanOrEqual(c.cents);
      }),
      RUN,
    );
  });

  it('is non-decreasing in qty, including past the exact-search cap', () => {
    fc.assert(
      fc.property(candsArb, qtyArb, fc.integer({ min: 0, max: 400 }), (cands, q, d) => {
        expect(coverLine(q + d, cands)!.cents).toBeGreaterThanOrEqual(coverLine(q, cands)!.cents);
      }),
      RUN,
    );
    const two = [cand('a', 7, 13), cand('b', 11, 20)];
    const cap = PRICE_BOUNDS.coverExactMax;
    let prev = 0;
    for (let q = cap * 7 - 40; q < cap * 7 + 40; q++) {
      const cents = coverLine(q, two)!.cents;
      expect(cents).toBeGreaterThanOrEqual(prev);
      prev = cents;
    }
  });

  it('scales with prices and never gets worse with more candidates', () => {
    fc.assert(
      fc.property(candsArb, qtyArb, fc.integer({ min: 2, max: 5 }), (cands, qty, k) => {
        const a = coverLine(qty, cands)!;
        const b = coverLine(
          qty,
          cands.map((x) => ({ ...x, priceCents: x.priceCents * k })),
        )!;
        expect(b.cents).toBe(a.cents * k);
        expect(b.picks).toEqual(a.picks);
        expect(b.low).toBeCloseTo(a.low * k, 6);
        expect(b.high).toBeCloseTo(a.high * k, 6);
        const more = coverLine(qty, [...cands, loose('l', 300)])!;
        expect(more.cents).toBeLessThanOrEqual(a.cents);
      }),
      RUN,
    );
  });

  it('does not depend on candidate order', () => {
    fc.assert(
      fc.property(candsArb, qtyArb, (cands, qty) => {
        expect(coverLine(qty, [...cands].reverse())).toEqual(coverLine(qty, cands));
      }),
      RUN,
    );
  });

  it('resolves equal costs to the least surplus', () => {
    const c = coverLine(250, [cand('a', 300, 100), cand('b', 500, 100)])!;
    expect(c.cents).toBe(100);
    expect(c.buy).toBe(300);
    expect(c.surplus).toBe(50);
    expect(c.picks).toEqual([{ storeProductId: 'a', size: 300, count: 1, promo: false }]);
  });

  it('buys the minimum among all minimum-cost covers', () => {
    /** Smallest buy over every cover that reaches the oracle cost. */
    const minBuy = (qty: number, cands: readonly CoverCandidate[], cost: number): number => {
      let best = Infinity;
      const go = (i: number, got: number, spent: number): void => {
        if (spent > cost) return;
        if (got >= qty) {
          if (spent === cost) best = Math.min(best, got);
          return;
        }
        if (i >= cands.length) return;
        const c = cands[i]!;
        const max = Math.ceil((qty - got) / c.packSize);
        for (let n = 0; n <= max; n++) go(i + 1, got + n * c.packSize, spent + n * c.priceCents);
      };
      go(0, 0, 0);
      return best;
    };
    // Coarse prices make equal-cost covers with different buys common.
    const tiedArb = fc
      .uniqueArray(fc.constantFrom(...SIZES), { minLength: 2, maxLength: 4 })
      .chain((sizes) =>
        fc.tuple(
          ...sizes.map((s) =>
            fc.integer({ min: 1, max: 6 }).map((p) => cand(`p${String(s)}`, s, p * 50)),
          ),
        ),
      );
    fc.assert(
      fc.property(tiedArb, fc.integer({ min: 1, max: 1500 }), (cands, qty) => {
        const c = coverLine(qty, cands)!;
        expect(c.buy).toBe(minBuy(qty, cands, c.cents));
      }),
      RUN,
    );
  });

  it('keeps a promo cover at max(ceil(qty/size), minPacks) packs', () => {
    fc.assert(
      fc.property(qtyArb, fc.integer({ min: 1, max: 6 }), (qty, min) => {
        const c = coverLine(qty, [
          cand('a', 500, 300, { promo: { priceCents: 100, minPacks: min } }),
        ])!;
        const p = c.picks[0]!;
        if (p.promo) expect(p.count).toBe(Math.max(Math.ceil(qty / 500), min));
      }),
      RUN,
    );
  });

  it('stays fast and total with coprime sizes', () => {
    const c = coverLine(24_000, [cand('a', 997, 301), cand('b', 991, 299), cand('c', 983, 290)])!;
    expect(c.buy).toBeGreaterThanOrEqual(24_000);
  });
});
/* eslint-enable @typescript-eslint/no-non-null-assertion -- end of file */
