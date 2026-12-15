import { GROCERY_BOUNDS } from '../grocery/bounds';
import type { IngredientUnit } from '../recipes/types';
import { PRICE_BOUNDS } from './bounds';
import { loosePackSize } from './unit-price';

const EPS = 1e-9;

/** A live, priced product of one store for one (key, unit). Prices are integer cents per pack. */
export interface CoverCandidate {
  readonly id: string;
  readonly unit: IngredientUnit;
  readonly packSize: number;
  readonly loose: boolean;
  /** Regular price of one pack (of 1 kg, 1 l or 1 unit for a loose product). */
  readonly priceCents: number;
  /** 060 `spreadFor` of the regular price. */
  readonly spread: number;
  /** The running promotion, if any: price per pack and the packs it needs. */
  readonly promo: { readonly priceCents: number; readonly minPacks: number } | null;
}

/**
 * One product in a cover. A loose product bought by amount has `size` = the amount and `count` = 1;
 * a loose promotion is bought in packs of 1 kg, 1 l or 1 unit.
 */
export interface PackPick {
  readonly storeProductId: string;
  readonly size: number;
  readonly count: number;
  readonly promo: boolean;
}

export interface Cover {
  readonly picks: readonly PackPick[];
  /** Amount bought, in the line's unit; always >= qty. */
  readonly buy: number;
  readonly surplus: number;
  /** Unrounded cents. */
  readonly cents: number;
  readonly low: number;
  readonly high: number;
}

interface Option {
  readonly picks: PackPick[];
  readonly buy: number;
  readonly cents: number;
  readonly low: number;
  readonly high: number;
  readonly packs: number;
}

function option(
  parts: readonly { pick: PackPick; cents: number; spread: number }[],
  buy: number,
): Option {
  let cents = 0;
  let low = 0;
  let high = 0;
  let packs = 0;
  for (const p of parts) {
    cents += p.cents;
    low += p.cents * (1 - p.spread);
    high += p.cents * (1 + p.spread);
    packs += p.pick.count;
  }
  const picks = parts
    .map((p) => p.pick)
    .sort((a, b) =>
      a.storeProductId !== b.storeProductId
        ? a.storeProductId < b.storeProductId
          ? -1
          : 1
        : a.size - b.size,
    );
  return { picks, buy, cents, low, high, packs };
}

function comparePicks(a: readonly PackPick[], b: readonly PackPick[]): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = nth(a, i);
    const y = nth(b, i);
    if (x.storeProductId !== y.storeProductId) return x.storeProductId < y.storeProductId ? -1 : 1;
    if (x.size !== y.size) return x.size - y.size;
    if (x.count !== y.count) return x.count - y.count;
    if (x.promo !== y.promo) return x.promo ? 1 : -1;
  }
  return a.length - b.length;
}

