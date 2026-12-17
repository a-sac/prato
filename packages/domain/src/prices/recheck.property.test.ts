/* eslint-disable @typescript-eslint/no-non-null-assertion -- indexes into arrays the test just built */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays, type IsoDate } from '../dates';
import { summariseBasket } from './basket';
import { compareBasket } from './compare';
import { effectivePrice, MAX_SPREAD } from './effective';
import { estimateDigest, staleDigest, staleEmptyWhy } from './mcp';
import { recheckCandidates, recheckDue, STALE_LIMIT, type RecheckStore } from './recheck';
import { referenceUnitPrice } from './reference';
import { shoppingSettingsOf } from './settings';
import type { EstimateLine, PricePoint, StoreProduct } from './types';
import { utf8Bytes } from '../utf8';
import { perOf, unitPrice } from './unit-price';

const RUN = { numRuns: 200, seed: 63_001 } as const;
const TODAY = '2026-06-15' as IsoDate;
const KEYS = ['k0', 'k1', 'k2', 'k3', 'k4'];
const lines: EstimateLine[] = KEYS.map((k) => ({ id: `l-${k}`, key: k, unit: 'g', qty: 500 }));

const cellArb = fc.option(
  fc.record({
    cents: fc.integer({ min: 50, max: 1500 }),
    age: fc.integer({ min: 0, max: 200 }),
    conf: fc.constantFrom('high', 'medium', 'low'),
  }),
  { nil: null },
);
const worldArb = fc.record({
  stores: fc.array(
    fc.record({
      name: fc.constantFrom('Alfa', 'Beta', 'Gama', 'Delta'),
      cells: fc.array(cellArb, { minLength: 5, maxLength: 5 }),
    }),
    { maxLength: 4 },
  ),
  take: fc.integer({ min: 1, max: 5 }),
});
interface World {
  stores: { name: string; cells: ({ cents: number; age: number; conf: string } | null)[] }[];
  take: number;
}

function build(w: World, extra: PricePoint[] = []) {
  const seen = new Set<string>();
  const stores: RecheckStore[] = w.stores
    .filter((s) => !seen.has(s.name) && seen.add(s.name))
    .map((s) => {
      const storeProducts: StoreProduct[] = [];
      const points: PricePoint[] = [];
      s.cells.forEach((c, i) => {
        if (c === null) return;
        const id = `${s.name}-k${String(i)}`;
        storeProducts.push({
          id,
          key: `k${String(i)}`,
          unit: 'g',
          packSize: 500,
          loose: false,
          archived: false,
        });
        points.push({
          id: `${id}-p`,
          storeProductId: id,
          priceCents: c.cents,
          observedOn: addDays(TODAY, -c.age),
          source: 'manual',
          confidence: c.conf as 'high',
          promoUntil: null,
          promoMinPacks: null,
        });
      });
      return {
        id: s.name,
        name: s.name,
        storeProducts,
        points: [...points, ...extra.filter((p) => p.storeProductId.startsWith(`${s.name}-`))],
      };
    });
  const ls = lines.slice(0, w.take);
  const input = { lines: ls, stores, today: TODAY };
  const c = compareBasket(input);
  const summary = summariseBasket(c, { mainStoreId: null, budgetCents: null });
  return { input, cmp: c, summary, stores };
}

