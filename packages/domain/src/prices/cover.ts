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

interface MixTable {
  /** Largest state the table was built for. */
  readonly top: number;
  readonly cost: Float64Array;
  readonly packs: Int32Array;
  readonly last: Int32Array;
}

// The DP table depends only on the sizes and prices, not on the quantity, so lines that share a
// candidate set reuse it. Memoisation only: the result is the same with or without it.
const MIX_CACHE = new Map<string, MixTable>();
const MIX_CACHE_MAX = 256;

/** Empties the memo. For tests that measure a cold run. */
export function clearMixCache(): void {
  MIX_CACHE.clear();
}

/** The table is built only as far as `need`, and grown (by doubling) when a larger line asks. */
function mixTable(sizes: readonly CoverCandidate[], u: readonly number[], need: number): MixTable {
  const key = sizes.map((c) => String(c.packSize) + '@' + String(c.priceCents)).join('|');
  const hit = MIX_CACHE.get(key);
  if (hit && hit.top >= need) return hit;
  const top = Math.min(PRICE_BOUNDS.coverExactMax, Math.max(need, hit ? hit.top * 2 : 0));
  const cost = new Float64Array(top + 1);
  const packs = new Int32Array(top + 1);
  const last = new Int32Array(top + 1);
  last[0] = -1;
  const m = sizes.length;
  const step = Int32Array.from(u);
  const price = Float64Array.from(sizes, (c) => c.priceCents);
  cost[0] = 0;
  for (let t = 1; t <= top; t++) {
    let bc = Infinity;
    let bp = 0;
    let bi = -1;
    for (let i = 0; i < m; i++) {
      const c = step[i] ?? 0;
      if (c > t) continue;
      const prev = cost[t - c] ?? Infinity;
      if (prev === Infinity) continue;
      const cc = prev + (price[i] ?? 0);
      const pp = (packs[t - c] ?? 0) + 1;
      if (cc < bc || (cc === bc && pp < bp)) {
        bc = cc;
        bp = pp;
        bi = i;
      }
    }
    cost[t] = bc;
    packs[t] = bp;
    last[t] = bi;
  }
  if (MIX_CACHE.size >= MIX_CACHE_MAX) MIX_CACHE.clear();
  const table = { top, cost, packs, last };
  MIX_CACHE.set(key, table);
  return table;
}

/** Cheapest mix of integer-size packs (regular prices) covering `n` units; null above the state cap. */
function packMix(n: number, sizes: readonly CoverCandidate[]): Option | null {
  if (sizes.length < 2) return null;
  const g = sizes.reduce((acc, c) => gcd(acc, c.packSize), 0);
  const u = sizes.map((c) => c.packSize / g);
  let largest = 0;
  for (const x of u) if (x > largest) largest = x;
  const nU = Math.ceil(n / g);
  const top = nU + largest - 1;
  if (top > PRICE_BOUNDS.coverExactMax) return null;
  const { cost, last } = mixTable(sizes, u, top);
  let bestT = -1;
  let bestC = Infinity;
  for (let t = nU; t <= top; t++) {
    const c = cost[t] ?? Infinity;
    if (c < bestC) {
      bestC = c;
      bestT = t;
    }
  }
  if (bestT < 0) return null;
  const counts: number[] = sizes.map(() => 0);
  for (let t = bestT; t > 0;) {
    const i = at(last, t);
    counts[i] = (counts[i] ?? 0) + 1;
    t -= at(u, i);
  }
  const parts: { pick: PackPick; cents: number; spread: number }[] = [];
  counts.forEach((count, i) => {
    if (count === 0) return;
    const c = nth(sizes, i);
    parts.push({
      pick: { storeProductId: c.id, size: c.packSize, count, promo: false },
      cents: c.priceCents * count,
      spread: c.spread,
    });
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
  // `cents` is the option's cost, so a dearer option is never built.
  const consider = (cents: number, make: () => Option): void => {
    if (state.best !== null && cents > state.best.cents) return;
    const o = make();
    if (state.best === null || better(o, state.best)) state.best = o;
  };

  const packs: CoverCandidate[] = [];
  const loose: CoverCandidate[] = [];
  for (const c of candidates) {
    if (c.loose) loose.push(c);
    else if (c.packSize > 0) packs.push(c);
  }
  packs.sort(byProduct);
  loose.sort(byProduct);
  for (const c of packs) {
    const count = Math.max(1, Math.ceil(qty / c.packSize - EPS));
    consider(c.priceCents * count, () =>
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
    const promo = c.promo;
    if (promo && promo.priceCents < c.priceCents) {
      const k = Math.max(count, promo.minPacks);
      consider(promo.priceCents * k, () =>
        option(
          [
            {
              pick: { storeProductId: c.id, size: c.packSize, count: k, promo: true },
              cents: promo.priceCents * k,
              spread: c.spread,
            },
          ],
          c.packSize * k,
        ),
      );
    }
  }

  for (const c of loose) {
    const lp = loosePackSize(c.unit);
    const buy = c.unit === 'unit' ? Math.max(1, Math.ceil(qty - EPS)) : qty;
    consider((c.priceCents * buy) / lp, () =>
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
    const promo = c.promo;
    if (promo && promo.priceCents < c.priceCents && k >= promo.minPacks) {
      consider(promo.priceCents * k, () =>
        option(
          [
            {
              pick: { storeProductId: c.id, size: lp, count: k, promo: true },
              cents: promo.priceCents * k,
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
  if (packs.length >= 2)
    for (const c of packs)
      if (Number.isInteger(c.packSize) && !bySize.has(c.packSize)) bySize.set(c.packSize, c);
  const sizes = [...bySize.values()]
    .sort(
      (a, b) => a.priceCents / a.packSize - b.priceCents / b.packSize || b.packSize - a.packSize,
    )
    .slice(0, GROCERY_BOUNDS.packs.max)
    .sort((a, b) => b.packSize - a.packSize);
  const mix = packMix(Math.ceil(qty - EPS), sizes);
  if (mix) consider(mix.cents, () => mix);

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
