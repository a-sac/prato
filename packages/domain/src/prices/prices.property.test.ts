/* eslint-disable @typescript-eslint/no-non-null-assertion -- indexes into arrays the test just built */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays, type IsoDate } from '../dates';
import { displayRange, parseEuroCents } from './display';
import { effectivePrice, isStale, SPREAD } from './effective';
import { estimateStore } from './estimate';
import type { ConfidenceLevel, PricePoint, PriceSource, StoreProduct } from './types';
import { compareUnitPrice, unitPrice } from './unit-price';
import { priceJump, SOURCE_CAPS, validatePricePoint } from './validate';

const RUN = { numRuns: 200, seed: 60_001 } as const;
const TODAY = '2026-06-15' as IsoDate;
const LEVELS: ConfidenceLevel[] = ['high', 'medium', 'low'];
const RANK = { high: 2, medium: 1, low: 0 } as const;

const level = fc.constantFrom(...LEVELS);
const ageArb = fc.integer({ min: 0, max: 365 });

function point(
  id: string,
  sp: string,
  age: number,
  priceCents: number,
  confidence: ConfidenceLevel = 'high',
  promo: { until: number; min: number } | null = null,
): PricePoint {
  const observedOn = addDays(TODAY, -age);
  return {
    id,
    storeProductId: sp,
    priceCents,
    observedOn,
    source: 'manual',
    confidence,
    promoUntil: promo ? addDays(observedOn, promo.until) : null,
    promoMinPacks: promo ? promo.min : null,
  };
}

const pointArb = fc
  .record({
    id: fc.uuid(),
    age: ageArb,
    price: fc.integer({ min: 1, max: 100_000 }),
    c: level,
  })
  .map((r) => point(r.id, 'sp', r.age, r.price, r.c));

function sp(id: string, key: string, unit: 'g' | 'ml' | 'unit', packSize: number, extra = {}) {
  return { id, key, unit, packSize, loose: false, archived: false, ...extra } as StoreProduct;
}

describe('unit price', () => {
  it('is invariant under scaling price and pack by k', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5000 }),
        fc.integer({ min: 1, max: 1000 }),
        fc.integer({ min: 1, max: 20 }),
        fc.constantFrom('g', 'ml', 'unit' as const),
        (price, pack, k, unit) => {
          const a = unitPrice({ priceCents: price, packSize: pack, unit, loose: false });
          const b = unitPrice({ priceCents: price * k, packSize: pack * k, unit, loose: false });
          expect(b.cents).toBeCloseTo(a.cents, 6);
        },
      ),
      RUN,
    );
  });

  it('increases with price and decreases with pack size', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5000 }), fc.integer({ min: 1, max: 1000 }), (p, s) => {
        const u = (price: number, pack: number) =>
          unitPrice({ priceCents: price, packSize: pack, unit: 'g', loose: false }).cents;
        expect(u(p + 1, s)).toBeGreaterThan(u(p, s));
        expect(u(p, s + 1)).toBeLessThan(u(p, s));
      }),
      RUN,
    );
  });

  it('converts g, ml and unit; loose is the shelf price', () => {
    expect(unitPrice({ priceCents: 189, packSize: 500, unit: 'g', loose: false })).toEqual({
      cents: 378,
      per: 'kg',
    });
    expect(unitPrice({ priceCents: 100, packSize: 250, unit: 'ml', loose: false }).per).toBe('l');
    expect(unitPrice({ priceCents: 300, packSize: 6, unit: 'unit', loose: false })).toEqual({
      cents: 50,
      per: 'unit',
    });
    expect(unitPrice({ priceCents: 499, packSize: 7, unit: 'g', loose: true })).toEqual({
      cents: 499,
      per: 'kg',
    });
  });

  it('compares antisymmetrically, transitively, and null across dimensions', () => {
    const upArb = fc.record({
      cents: fc.integer({ min: 0, max: 99 }),
      per: fc.constant('kg' as const),
    });
    fc.assert(
      fc.property(upArb, upArb, upArb, (a, b, c) => {
        expect(compareUnitPrice(a, b)).toBe(-(compareUnitPrice(b, a) as number) || 0);
        if (compareUnitPrice(a, b)! <= 0 && compareUnitPrice(b, c)! <= 0)
          expect(compareUnitPrice(a, c)!).toBeLessThanOrEqual(0);
      }),
      RUN,
    );
    expect(compareUnitPrice({ cents: 1, per: 'kg' }, { cents: 1, per: 'l' })).toBeNull();
  });
});

