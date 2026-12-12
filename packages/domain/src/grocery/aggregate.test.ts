import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { demandsArb, foodsFixture } from '../../test/arbitraries/grocery';
import { AISLES } from './aisles';
import { aggregateDemand } from './aggregate';
import { GROCERY_BOUNDS } from './bounds';
import { choosePacks, packTotal } from './packs';
import { convertAmount, itemKeyOf, toBuyUnit } from './convert';
import type { Demand, OnHand } from './types';

const RUN = { numRuns: 200, seed: 40_002 } as const;
const foods = foodsFixture();
const none: OnHand = new Map();

describe('AISLES (AC1)', () => {
  it('is the closed walking order with unique short keys', () => {
    expect(AISLES).toHaveLength(12);
    expect(new Set(AISLES).size).toBe(12);
    expect(AISLES.every((a) => a.length <= 16)).toBe(true);
    expect(AISLES[0]).toBe('produce');
    expect(AISLES.at(-1)).toBe('other');
  });
});

describe('item identity (AC2)', () => {
  it('merges names, follows buyAs and keeps unknown foods', () => {
    const l = aggregateDemand(
      [
        { name: 'Ervas Aromáticas', unit: 'g', qty: 5 },
        { name: 'ervas aromaticas', unit: 'g', qty: 5 },
        { foodId: 'f-cooked', unit: 'g', qty: 500 },
        { foodId: 'f-raw', unit: 'g', qty: 100 },
        { foodId: 'f-missing', name: 'Mystery', unit: 'g', qty: 3 },
      ],
      foods,
      none,
    );
    const by = Object.fromEntries(l.lines.map((x) => [x.item, x]));
    expect(by['name:ervas aromaticas']?.need).toBe(10);
    expect(by['food:f-raw']?.need).toBeCloseTo(300);
    expect(by['food:f-raw']?.packs).toEqual([{ size: 1000, count: 1 }]);
    expect(by['food:f-raw']?.surplus).toBeCloseTo(700);
    expect(by['food:f-missing']).toMatchObject({
      aisle: 'other',
      name: 'Mystery',
      foodId: 'f-missing',
    });
  });
});

describe('conversion (AC3)', () => {
  it('uses density, gramsEach and buyAs', () => {
    expect(toBuyUnit({ foodId: 'f-b', unit: 'ml', qty: 300 }, foods).qty).toBe(300);
    expect(toBuyUnit({ foodId: 'f-b', unit: 'g', qty: 91 }, foods).qty).toBeCloseTo(100);
    expect(toBuyUnit({ foodId: 'f-c', unit: 'g', qty: 200 }, foods).qty).toBeCloseTo(4 / 3);
    expect(toBuyUnit({ foodId: 'f-c', unit: 'unit', qty: 2, gramsEach: 10 }, foods).qty).toBe(2);
    // g -> unit uses the food's gramsEach, never the demand's (150 g each, not 100 g).
    expect(
      toBuyUnit({ foodId: 'f-c', unit: 'g', qty: 200, gramsEach: 100 }, foods).qty,
    ).toBeCloseTo(4 / 3);
    // unit -> g -> unit: the demand's weight first, then the food's.
    expect(toBuyUnit({ foodId: 'f-c', unit: 'unit', qty: 3, gramsEach: 50 }, foods).qty).toBe(3);
    const l = aggregateDemand([{ foodId: 'f-c', unit: 'g', qty: 200 }], foods, none);
    expect(l.lines[0]).toMatchObject({ unit: 'unit', buy: 2 });
  });

  it('never guesses: impossible conversions keep their own line', () => {
    const l = aggregateDemand(
      [
        { foodId: 'f-a', unit: 'ml', qty: 100 },
        { foodId: 'f-a', unit: 'g', qty: 100 },
        { name: 'Sal', unit: 'g', qty: 2 },
        { name: 'Sal', unit: 'unit', qty: 1 },
      ],
      foods,
      none,
    );
    expect(l.lines.map((x) => `${x.item}/${x.unit}`)).toEqual([
      'food:f-a/g',
      'food:f-a/ml',
      'name:sal/g',
      'name:sal/unit',
    ]);
  });

  it('buyAs scales linearly', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5000 }), (q) => {
        const a = toBuyUnit({ foodId: 'f-cooked', unit: 'g', qty: q }, foods).qty;
        const b = toBuyUnit({ foodId: 'f-cooked', unit: 'g', qty: 2 * q }, foods).qty;
        expect(b).toBeCloseTo(2 * a, 9);
      }),
      RUN,
    );
  });
});

