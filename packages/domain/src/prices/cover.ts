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

function gcd(a: number, b: number): number {
  let x = a;
  let y = b;
  while (y !== 0) {
    const r = x % y;
    x = y;
    y = r;
  }
  return x;
}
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

// One number per DP state, `cost * KEY + packs`, so a single min orders by cost, then by fewest
// packs. Exact while costs are integer cents: a state never holds KEY packs (each pack is >= 1
// unit and states stop at coverExactMax).
const KEY = 1024;

interface MixTable {
  /** Largest state the table was built for. */
  readonly top: number;
  /** Index of state 0 (the largest size). Entries before it are unreachable: Infinity. */
  readonly off: number;
  readonly key: Float64Array;
}

// The DP table depends only on the sizes and prices, not on the quantity, so lines that share a
// candidate set reuse it. Memoisation only: the result is the same with or without it.
const MIX_CACHE = new Map<string, MixTable>();
const MIX_CACHE_MAX = 256;
// A candidate set seen once is built in a shared scratch table and only cached (in its own array)
// when it comes back, so a cold run does not allocate a table per line.
const MIX_SEEN = new Set<string>();
let scratch: Float64Array | null = null;

/** Empties the memo. For tests that measure a cold run. */
export function clearMixCache(): void {
  MIX_CACHE.clear();
  MIX_SEEN.clear();
}

/**
 * The table is built only as far as `need`, and grown (by doubling) when a larger line asks.
 * `u` has 2 to 4 entries (GROCERY_BOUNDS.packs.max).
 */
function mixTable(sizes: readonly CoverCandidate[], u: readonly number[], need: number): MixTable {
  const id = sizes.map((c) => String(c.packSize) + '@' + String(c.priceCents)).join('|');
  const hit = MIX_CACHE.get(id);
  if (hit && hit.top >= need) return hit;
  const top = Math.min(PRICE_BOUNDS.coverExactMax, Math.max(need, hit ? hit.top * 2 : 0));
  const m = u.length;
  if (m < 1 || m > 4) throw new RangeError('mixTable takes 1 to 4 sizes');
  // Unrolled over four sizes; a missing one repeats the first, which never changes the min.
  const s0 = at(u, 0);
  const s1 = at(u, Math.min(1, m - 1));
  const s2 = at(u, Math.min(2, m - 1));
  const s3 = at(u, Math.min(3, m - 1));
  const p0 = nth(sizes, 0).priceCents * KEY + 1;
  const p1 = nth(sizes, Math.min(1, m - 1)).priceCents * KEY + 1;
  const p2 = nth(sizes, Math.min(2, m - 1)).priceCents * KEY + 1;
  const p3 = nth(sizes, Math.min(3, m - 1)).priceCents * KEY + 1;
  const off = Math.max(s0, s1, s2, s3);
  const once = !hit && !MIX_SEEN.has(id);
  let key: Float64Array;
  if (once) {
    if (MIX_SEEN.size >= MIX_CACHE_MAX * 4) MIX_SEEN.clear();
    MIX_SEEN.add(id);
    scratch ??= new Float64Array(2 * (PRICE_BOUNDS.coverExactMax + 1));
    key = scratch;
  } else key = new Float64Array(off + top + 1);
  key.fill(Infinity, 0, off);
  key[off] = 0;
  for (let b = off + 1; b <= off + top; b++) {
    key[b] = Math.min(
      (key[b - s0] ?? Infinity) + p0,
      (key[b - s1] ?? Infinity) + p1,
      (key[b - s2] ?? Infinity) + p2,
      (key[b - s3] ?? Infinity) + p3,
    );
  }
  const table = { top, off, key };
  if (once) return table;
  if (MIX_CACHE.size >= MIX_CACHE_MAX) MIX_CACHE.clear();
  MIX_CACHE.set(id, table);
  return table;
}

/**
 * Cheapest mix of integer-size packs (regular prices) covering `n` units; null above the state cap,
 * or when a price is not whole cents within bounds (the DP key needs them; 060 validation
 * guarantees them).
 */
function packMix(n: number, sizes: readonly CoverCandidate[], bound: number): Option | null {
  if (sizes.length < 2) return null;
  let g = 0;
  for (const c of sizes) {
    const p = c.priceCents;
    if (!Number.isInteger(p) || p < 0 || p > PRICE_BOUNDS.priceCents.max) return null;
    g = gcd(g, c.packSize);
  }
  const u: number[] = [];
  let largest = 0;
  for (const c of sizes) {
    const x = c.packSize / g;
    u.push(x);
    if (x > largest) largest = x;
  }
  const nU = Math.ceil(n / g);
  const top = nU + largest - 1;
  if (top > PRICE_BOUNDS.coverExactMax) return null;
  const { key, off } = mixTable(sizes, u, top);
  // The first state with the lowest cost: a key below `lim` (= best cost * KEY) costs less.
  let bestT = -1;
  let lim = Infinity;
  for (let t = nU; t <= top; t++) {
    const k = key[off + t] ?? Infinity;
    if (k < lim) {
      lim = k - (k % KEY);
      bestT = t;
    }
  }
  // A mix dearer than `bound` (the best option so far) would be dropped: skip building it.
  if (bestT < 0 || lim / KEY > bound) return null;
  // Walk back: the first size that reaches each state's min, as the DP's tie rule.
  const m = sizes.length;
  const step: number[] = [];
  const add: number[] = [];
  const counts: number[] = [];
  for (const c of sizes) {
    step.push(c.packSize / g);
    add.push(c.priceCents * KEY + 1);
    counts.push(0);
  }
  for (let t = bestT; t > 0;) {
    const v = key[off + t] ?? Infinity;
    let i = 0;
    while (i < m && (key[off + t - (step[i] ?? 0)] ?? Infinity) + (add[i] ?? 0) !== v) i++;
    if (i === m) throw new RangeError('pack mix walk-back lost its path');
    counts[i] = (counts[i] ?? 0) + 1;
    t -= step[i] ?? 0;
  }
  const parts: { pick: PackPick; cents: number; spread: number }[] = [];
  for (let i = 0; i < m; i++) {
    const count = counts[i] ?? 0;
    if (count === 0) continue;
    const c = nth(sizes, i);
    parts.push({
      pick: { storeProductId: c.id, size: c.packSize, count, promo: false },
      cents: c.priceCents * count,
      spread: c.spread,
    });
  }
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
  const mix = packMix(Math.ceil(qty - EPS), sizes, state.best?.cents ?? Infinity);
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