describe('effectivePrice', () => {
  it('is invariant under permutation', () => {
    fc.assert(
      fc.property(fc.array(pointArb, { maxLength: 8 }), fc.nat(), (pts, r) => {
        const rot = pts.map((_, i) => pts[(i + r) % pts.length]!);
        expect(effectivePrice(rot, TODAY)).toEqual(effectivePrice(pts, TODAY));
      }),
      RUN,
    );
  });

  it('ignores older and promo points when choosing the regular one', () => {
    fc.assert(
      fc.property(fc.array(pointArb, { minLength: 1, maxLength: 6 }), (pts) => {
        const base = effectivePrice(pts, TODAY);
        if (!base) return;
        const older = point('zz-old', 'sp', base.ageDays + 1, 1, 'high');
        const promo = point('zz-promo', 'sp', 0, 1, 'high', { until: 10, min: 1 });
        const e = effectivePrice([...pts, older, promo], TODAY);
        expect(e?.point).toEqual(base.point);
        expect(e?.promo?.id).toBe('zz-promo');
      }),
      RUN,
    );
  });

  it('ignores future and over-a-year-old points', () => {
    expect(effectivePrice([point('a', 'sp', -1, 100)], TODAY)).toBeNull();
    expect(effectivePrice([point('a', 'sp', 366, 100)], TODAY)).toBeNull();
    expect(effectivePrice([point('a', 'sp', 365, 100)], TODAY)?.point.id).toBe('a');
  });

  it('keeps spread in [0.03, 0.5], rising with age and lower confidence', () => {
    fc.assert(
      fc.property(level, ageArb, (c, age) => {
        const e = effectivePrice([point('a', 'sp', age, 100, c)], TODAY)!;
        const e2 = effectivePrice([point('a', 'sp', Math.min(365, age + 1), 100, c)], TODAY)!;
        expect(e.spread).toBeGreaterThanOrEqual(0.03);
        expect(e.spread).toBeLessThanOrEqual(0.5);
        expect(e2.spread).toBeGreaterThanOrEqual(e.spread);
        expect(e.spread).toBeGreaterThanOrEqual(SPREAD[c]);
      }),
      RUN,
    );
  });

  it('derives confidence, freshness and staleness', () => {
    const at = (age: number, c: ConfidenceLevel) =>
      effectivePrice([point('a', 'sp', age, 100, c)], TODAY)!;
    expect(at(0, 'high').confidence).toBe('high');
    expect(at(90, 'high').confidence).toBe('high');
    expect(at(120, 'high').confidence).toBe('medium');
    expect(at(0, 'medium').confidence).toBe('medium');
    expect(at(0, 'low').confidence).toBe('low');
    expect(at(30, 'high').freshness).toBe('fresh');
    expect(at(31, 'high').freshness).toBe('aging');
    expect(at(91, 'high').freshness).toBe('stale');
    expect(isStale(at(91, 'high'))).toBe(true);
    expect(isStale(at(0, 'low'))).toBe(true);
    expect(isStale(at(5, 'high'))).toBe(false);
  });

  it('breaks ties by confidence then id; expired promos are never regular', () => {
    const a = point('b', 'sp', 3, 100, 'medium');
    const b = point('c', 'sp', 3, 200, 'high');
    const c = point('a', 'sp', 3, 300, 'high');
    expect(effectivePrice([a, b, c], TODAY)?.point.id).toBe('a');
    const expired = point('p', 'sp', 30, 50, 'high', { until: 10, min: 1 });
    const e = effectivePrice([a, expired], TODAY)!;
    expect(e.point.id).toBe('b');
    expect(e.promo).toBeNull();
    expect(effectivePrice([expired], TODAY)).toBeNull();
  });
});