describe('conversion round trip', () => {
  it('g -> ml -> g is the identity within 1e-9', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.001, max: 100_000, noNaN: true }),
        fc.double({ min: 0.1, max: 3, noNaN: true }),
        (g, density) => {
          const ml = convertAmount(g, 'g', 'ml', density);
          expect(ml).not.toBeNull();
          const back = convertAmount(ml ?? 0, 'ml', 'g', density);
          expect(Math.abs((back ?? Number.NaN) - g) / g).toBeLessThan(1e-9);
        },
      ),
      RUN,
    );
  });
});

describe('lines, toCheck and atHome partition the demanded items (AC8)', () => {
  it('covers every demanded item exactly once', () => {
    fc.assert(
      fc.property(demandsArb, (d) => {
        const l = aggregateDemand(d, foods, none);
        const a = new Set(l.lines.map((x) => x.item));
        const b = new Set(l.toCheck.map((x) => x.item));
        const c = new Set(l.atHome.map((x) => x.item));
        const demanded = new Set(
          d.map((x) =>
            typeof x.qty === 'number' && Number.isFinite(x.qty) && x.qty > 0
              ? toBuyUnit({ ...x, qty: x.qty }, foods).item
              : itemKeyOf(x, foods),
          ),
        );
        expect(new Set([...a, ...b, ...c])).toEqual(demanded);
        for (const i of a) expect(b.has(i) || c.has(i)).toBe(false);
        for (const i of b) expect(c.has(i)).toBe(false);
      }),
      RUN,
    );
  });
});

describe('q.b. and at home (AC6, AC7)', () => {
  it('q.b. goes to toCheck only without a quantified demand', () => {
    const l = aggregateDemand(
      [
        { name: 'Sal', unit: 'g', qty: null },
        { name: 'Pimenta', unit: 'g', qty: null },
        { name: 'Pimenta', unit: 'g', qty: 4 },
        { name: 'Louro', unit: 'g', qty: 0 },
        { name: 'Cravo', unit: 'g', qty: Number.NaN },
      ],
      foods,
      none,
    );
    expect(l.toCheck.map((x) => x.item)).toEqual(['name:cravo', 'name:louro', 'name:sal']);
    expect(l.lines.map((x) => x.item)).toEqual(['name:pimenta']);
  });

  it('staples go to atHome, amounts are subtracted before packing', () => {
    const demand: Demand[] = [
      { name: 'Sal', unit: 'g', qty: null },
      { foodId: 'f-a', unit: 'g', qty: 1200 },
      { foodId: 'f-e', unit: 'g', qty: 100 },
    ];
    const l = aggregateDemand(
      demand,
      foods,
      new Map<string, 'enough' | { qty: number; unit: 'g' | 'ml' | 'unit' }>([
        ['name:sal', 'enough'],
        ['food:f-a', { qty: 300, unit: 'g' }],
        ['food:f-e', { qty: 5, unit: 'ml' }],
      ]),
    );
    expect(l.atHome.map((x) => x.item)).toEqual(['name:sal']);
    expect(l.toCheck).toEqual([]);
    const a = l.lines.find((x) => x.item === 'food:f-a');
    expect(a).toMatchObject({ need: 900, covered: 300, buy: 1000 });
    // 5 ml of an item with no density is ignored: Prato buys.
    expect(l.lines.find((x) => x.item === 'food:f-e')).toMatchObject({ need: 100, covered: 0 });
    const full = aggregateDemand(
      demand,
      foods,
      new Map([['food:f-e', { qty: 500, unit: 'g' as const }]]),
    );
    expect(full.atHome.map((x) => x.item)).toEqual(['food:f-e']);
  });
});