/** Lowest cents, then least surplus, then fewest packs, then smallest picks. */
function better(a: Option, b: Option): boolean {
  if (a.cents !== b.cents) return a.cents < b.cents;
  if (a.buy !== b.buy) return a.buy < b.buy;
  if (a.packs !== b.packs) return a.packs < b.packs;
  return comparePicks(a.picks, b.picks) < 0;
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
const at = (a: ArrayLike<number>, i: number): number => a[i] ?? 0;
function nth<T>(a: readonly T[], i: number): T {
  const v = a[i];
  if (v === undefined) throw new RangeError('index out of range');
  return v;
}

function byProduct(a: CoverCandidate, b: CoverCandidate): number {
  if (a.priceCents !== b.priceCents) return a.priceCents - b.priceCents;
  if (a.spread !== b.spread) return a.spread - b.spread;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Cheapest mix of integer-size packs (regular prices) covering `n` units; null above the state cap. */
function packMix(n: number, sizes: readonly CoverCandidate[]): Option | null {
  if (sizes.length < 2) return null;
  const g = sizes.reduce((acc, c) => gcd(acc, c.packSize), 0);
  const u = sizes.map((c) => c.packSize / g);
  const largest = Math.max(...u);
  const nU = Math.ceil(n / g);
  const top = nU + largest - 1;
  if (top > PRICE_BOUNDS.coverExactMax) return null;
  const cost = new Float64Array(top + 1).fill(Infinity);
  const packs = new Int32Array(top + 1);
  const last = new Int32Array(top + 1).fill(-1);
  cost[0] = 0;
  for (let t = 1; t <= top; t++) {
    for (let i = 0; i < sizes.length; i++) {
      const c = at(u, i);
      if (c > t || at(cost, t - c) === Infinity) continue;
      const cc = at(cost, t - c) + nth(sizes, i).priceCents;
      const pp = at(packs, t - c) + 1;
      if (cc < at(cost, t) || (cc === at(cost, t) && pp < at(packs, t))) {
        cost[t] = cc;
        packs[t] = pp;
        last[t] = i;
      }
    }
  }
  let bestT = -1;
  for (let t = nU; t <= top; t++) {
    if (at(cost, t) === Infinity) continue;
    if (bestT < 0 || at(cost, t) < at(cost, bestT)) bestT = t;
  }
  if (bestT < 0) return null;
  const counts = new Map<number, number>();
  for (let t = bestT; t > 0;) {
    const i = at(last, t);
    counts.set(i, (counts.get(i) ?? 0) + 1);
    t -= at(u, i);
  }
  const parts = [...counts].map(([i, count]) => {
    const c = nth(sizes, i);
    return {
      pick: { storeProductId: c.id, size: c.packSize, count, promo: false },
      cents: c.priceCents * count,
      spread: c.spread,
    };
  });
  return option(parts, bestT * g);
}

/**
 * The cheapest way to buy at least `qty` of one (key, unit) at one store: a mix of packs, one size
 * (possibly under a promotion) or a loose quantity. Ties go to the least surplus, then fewest packs.
 * `qty` must be finite and > 0. Returns null with no candidates.
 */
export function coverLine(qty: number, candidates: readonly CoverCandidate[]): Cover | null {
  if (!(qty > 0) || !Number.isFinite(qty) || candidates.length === 0) return null;
  const state: { best: Option | null } = { best: null };
  const consider = (o: Option): void => {
    if (state.best === null || better(o, state.best)) state.best = o;
  };

  const packs = candidates.filter((c) => !c.loose && c.packSize > 0).sort(byProduct);
  for (const c of packs) {
    const count = Math.max(1, Math.ceil(qty / c.packSize - EPS));
    consider(
      option(
        [
          {
            pick: { storeProductId: c.id, size: c.packSize, count, promo: false },
            cents: c.priceCents * count,
            spread: c.spread,
          },
        ],
        c.packSize * count,
      ),
    );
    if (c.promo && c.promo.priceCents < c.priceCents) {
      const k = Math.max(count, c.promo.minPacks);
      consider(
        option(
          [
            {
              pick: { storeProductId: c.id, size: c.packSize, count: k, promo: true },
              cents: c.promo.priceCents * k,
              spread: c.spread,
            },
          ],
          c.packSize * k,
        ),
      );
    }
  }

  for (const c of candidates.filter((x) => x.loose).sort(byProduct)) {
    const lp = loosePackSize(c.unit);
    const buy = c.unit === 'unit' ? Math.max(1, Math.ceil(qty - EPS)) : qty;
    consider(
      option(
        [
          {
            pick: { storeProductId: c.id, size: buy, count: 1, promo: false },
            cents: (c.priceCents * buy) / lp,
            spread: c.spread,
          },
        ],
        buy,
      ),
    );
    const k = Math.max(1, Math.ceil(qty / lp - EPS));
    if (c.promo && c.promo.priceCents < c.priceCents && k >= c.promo.minPacks) {
      consider(
        option(
          [
            {
              pick: { storeProductId: c.id, size: lp, count: k, promo: true },
              cents: c.promo.priceCents * k,
              spread: c.spread,
            },
          ],
          lp * k,
        ),
      );
    }
  }

  // Mixed packs: cheapest product per integer size, the best few by unit price.
  const bySize = new Map<number, CoverCandidate>();
  for (const c of packs)
    if (Number.isInteger(c.packSize) && !bySize.has(c.packSize)) bySize.set(c.packSize, c);
  const sizes = [...bySize.values()]
    .sort(
      (a, b) => a.priceCents / a.packSize - b.priceCents / b.packSize || b.packSize - a.packSize,
    )
    .slice(0, GROCERY_BOUNDS.packs.max)
    .sort((a, b) => b.packSize - a.packSize);
  const mix = packMix(Math.ceil(qty - EPS), sizes);
  if (mix) consider(mix);

  const o = state.best;
  if (o === null) return null;
  return {
    picks: o.picks,
    buy: o.buy,
    surplus: Math.max(0, o.buy - qty),
    cents: o.cents,
    low: o.low,
    high: o.high,
  };
}