describe('estimateStore', () => {
  const products = [sp('s1', 'food:rice', 'g', 1000), sp('s2', 'name:soap', 'unit', 2)];
  const points = [point('p1', 's1', 2, 200), point('p2', 's2', 40, 300, 'medium')];
  const lineArb = fc.record({
    id: fc.uuid(),
    key: fc.constantFrom('food:rice', 'name:soap', 'food:none'),
    unit: fc.constantFrom('g', 'unit' as const),
    qty: fc.oneof(fc.integer({ min: 1, max: 5000 }), fc.constant(null)),
  });

  it('computes a range with missing and assumed lines', () => {
    const r = estimateStore({
      lines: [
        { id: 'l1', key: 'food:rice', unit: 'g', qty: 500 },
        { id: 'l2', key: 'name:soap', unit: 'unit', qty: null },
        { id: 'l3', key: 'food:none', unit: 'g', qty: 100 },
      ],
      storeProducts: products,
      points,
      today: TODAY,
    });
    expect(r.priced).toBe(2);
    expect(r.missing.map((m) => m.key)).toEqual(['food:none']);
    expect(r.assumed).toBe(1);
    expect(r.mid).toBeCloseTo(200 + 300, 6);
    expect(r.low).toBeLessThan(r.mid);
    expect(r.high).toBeGreaterThan(r.mid);
  });

  it('is ordered, permutation-invariant and monotone', () => {
    fc.assert(
      fc.property(fc.array(lineArb, { maxLength: 8 }), lineArb, fc.nat(), (lines, extra, r) => {
        const run = (l: typeof lines) =>
          estimateStore({ lines: l, storeProducts: products, points, today: TODAY });
        const e = run(lines);
        expect(e.low).toBeGreaterThanOrEqual(0);
        expect(e.low).toBeLessThanOrEqual(e.mid + 1e-9);
        expect(e.mid).toBeLessThanOrEqual(e.high + 1e-9);
        const rot = lines.map((_, i) => lines[(i + r) % lines.length]!);
        expect(lines.length).toBe(rot.length);
        expect(run(rot)).toEqual(e);
        const more = run([...lines, extra]);
        expect(more.low).toBeGreaterThanOrEqual(e.low - 1e-9);
        expect(more.mid).toBeGreaterThanOrEqual(e.mid - 1e-9);
        expect(more.high).toBeGreaterThanOrEqual(e.high - 1e-9);
        expect(e.priced + e.missing.length).toBe(lines.length);
        expect(e.lines.map((l) => l.id)).toEqual([...e.lines.map((l) => l.id)].sort());
      }),
      RUN,
    );
  });

  it('is bit-identical under any permutation of lines, products and points', () => {
    const multi = [
      sp('s1', 'food:rice', 'g', 1000),
      sp('s3', 'food:rice', 'g', 500),
      sp('s4', 'food:rice', 'g', 250),
      sp('s2', 'name:soap', 'unit', 2),
      sp('s5', 'name:soap', 'unit', 1),
    ];
    const pts = [
      point('p1', 's1', 2, 200),
      point('p1b', 's1', 9, 190, 'medium'),
      point('p3', 's3', 4, 120),
      point('p4', 's4', 1, 70),
      point('p4b', 's4', 3, 70, 'low'),
      point('p2', 's2', 40, 300, 'medium'),
      point('p5', 's5', 5, 160),
    ];
    const inputArb = fc
      .tuple(fc.array(lineArb, { maxLength: 8 }), fc.constant(multi), fc.constant(pts))
      .chain(([l, sps, ps]) =>
        fc.tuple(
          fc.shuffledSubarray(l, { minLength: l.length, maxLength: l.length }),
          fc.shuffledSubarray(sps, { minLength: sps.length, maxLength: sps.length }),
          fc.shuffledSubarray(ps, { minLength: ps.length, maxLength: ps.length }),
          fc.constant(l),
          fc.constant(sps),
          fc.constant(ps),
        ),
      );
    fc.assert(
      fc.property(inputArb, ([l2, s2, p2, l, sps, ps]) => {
        const a = estimateStore({ lines: l, storeProducts: sps, points: ps, today: TODAY });
        const b = estimateStore({ lines: l2, storeProducts: s2, points: p2, today: TODAY });
        expect(b).toEqual(a);
      }),
      RUN,
    );
  });

  it('keeps low and high monotone with one candidate per line', () => {
    fc.assert(
      fc.property(
        fc.array(lineArb, { maxLength: 6 }),
        lineArb,
        fc.integer({ min: 0, max: 3000 }),
        (lines, extra, d) => {
          const run = (l: typeof lines) =>
            estimateStore({ lines: l, storeProducts: products, points, today: TODAY });
          const base = run(lines);
          const withExtra = run([...lines, extra]);
          expect(withExtra.low).toBeGreaterThanOrEqual(base.low - 1e-9);
          expect(withExtra.high).toBeGreaterThanOrEqual(base.high - 1e-9);
          const bumped = lines.map((l, i) =>
            i === 0 && l.qty !== null ? { ...l, qty: l.qty + d } : l,
          );
          const up = run(bumped);
          expect(up.low).toBeGreaterThanOrEqual(base.low - 1e-9);
          expect(up.high).toBeGreaterThanOrEqual(base.high - 1e-9);
        },
      ),
      RUN,
    );
  });

  it('orders missing by key then id, whatever the input order', () => {
    const ids = ['m9', 'm2', 'm5', 'm1'];
    const mk = (key: string, id: string) => ({ id, key, unit: 'g' as const, qty: 100 });
    fc.assert(
      fc.property(
        fc.shuffledSubarray(
          [...ids.map((i) => mk('food:zzz', i)), ...ids.map((i) => mk('food:aaa', `a${i}`))],
          { minLength: 8, maxLength: 8 },
        ),
        (lines) => {
          const r = estimateStore({ lines, storeProducts: [], points: [], today: TODAY });
          expect(r.missing).toEqual([
            ...[...ids].sort().map((i) => ({ id: `a${i}`, key: 'food:aaa' })),
            ...[...ids].sort().map((i) => ({ id: i, key: 'food:zzz' })),
          ]);
        },
      ),
      RUN,
    );
  });

  it('is monotone in qty', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5000 }), fc.integer({ min: 0, max: 5000 }), (q, d) => {
        const run = (qty: number) =>
          estimateStore({
            lines: [{ id: 'l4', key: 'food:rice', unit: 'g', qty }],
            storeProducts: products,
            points,
            today: TODAY,
          });
        expect(run(q + d).mid).toBeGreaterThanOrEqual(run(q).mid - 1e-9);
      }),
      RUN,
    );
  });

  it('skips archived products and points of other products; never borrows', () => {
    const r = estimateStore({
      lines: [{ id: 'l5', key: 'food:rice', unit: 'g', qty: 500 }],
      storeProducts: [sp('s1', 'food:rice', 'g', 1000, { archived: true })],
      points: [...points, point('p9', 'other-store-product', 1, 1)],
      today: TODAY,
    });
    expect(r.priced).toBe(0);
    expect(r.missing.map((m) => m.key)).toEqual(['food:rice']);
    expect(r.mid).toBe(0);
    expect(r.confidence).toBe('low');
    const unitMismatch = estimateStore({
      lines: [{ id: 'l6', key: 'food:rice', unit: 'ml', qty: 500 }],
      storeProducts: products,
      points,
      today: TODAY,
    });
    expect(unitMismatch.missing.map((m) => m.key)).toEqual(['food:rice']);
  });

  it('rounds to store packs, reports lines and reproduces linear loose totals', () => {
    const r = estimateStore({
      lines: [{ id: 'z', key: 'food:rice', unit: 'g', qty: 1200 }],
      storeProducts: [sp('s1', 'food:rice', 'g', 1000)],
      points: [point('p1', 's1', 200, 200)],
      today: TODAY,
    });
    expect(r.mid).toBe(400);
    expect(r.lines[0]).toMatchObject({ id: 'z', buy: 2000, surplus: 800, stale: true });
    const loose = estimateStore({
      lines: [{ id: 'z', key: 'food:rice', unit: 'g', qty: 1200 }],
      storeProducts: [sp('s1', 'food:rice', 'g', 1000, { loose: true })],
      points: [point('p1', 's1', 1, 500)],
      today: TODAY,
    });
    expect(loose.mid).toBeCloseTo(600, 6);
  });

  it('loose-only lines price linearly in qty, as in the per-unit estimate', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 20_000 }), (qty) => {
        const r = estimateStore({
          lines: [{ id: 'z', key: 'food:rice', unit: 'g', qty }],
          storeProducts: [sp('s1', 'food:rice', 'g', 1000, { loose: true })],
          points: [point('p1', 's1', 1, 500)],
          today: TODAY,
        });
        expect(r.mid).toBeCloseTo((qty * 500) / 1000, 6);
      }),
      RUN,
    );
  });

  it('picks the cheapest unit price among candidates', () => {
    const r = estimateStore({
      lines: [{ id: 'l7', key: 'food:rice', unit: 'g', qty: 1000 }],
      storeProducts: [sp('a', 'food:rice', 'g', 1000), sp('b', 'food:rice', 'g', 5000)],
      points: [point('1', 'a', 1, 300), point('2', 'b', 1, 1000)],
      today: TODAY,
    });
    expect(r.mid).toBeCloseTo(300, 6);
  });

  it('applies a valid promo only above the minimum packs; expired equals none', () => {
    const regular = point('r', 's1', 5, 400);
    const promo = point('q', 's1', 1, 300, 'high', { until: 20, min: 2 });
    const run = (qty: number, pts: PricePoint[]) =>
      estimateStore({
        lines: [{ id: 'l8', key: 'food:rice', unit: 'g', qty }],
        storeProducts: [products[0]!],
        points: pts,
        today: TODAY,
      });
    expect(run(1000, [regular, promo]).promoLines).toBe(0);
    expect(run(1000, [regular, promo]).mid).toBeCloseTo(400, 6);
    const two = run(2000, [regular, promo]);
    expect(two.promoLines).toBe(1);
    expect(two.mid).toBeCloseTo(600, 6);
    const expired = point('q', 's1', 40, 300, 'high', { until: 20, min: 2 });
    expect(run(2000, [regular, expired])).toEqual(run(2000, [regular]));
  });

  it('never narrows the range with older prices', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 200 }), fc.integer({ min: 1, max: 100 }), (age, d) => {
        const run = (a: number) => {
          const e = estimateStore({
            lines: [{ id: 'l9', key: 'food:rice', unit: 'g', qty: 1000 }],
            storeProducts: [products[0]!],
            points: [point('x', 's1', a, 200)],
            today: TODAY,
          });
          return e.high - e.low;
        };
        expect(run(age + d)).toBeGreaterThanOrEqual(run(age) - 1e-9);
      }),
      RUN,
    );
  });

  it('reports high confidence for a fully covered fresh list', () => {
    const r = estimateStore({
      lines: [{ id: 'l10', key: 'food:rice', unit: 'g', qty: 500 }],
      storeProducts: [products[0]!],
      points: [point('x', 's1', 1, 200)],
      today: TODAY,
    });
    expect(r.confidence).toBe('high');
  });
});