describe('recheckCandidates', () => {
  it('is sorted, unique, non-negative, permutation-invariant and store-filterable', () => {
    fc.assert(
      fc.property(worldArb, fc.constantFrom('Alfa', 'Beta', 'Gama', 'Delta'), (w, pick) => {
        const { input, cmp, summary } = build(w);
        const r = recheckCandidates({ cmp, input, summary });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const cs = r.candidates;
        const keys = cs.map((c) => `${c.storeId}|${c.lineId}`);
        expect(new Set(keys).size).toBe(keys.length);
        for (const c of cs) expect(c.score).toBeGreaterThanOrEqual(0);
        for (let i = 1; i < cs.length; i++)
          expect(cs[i - 1]!.score).toBeGreaterThanOrEqual(cs[i]!.score);
        const rev = {
          ...input,
          stores: [...input.stores].reverse(),
          lines: [...input.lines].reverse(),
        };
        const cmp2 = compareBasket(rev);
        const r2 = recheckCandidates({
          cmp: cmp2,
          input: rev,
          summary: summariseBasket(cmp2, { mainStoreId: null, budgetCents: null }),
        });
        expect(r2).toEqual(r);
        const f = recheckCandidates({ cmp, input, summary, store: ` ${pick.toUpperCase()} ` });
        if (input.stores.some((s) => s.name === pick)) {
          expect(f.ok).toBe(true);
          if (f.ok) for (const c of f.candidates) expect(c.storeName).toBe(pick);
        } else {
          expect(f.ok).toBe(false);
          if (!f.ok) expect(f.known).toEqual(input.stores.map((s) => s.name).sort());
        }
      }),
      RUN,
    );
  });

  it('never calls a price observed within the cooldown old; recheckDue implies stale', () => {
    fc.assert(
      fc.property(worldArb, (w) => {
        const { input, cmp, summary } = build(w);
        const r = recheckCandidates({ cmp, input, summary });
        if (!r.ok) return;
        for (const c of r.candidates) {
          if (c.kind !== 'old') continue;
          expect(c.last).not.toBeNull();
          const age = (Date.parse(TODAY) - Date.parse(c.last!.on)) / 86_400_000;
          expect(age).toBeGreaterThan(30);
        }
      }),
      RUN,
    );
    const pt = (age: number, confidence: 'low' | 'high'): PricePoint => ({
      id: 'p',
      storeProductId: 's',
      priceCents: 100,
      observedOn: addDays(TODAY, -age),
      source: 'web',
      confidence,
      promoUntil: null,
      promoMinPacks: null,
    });
    for (const age of [0, 29, 30, 31, 120]) {
      for (const conf of ['low', 'high'] as const) {
        const e = effectivePrice([pt(age, conf)], TODAY)!;
        if (recheckDue(e)) expect(e.freshness === 'stale' || e.confidence === 'low').toBe(true);
      }
    }
    expect(recheckDue(effectivePrice([pt(30, 'low')], TODAY)!)).toBe(false);
    expect(recheckDue(effectivePrice([pt(31, 'low')], TODAY)!)).toBe(true);
  });

  it('drops an old candidate once a fresh manual point is added', () => {
    fc.assert(
      fc.property(worldArb, (w) => {
        const base = build(w);
        const r = recheckCandidates(base);
        if (!r.ok) return;
        const old = r.candidates.find((c) => c.kind === 'old');
        if (!old) return;
        const spId = base.stores
          .find((s) => s.id === old.storeId)!
          .storeProducts.find((p) => p.key === old.key)!.id;
        const fresh: PricePoint = {
          id: 'fresh',
          storeProductId: spId,
          priceCents: 400,
          observedOn: TODAY,
          source: 'manual',
          confidence: 'high',
          promoUntil: null,
          promoMinPacks: null,
        };
        const after = build(w, [fresh]);
        const r2 = recheckCandidates(after);
        if (!r2.ok) return;
        expect(
          r2.candidates.some(
            (c) => c.storeId === old.storeId && c.lineId === old.lineId && c.kind === 'old',
          ),
        ).toBe(false);
      }),
      RUN,
    );
  });

  it('places unpriced lines once, with score 0, at the reference store', () => {
    const w: World = {
      stores: [
        { name: 'Alfa', cells: [{ cents: 100, age: 0, conf: 'high' }, null, null, null, null] },
        { name: 'Beta', cells: [null, { cents: 200, age: 0, conf: 'high' }, null, null, null] },
      ],
      take: 3,
    };
    const { input, cmp, summary } = build(w);
    const r = recheckCandidates({ cmp, input, summary });
    expect(r.ok && r.candidates.map((c) => [c.kind, c.storeId, c.lineId])).toEqual([
      ['missing', 'Alfa', 'l-k1'],
      ['missing', 'Beta', 'l-k0'],
      ['unpriced', 'Alfa', 'l-k2'],
    ]);
  });
});