describe('aggregateDemand properties (AC8)', () => {
  it('is invariant under permutation and does not mutate its input', () => {
    fc.assert(
      fc.property(demandsArb, fc.integer(), (d, seed) => {
        const frozen = d.map((x) => Object.freeze({ ...x }));
        Object.freeze(frozen);
        const shuffled = [...frozen].sort(
          (a, b) =>
            ((JSON.stringify(a).length * seed) % 7) - ((JSON.stringify(b).length * seed) % 7),
        );
        expect(aggregateDemand(shuffled, foods, none)).toEqual(
          aggregateDemand(frozen, foods, none),
        );
        expect(aggregateDemand([...frozen].reverse(), foods, none)).toEqual(
          aggregateDemand(frozen, foods, none),
        );
      }),
      RUN,
    );
  });

  it('puts every item in exactly one place', () => {
    fc.assert(
      fc.property(demandsArb, (d) => {
        const l = aggregateDemand(d, foods, none);
        const inLines = new Set(l.lines.map((x) => x.item));
        const check = new Set(l.toCheck.map((x) => x.item));
        const home = new Set(l.atHome.map((x) => x.item));
        for (const i of check) expect(inLines.has(i) || home.has(i)).toBe(false);
        expect(l.lines.every((x) => x.buy >= x.need && x.surplus >= 0)).toBe(true);
        const keys = new Set(
          d
            .map((x) => aggregateDemand([x], foods, none))
            .flatMap((s) => [...s.lines, ...s.toCheck].map((y) => y.item)),
        );
        for (const k of keys) expect(inLines.has(k) || check.has(k)).toBe(true);
      }),
      RUN,
    );
  });

  it('splitting a demand keeps the need; adding demand never lowers need or buy', () => {
    fc.assert(
      fc.property(demandsArb, demandsArb, (a, b) => {
        const base = aggregateDemand(a, foods, none);
        const more = aggregateDemand([...a, ...b], foods, none);
        for (const line of base.lines) {
          const m = more.lines.find((x) => x.item === line.item && x.unit === line.unit);
          expect(m).toBeDefined();
          expect(m?.need ?? -1).toBeGreaterThanOrEqual(line.need - 1e-9);
          expect(m?.buy ?? -1).toBeGreaterThanOrEqual(line.buy);
        }
      }),
      RUN,
    );
    const whole = aggregateDemand([{ foodId: 'f-e', unit: 'g', qty: 100 }], foods, none).lines[0];
    const split = aggregateDemand(
      [
        { foodId: 'f-e', unit: 'g', qty: 30.5 },
        { foodId: 'f-e', unit: 'g', qty: 69.5 },
      ],
      foods,
      none,
    ).lines[0];
    expect(split?.need ?? -1).toBeCloseTo(whole?.need ?? -2, 9);
  });

  it('need + covered is the converted sum; onHand never raises buy; enough empties', () => {
    fc.assert(
      fc.property(demandsArb, fc.integer({ min: 0, max: 3000 }), (d, have) => {
        const base = aggregateDemand(d, foods, none);
        const onHand: OnHand = new Map<string, 'enough' | { qty: number; unit: 'g' }>([
          ...base.lines.map((l, i): [string, 'enough' | { qty: number; unit: 'g' }] =>
            i % 2 === 0 ? [l.item, { qty: have, unit: 'g' }] : [l.item, 'enough'],
          ),
        ]);
        const l = aggregateDemand(d, foods, onHand);
        for (const line of l.lines) {
          const b = base.lines.find((x) => x.item === line.item && x.unit === line.unit);
          expect(line.need + line.covered).toBeCloseTo(b?.need ?? -1, 6);
          expect(line.buy).toBeLessThanOrEqual(b?.buy ?? -1);
        }
        const home = new Set(l.atHome.map((x) => x.item));
        for (const h of home) expect(l.lines.some((x) => x.item === h)).toBe(false);
      }),
      RUN,
    );
  });

  it('sorts lines by aisle then name and carries sorted unique uses', () => {
    const l = aggregateDemand(
      [
        { foodId: 'f-e', unit: 'g', qty: 5, use: 'r-2' },
        { foodId: 'f-e', unit: 'g', qty: 5, use: 'r-1' },
        { foodId: 'f-e', unit: 'g', qty: 5, use: 'r-2' },
        { foodId: 'f-c', unit: 'g', qty: 5 },
        { foodId: 'f-a', unit: 'g', qty: 5 },
      ],
      foods,
      none,
    );
    expect(l.lines.map((x) => x.aisle)).toEqual(['produce', 'butcher', 'dryGoods']);
    expect(l.lines[1]?.uses).toEqual(['r-1', 'r-2']);
  });
});