describe('display', () => {
  it('contains the range and uses the tiered step', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 200_000 }),
        fc.integer({ min: 0, max: 50_000 }),
        (lo, d) => {
          const hi = lo + d;
          const r = displayRange(lo, hi);
          const [a, b] = 'approx' in r ? [r.approx, r.approx] : [r.low, r.high];
          expect(a).toBeLessThanOrEqual(lo);
          expect(b).toBeGreaterThanOrEqual(hi);
          const step = hi < 1000 ? 10 : hi < 5000 ? 50 : 100;
          expect(a % step).toBe(0);
          expect(b % 10).toBe(0);
          if (hi >= 1000) expect(b % 50).toBe(0);
          if (!('approx' in r)) expect(r.low).toBeLessThan(r.high);
        },
      ),
      RUN,
    );
  });

  it('parses euro text', () => {
    expect(parseEuroCents('1,89')).toBe(189);
    expect(parseEuroCents('1.89')).toBe(189);
    expect(parseEuroCents('1')).toBe(100);
    expect(parseEuroCents('0,5')).toBe(50);
    expect(parseEuroCents(' 2,10 € ')).toBe(210);
    for (const bad of ['', 'abc', '1,234', '0', '0,00', '1000,01', '-1', '1,', '1 000', '1e3'])
      expect(parseEuroCents(bad)).toBeNull();
    expect(parseEuroCents('1000')).toBe(100_000);
  });

  it('round-trips with the pt-PT formatter', () => {
    const fmt = new Intl.NumberFormat('pt-PT', { style: 'currency', currency: 'EUR' });
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 100_000 }), (cents) => {
        expect(parseEuroCents(fmt.format(cents / 100))).toBe(cents);
      }),
      RUN,
    );
  });
});