describe('digests of recheck candidates', () => {
  it('stale is valid JSON, at most STALE_LIMIT items, within the byte budget', () => {
    fc.assert(
      fc.property(worldArb, fc.string({ maxLength: 60 }), (w, nm) => {
        const { input, cmp, summary } = build(w);
        const r = recheckCandidates({ cmp, input, summary });
        if (!r.ok) return;
        const text = staleDigest({
          asOf: TODAY,
          candidates: r.candidates,
          productName: () => `😀<${nm}>`,
          empty: staleEmptyWhy(input.lines.length, input.stores.length),
        });
        const j = JSON.parse(text) as { items: unknown[]; more?: number; why?: string };
        expect(j.items.length).toBeLessThanOrEqual(STALE_LIMIT);
        expect(j.items.length + (j.more ?? 0)).toBe(r.candidates.length);
        if (r.candidates.length === 0) expect(j.why).toBeDefined();
        expect(text).not.toMatch(/[<>]/);
        if (j.items.length > 1) expect(utf8Bytes(text)).toBeLessThanOrEqual(610);
      }),
      RUN,
    );
  });

  it('estimate has at least one row, counts the rest, and escapes names', () => {
    fc.assert(
      fc.property(worldArb, fc.string({ minLength: 1, maxLength: 40 }), (w, nm) => {
        const { input, summary } = build(w);
        const names = new Map(input.stores.map((s) => [s.id, `${nm}<${s.id}>😀`]));
        const text = estimateDigest({
          week: TODAY,
          lines: input.lines.length,
          summary,
          names,
          recheck: 2,
        });
        const j = JSON.parse(text) as { stores: unknown[]; more?: number };
        expect(j.stores.length + (j.more ?? 0)).toBe(summary.stores.length);
        if (summary.stores.length > 0) expect(j.stores.length).toBeGreaterThanOrEqual(1);
        expect(text).not.toMatch(/[<>]/);
        if (j.stores.length > 1) expect(utf8Bytes(text)).toBeLessThanOrEqual(610);
      }),
      RUN,
    );
  });

  it('estimate of no list is the short empty form', () => {
    const { summary } = build({ stores: [], take: 1 });
    expect(
      JSON.parse(estimateDigest({ week: null, lines: 0, summary, names: new Map(), recheck: 0 })),
    ).toEqual({
      v: 1,
      week: null,
      lines: 0,
    });
  });
});

describe('referenceUnitPrice', () => {
  const sps = (n: number): StoreProduct[] =>
    Array.from({ length: n }, (_, i) => ({
      id: `s${String(i)}`,
      key: 'k',
      unit: 'g',
      packSize: 500,
      loose: false,
      archived: false,
    }));
  it('is an order-invariant median within min..max, and null across none', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 10, max: 5000 }), { minLength: 0, maxLength: 8 }),
        fc.nat(),
        (prices, k) => {
          const storeProducts = sps(prices.length);
          const points: PricePoint[] = prices.map((c, i) => ({
            id: `p${String(i)}`,
            storeProductId: `s${String(i)}`,
            priceCents: c,
            observedOn: TODAY,
            source: 'manual',
            confidence: 'high',
            promoUntil: null,
            promoMinPacks: null,
          }));
          const input = { key: 'k', unit: 'g' as const, storeProducts, points, today: TODAY };
          const a = referenceUnitPrice(input);
          if (prices.length === 0) {
            expect(a).toBeNull();
            return;
          }
          const rot = k % prices.length;
          const b = referenceUnitPrice({
            ...input,
            storeProducts: [...storeProducts.slice(rot), ...storeProducts.slice(0, rot)].reverse(),
          });
          expect(b).toEqual(a);
          const ups = prices.map(
            (c) => unitPrice({ priceCents: c, packSize: 500, unit: 'g', loose: false }).cents,
          );
          expect(a!.cents).toBeGreaterThanOrEqual(Math.min(...ups));
          expect(a!.cents).toBeLessThanOrEqual(Math.max(...ups));
          expect(a!.per).toBe(perOf('g'));
          expect(referenceUnitPrice({ ...input, unit: 'ml' })).toBeNull();
        },
      ),
      RUN,
    );
  });
});