describe('pack tie-break, exactMax boundary and names (AC4, AC8)', () => {
  it('prefers larger packs on equal total and pack count', () => {
    expect(choosePacks(6, [2, 3, 4])).toEqual([
      { size: 4, count: 1 },
      { size: 2, count: 1 },
    ]);
    expect(choosePacks(6, [2, 3])).toEqual([{ size: 3, count: 2 }]);
  });

  it('solves exactly at exactMax and falls back to the largest pack above it', () => {
    expect(packTotal(choosePacks(GROCERY_BOUNDS.exactMax - 6, [3, 7]))).toBe(
      GROCERY_BOUNDS.exactMax - 6,
    );
    expect(choosePacks(GROCERY_BOUNDS.exactMax - 5, [3, 7])).toEqual([{ size: 7, count: 571 }]);
  });

  it('falls back to the food id as the name', () => {
    const l = aggregateDemand([{ foodId: 'f-missing', unit: 'g', qty: 3 }], foods, none);
    expect(l.lines[0]?.name).toBe('f-missing');
  });

  it('sorts by name, then unit, within an aisle', () => {
    const l = aggregateDemand(
      [
        { name: 'Zeta', unit: 'g', qty: 1 },
        { name: 'Sal', unit: 'ml', qty: 1 },
        { name: 'Sal', unit: 'g', qty: 1 },
      ],
      foods,
      none,
    );
    expect(l.lines.map((x) => `${x.name}/${x.unit}`)).toEqual(['Sal/g', 'Sal/ml', 'Zeta/g']);
  });
});

describe('unconverted demand (040 follow-up)', () => {
  const bad: Demand = { foodId: 'f-cooked', unit: 'unit', qty: 2 }; // no gramsEach: cannot convert
  const good: Demand = { foodId: 'f-cooked', unit: 'g', qty: 500 };

  it('flags the line when one demand converts and another fails', () => {
    expect(toBuyUnit({ ...bad, qty: 2 }, foods).failed).toBe(true);
    const l = aggregateDemand([bad, good], foods, none);
    expect(l.toCheck).toEqual([]);
    expect(l.lines).toHaveLength(1);
    expect(l.lines[0]).toMatchObject({ item: 'food:f-raw', unconverted: true });
    expect(l.lines[0]?.need).toBeCloseTo(200);
    const clean = aggregateDemand([good], foods, none);
    expect(clean.lines[0]).not.toHaveProperty('unconverted');
    expect(aggregateDemand([bad], foods, none).toCheck).toHaveLength(1);
  });

  it('a failed demand never disappears: its item is in toCheck or its lines are flagged', () => {
    fc.assert(
      fc.property(demandsArb, (d) => {
        const l = aggregateDemand([...d, bad, good], foods, none);
        for (const x of d) {
          if (typeof x.qty !== 'number' || !Number.isFinite(x.qty) || x.qty <= 0) continue;
          const c = toBuyUnit({ ...x, qty: x.qty }, foods);
          if (!c.failed) continue;
          const lines = l.lines.filter((y) => y.item === c.item);
          const flagged = lines.length > 0 && lines.every((y) => y.unconverted === true);
          expect(flagged || l.toCheck.some((y) => y.item === c.item)).toBe(true);
        }
        expect(l.lines.filter((y) => y.item === 'food:f-raw').every((y) => y.unconverted)).toBe(
          true,
        );
      }),
      RUN,
    );
  });
});

describe('failure paths stay separate (review fixes)', () => {
  it('a failed buyAs conversion sends the item to toCheck, never to both', () => {
    const noRaw = new Map(foods);
    noRaw.delete('f-raw');
    const l = aggregateDemand(
      [
        { foodId: 'f-cooked', unit: 'g', qty: 500 },
        { foodId: 'f-cooked', unit: 'g', qty: null },
      ],
      noRaw,
      none,
    );
    expect(l.lines).toEqual([]);
    expect(l.toCheck.map((x) => x.item)).toEqual(['food:f-raw']);
  });

  it('an item is never in lines and toCheck, even with unconvertible buyAs demands', () => {
    const noRaw = new Map(foods);
    noRaw.delete('f-raw');
    fc.assert(
      fc.property(demandsArb, fc.boolean(), (d, missing) => {
        const l = aggregateDemand(d, missing ? noRaw : foods, none);
        const inLines = new Set(l.lines.map((x) => x.item));
        for (const t of l.toCheck) expect(inLines.has(t.item)).toBe(false);
      }),
      RUN,
    );
  });

  it('on-hand applies to a line in its own unit when the buy-unit line cannot convert', () => {
    const l = aggregateDemand(
      [
        { foodId: 'f-a', unit: 'g', qty: 100 },
        { foodId: 'f-a', unit: 'ml', qty: 100 },
      ],
      foods,
      new Map([['food:f-a', { qty: 100, unit: 'ml' as const }]]),
    );
    const ml = l.lines.find((x) => x.unit === 'ml');
    expect(ml === undefined || ml.need === 0).toBe(true);
    expect(l.lines.find((x) => x.unit === 'g')?.need).toBe(100);
  });
});