describe('validatePricePoint', () => {
  const ok = {
    priceCents: 189,
    packSize: 500,
    unit: 'g',
    observedOn: TODAY,
    source: 'manual',
  };
  const v = (input: unknown, previous = null as ReturnType<typeof unitPrice> | null) =>
    validatePricePoint(input, { today: TODAY, previous });
  const codes = (input: unknown) => {
    const r = v(input);
    return r.ok ? [] : (r.issues ?? []).map((i) => i.code);
  };

  it('is total', () => {
    fc.assert(
      fc.property(fc.anything(), (x) => {
        expect(() => v(x)).not.toThrow();
      }),
      RUN,
    );
    fc.assert(
      fc.property(
        fc.record(
          {
            priceCents: fc.anything(),
            packSize: fc.anything(),
            unit: fc.anything(),
            loose: fc.anything(),
            observedOn: fc.anything(),
            source: fc.anything(),
            confidence: fc.anything(),
            promoUntil: fc.anything(),
            promoMinPacks: fc.anything(),
          },
          { requiredKeys: [] },
        ),
        (x) => {
          expect(() => v(x)).not.toThrow();
        },
      ),
      RUN,
    );
  });

  it('accepts a good point with defaults', () => {
    const r = v(ok);
    expect(r.ok && r.value.confidence).toBe('high');
    expect(r.ok && r.value.unitPrice).toEqual({ cents: 378, per: 'kg' });
    expect(r.ok && r.value.jump).toBe(false);
    const web = v({ ...ok, source: 'web' });
    expect(web.ok && web.value.confidence).toBe('low');
  });

  it('never accepts confidence above the source cap', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<PriceSource>('manual', 'receipt', 'claude', 'web'),
        level,
        (s, c) => {
          const r = v({ ...ok, source: s, confidence: c });
          const allowed = RANK[c] <= RANK[SOURCE_CAPS[s].cap];
          expect(r.ok).toBe(allowed);
          if (!r.ok) expect(r.issues?.map((i) => i.code)).toContain('badConfidence');
        },
      ),
      RUN,
    );
  });

  it('reports each issue code', () => {
    expect(codes({ ...ok, priceCents: 0 })).toContain('badPrice');
    expect(codes({ ...ok, priceCents: 100_001 })).toContain('badPrice');
    expect(codes({ ...ok, priceCents: 1.5 })).toContain('badPrice');
    expect(codes({ ...ok, packSize: 0 })).toContain('badPack');
    expect(codes({ ...ok, packSize: 25_001 })).toContain('badPack');
    expect(codes({ ...ok, unit: 'unit', packSize: 1.5 })).toContain('badPack');
    expect(codes({ ...ok, unit: 'unit', packSize: 101 })).toContain('badPack');
    expect(codes({ ...ok, loose: true, packSize: 500 })).toContain('badPack');
    expect(codes({ ...ok, priceCents: 100_000, packSize: 10 })).toContain('badUnitPrice');
    expect(codes({ ...ok, unit: 'unit', packSize: 1, priceCents: 100_000 })).not.toContain(
      'badUnitPrice',
    );
    expect(codes({ ...ok, observedOn: addDays(TODAY, 1) })).toContain('futureDate');
    expect(codes({ ...ok, observedOn: addDays(TODAY, -731) })).toContain('tooOld');
    expect(codes({ ...ok, observedOn: addDays(TODAY, -730) })).toEqual([]);
    expect(codes({ ...ok, observedOn: 'nope' })).toContain('badDate');
    expect(codes({ ...ok, source: 'x' })).toContain('badSource');
    expect(codes({ ...ok, promoUntil: addDays(TODAY, 5) })).toContain('badPromo');
    expect(codes({ ...ok, promoMinPacks: 2 })).toContain('badPromo');
    expect(codes({ ...ok, promoUntil: addDays(TODAY, 63), promoMinPacks: 2 })).toContain(
      'badPromo',
    );
    expect(codes({ ...ok, promoUntil: addDays(TODAY, -1), promoMinPacks: 2 })).toContain(
      'badPromo',
    );
    expect(codes({ ...ok, promoUntil: addDays(TODAY, 62), promoMinPacks: 11 })).toContain(
      'badPromo',
    );
    expect(codes({ ...ok, promoUntil: addDays(TODAY, 62), promoMinPacks: 10 })).toEqual([]);
    expect(codes(null)).toContain('badPrice');
  });

  it('fixes the pack of loose items', () => {
    const r = v({ ...ok, loose: true, packSize: undefined, priceCents: 499 });
    expect(r.ok && r.value.packSize).toBe(1000);
    expect(r.ok && r.value.unitPrice.cents).toBe(499);
  });

  it('flags jumps symmetrically and only within a dimension', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 100_000 }),
        fc.integer({ min: 1, max: 100_000 }),
        (a, b) => {
          const x = { cents: a, per: 'kg' as const };
          const y = { cents: b, per: 'kg' as const };
          expect(priceJump(x, y)).toBe(priceJump(y, x));
        },
      ),
      RUN,
    );
    const prev = { cents: 100, per: 'kg' as const };
    expect(priceJump(prev, { cents: 300, per: 'kg' })).toBe(false);
    expect(priceJump(prev, { cents: 301, per: 'kg' })).toBe(true);
    expect(priceJump(prev, { cents: 33, per: 'kg' })).toBe(true);
    expect(priceJump(prev, { cents: 34, per: 'kg' })).toBe(false);
    expect(priceJump(null, prev)).toBe(false);
    expect(priceJump(prev, { cents: 9999, per: 'l' })).toBe(false);
    const r = v({ ...ok, priceCents: 1890 }, { cents: 378, per: 'kg' });
    expect(r.ok && r.value.jump).toBe(true);
  });
});
/* eslint-enable @typescript-eslint/no-non-null-assertion -- end of file */