describe('shoppingSettingsOf', () => {
  it('is total and reads nulls from any bad document', () => {
    fc.assert(
      fc.property(fc.anything(), (raw) => {
        const s = shoppingSettingsOf(raw);
        expect(Object.keys(s).sort()).toEqual(['budgetCents', 'mainStoreId']);
      }),
      RUN,
    );
    expect(
      shoppingSettingsOf({ shopping: { budgetCents: 5000, mainStoreId: 'abc' }, members: 1 }),
    ).toEqual({
      budgetCents: 5000,
      mainStoreId: 'abc',
    });
    expect(shoppingSettingsOf({ shopping: { budgetCents: 5, mainStoreId: '<x>' } })).toEqual({
      budgetCents: null,
      mainStoreId: null,
    });
    expect(shoppingSettingsOf(null)).toEqual({ budgetCents: null, mainStoreId: null });
  });
});

const row = (name: string, cells: (number | null)[], age = 0): World['stores'][number] => ({
  name,
  cells: cells.map((c) => (c === null ? null : { cents: c, age, conf: 'high' })),
});

describe('recheckCandidates examples', () => {
  const w: World = {
    stores: [
      row('Álfa Loja', [100, 100, null, null, null], 120),
      row('Beta', [100, 300, null, null, null]),
      row('Gama', [null, null, null, null, null]),
    ],
    take: 2,
  };
  it('rejects an unknown or blank store with the sorted known names', () => {
    const { input, cmp, summary } = build(w);
    const known = ['Álfa Loja', 'Beta', 'Gama'];
    for (const store of ['Nope', '', '   ']) {
      const r = recheckCandidates({ cmp, input, summary, store });
      expect(r).toEqual({ ok: false, error: 'unknownStore', known });
    }
  });
  it('matches the store case- and accent-insensitively', () => {
    const { input, cmp, summary } = build(w);
    const r = recheckCandidates({ cmp, input, summary, store: ' ALFA loja ' });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.candidates.length).toBeGreaterThan(0);
      for (const c of r.candidates) expect(c.storeName).toBe('Álfa Loja');
    }
  });
  it('scores a missing line as the median of the other stores mid times the spread, with their pack', () => {
    const m: World = {
      stores: [
        row('Alfa', [100, null, null, null, null]),
        row('Beta', [100, 400, null, null, null]),
      ],
      take: 2,
    };
    const { input, cmp, summary } = build(m);
    const r = recheckCandidates({ cmp, input, summary });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const c = r.candidates.find((x) => x.kind === 'missing');
    const other = cmp.stores
      .find((s) => s.id === 'Beta')!
      .estimate.lines.find((l) => l.id === 'l-k1')!;
    expect(c).toMatchObject({
      storeName: 'Alfa',
      key: 'k1',
      last: null,
      pack: { unit: 'g', size: 500, loose: false },
    });
    expect(c!.score).toBeCloseTo(other.mid * MAX_SPREAD, 6);
    expect(c!.score).toBeGreaterThan(0);
  });
});

