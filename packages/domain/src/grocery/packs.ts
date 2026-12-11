import type { IngredientUnit } from '../recipes/types';
import { kitchenStep } from '../servings/round';
import { GROCERY_BOUNDS } from './bounds';
import type { PackCount } from './types';

const EPS = 1e-9;

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

const at = (a: ArrayLike<number>, i: number): number => a[i] ?? 0;

/**
 * Packs covering `need`: smallest total >= need, then fewest packs, then larger packs.
 * Sizes are integers; the result is sorted by size, largest first. Need <= 0 gives no packs.
 */
export function choosePacks(need: number, sizes: readonly number[]): PackCount[] {
  if (!Number.isFinite(need)) return [];
  const n = Math.ceil(need - EPS);
  const desc = [...new Set(sizes)]
    .filter((s) => Number.isInteger(s) && s > 0 && s <= GROCERY_BOUNDS.packs.maxSize)
    .sort((a, b) => b - a)
    .slice(0, GROCERY_BOUNDS.packs.max);
  if (n <= 0 || desc.length === 0) return [];
  const big = at(desc, 0);
  if (desc.length === 1) return [{ size: big, count: Math.ceil(n / big) }];
  // Work in units of the sizes' gcd: same optimum, far fewer states.
  const g = desc.reduce(gcd, 0);
  const sizesU = desc.map((s) => s / g);
  const largest = at(sizesU, 0);
  const nU = Math.ceil(n / g);
  if (nU + largest - 1 > GROCERY_BOUNDS.exactMax) {
    // Bounded cost: beyond the cap, largest packs only (an upper bound on the optimum).
    return [{ size: big, count: Math.ceil(n / big) }];
  }
  const k = desc.length;
  const top = nU + largest - 1;
  const total = new Int32Array(top + 1).fill(-1);
  const cnt = desc.map(() => new Int32Array(top + 1));
  total[0] = 0;
  /** Is coin `i` a better last coin than `j` at total `t`? (Both are valid.) */
  const better = (i: number, j: number, t: number): boolean => {
    const ci = at(sizesU, i);
    const cj = at(sizesU, j);
    const ti = at(total, t - ci) + 1;
    const tj = at(total, t - cj) + 1;
    if (ti !== tj) return ti < tj;
    for (let m = 0; m < k; m++) {
      const col = cnt[m] as Int32Array;
      const a = at(col, t - ci) + (m === i ? 1 : 0);
      const b = at(col, t - cj) + (m === j ? 1 : 0);
      if (a !== b) return a > b;
    }
    return false;
  };
  for (let t = 1; t <= top; t++) {
    let best = -1;
    for (let i = 0; i < k; i++) {
      const c = at(sizesU, i);
      if (c > t || at(total, t - c) < 0) continue;
      if (best < 0 || better(i, best, t)) best = i;
    }
    if (best < 0) continue;
    const bc = at(sizesU, best);
    total[t] = at(total, t - bc) + 1;
    for (let m = 0; m < k; m++) {
      const col = cnt[m] as Int32Array;
      col[t] = at(col, t - bc) + (m === best ? 1 : 0);
    }
  }
  for (let t = nU; t <= top; t++) {
    if (at(total, t) < 0) continue;
    const out: PackCount[] = [];
    for (let j = 0; j < k; j++) {
      const count = (cnt[j] as Int32Array)[t] ?? 0;
      if (count > 0) out.push({ size: at(desc, j), count });
    }
    return out;
  }
  return [{ size: big, count: Math.ceil(n / big) }];
}

/** Total of a pack combination. */
export function packTotal(packs: readonly PackCount[]): number {
  return packs.reduce((s, p) => s + p.size * p.count, 0);
}

/** Loose items: units round up to whole units, g/ml up to the kitchen step. `buy >= need`. */
export function buyRound(need: number, unit: IngredientUnit): number {
  if (!Number.isFinite(need) || need <= 0) return 0;
  if (unit === 'unit') return Math.max(1, Math.ceil(need - EPS));
  const step = kitchenStep(need);
  let r = Math.ceil(need / step) * step;
  if (r - step >= need) r -= step;
  return r;
}