describe('digest contents', () => {
  const names = (ids: string[]) => new Map(ids.map((i) => [i, i] as const));
  it('estimate of a cheapest verdict names the best store and the saving', () => {
    const { summary } = build({
      stores: [row('Alfa', [100, 100, 100, 100, 100]), row('Beta', [200, 200, 200, 200, 200])],
      take: 5,
    });
    const j = JSON.parse(
      estimateDigest({
        week: TODAY,
        lines: 5,
        summary,
        names: names(['Alfa', 'Beta']),
        recheck: 3,
      }),
    ) as Record<string, unknown>;
    expect(summary.verdict.kind).toBe('cheapest');
    expect(j).toMatchObject({
      v: 1,
      week: TODAY,
      lines: 5,
      verdict: 'cheapest',
      best: 'Alfa',
      recheck: 3,
    });
    expect(j.saving).toHaveLength(2);
    expect(j.stores).toHaveLength(2);
  });
  it('estimate of an unknown verdict gives the reason and null range for ineligible stores', () => {
    const { summary } = build({
      stores: [
        row('Alfa', [100, null, null, null, null]),
        row('Beta', [null, null, null, null, null]),
      ],
      take: 5,
    });
    const j = JSON.parse(
      estimateDigest({
        week: TODAY,
        lines: 5,
        summary,
        names: names(['Alfa', 'Beta']),
        recheck: 0,
      }),
    ) as { verdict: string; reason?: string; stores: unknown[][] };
    expect(j.verdict).toBe('unknown');
    expect(j.reason).toBeDefined();
    const ineligible = summary.stores.filter((s) => !s.eligible);
    expect(ineligible.length).toBeGreaterThan(0);
    for (const s of ineligible) {
      const r = j.stores.find((x) => x[0] === s.id)!;
      expect([r[1], r[2]]).toEqual([null, null]);
    }
  });
  it('estimate collapses an approximate range to [x, x]', () => {
    const { summary } = build({ stores: [row('Alfa', [100, null, null, null, null])], take: 1 });
    const exact = {
      ...summary,
      stores: summary.stores.map((x) => ({ ...x, low: 100, mid: 100, high: 100 })),
    };
    const j = JSON.parse(
      estimateDigest({ week: TODAY, lines: 1, summary: exact, names: names(['Alfa']), recheck: 0 }),
    ) as { stores: [string, number, number][] };
    expect(j.stores[0]!.slice(1, 3)).toEqual([1, 1]);
  });
  it('estimate reports a split when the summary has one', () => {
    const { summary } = build({
      stores: [row('Alfa', [100, 900, 100, 900, 100]), row('Beta', [900, 100, 900, 100, 900])],
      take: 5,
    });
    const j = JSON.parse(
      estimateDigest({
        week: TODAY,
        lines: 5,
        summary,
        names: names(['Alfa', 'Beta']),
        recheck: 0,
      }),
    ) as { split?: { with: string; items: number; saving: number[] } };
    if (summary.split) {
      expect(j.split).toMatchObject({ items: summary.split.moved.length });
      expect(j.split!.saving).toHaveLength(2);
    } else expect(j.split).toBeUndefined();
  });
  it('stale rows carry store, product, pack text, cents and date; missing rows carry nulls', () => {
    const { input, cmp, summary } = build({
      stores: [
        row('Alfa', [100, null, null, null, null], 120),
        row('Beta', [100, 300, null, null, null]),
      ],
      take: 3,
    });
    const r = recheckCandidates({ cmp, input, summary });
    if (!r.ok) throw new Error('expected ok');
    const j = JSON.parse(
      staleDigest({
        asOf: TODAY,
        candidates: r.candidates,
        productName: (k) => `P-${k}`,
        empty: 'allFresh',
      }),
    ) as {
      asOf: string;
      items: [string, string, string | null, number | null, string | null, string][];
    };
    expect(j.asOf).toBe(TODAY);
    const old = j.items.find((x) => x[5] === 'old')!;
    expect(old).toEqual(['Alfa', 'P-k0', '500 g', 100, addDays(TODAY, -120), 'old']);
    const missing = j.items.find((x) => x[5] === 'missing')!;
    expect([missing[3], missing[4]]).toEqual([null, null]);
    const unpriced = j.items.find((x) => x[5] === 'unpriced')!;
    expect([unpriced[2], unpriced[3], unpriced[4]]).toEqual([null, null, null]);
  });
  it('stale shows loose pieces as kg', () => {
    const c = {
      kind: 'old',
      score: 1,
      storeId: 's',
      storeName: 'S',
      lineId: 'l',
      key: 'k',
      pack: { unit: 'g', size: 1000, loose: true },
      last: { cents: 99, on: TODAY },
    } as const;
    const j = JSON.parse(
      staleDigest({ asOf: TODAY, candidates: [c], productName: () => 'P', empty: 'allFresh' }),
    ) as { items: unknown[][] };
    expect(j.items[0]![2]).toBe('kg');
  });
  it('stale of nothing says why', () => {
    expect(staleEmptyWhy(0, 2)).toBe('emptyList');
    expect(staleEmptyWhy(3, 0)).toBe('noStores');
    expect(staleEmptyWhy(3, 2)).toBe('allFresh');
    for (const why of ['emptyList', 'noStores', 'allFresh'] as const) {
      const j = JSON.parse(
        staleDigest({ asOf: TODAY, candidates: [], productName: () => '', empty: why }),
      ) as { items: unknown[]; why: string };
      expect(j).toMatchObject({ items: [], why });
    }
  });
});
/* eslint-enable @typescript-eslint/no-non-null-assertion -- end of fixture indexing */
