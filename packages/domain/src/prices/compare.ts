import type { IsoDate } from '../dates';
import { PRICE_BOUNDS } from './bounds';
import { estimateStore } from './estimate';
import type { EstimateLine, PricedLine, PricePoint, StoreEstimate, StoreProduct } from './types';

/** A range in unrounded cents. Show it with `displayRange`. */
export interface Money3 {
  readonly low: number;
  readonly mid: number;
  readonly high: number;
}

export interface CompareStore {
  readonly id: string;
  readonly storeProducts: readonly StoreProduct[];
  readonly points: readonly PricePoint[];
}

export interface CompareInput {
  readonly lines: readonly EstimateLine[];
  readonly stores: readonly CompareStore[];
  readonly today: IsoDate;
}

export interface StoreComparison {
  readonly id: string;
  readonly estimate: StoreEstimate;
  /** priced / (priced + missing). */
  readonly coverage: number;
  readonly eligible: boolean;
}

export type Verdict =
  | { readonly kind: 'unknown'; readonly reason: 'noPrices' | 'oneStore' | 'lowCoverage' }
  | { readonly kind: 'cheapest'; readonly storeId: string; readonly saving: Money3 }
  | { readonly kind: 'similar'; readonly storeIds: readonly string[] };

export interface Split {
  readonly primary: string;
  readonly secondary: string;
  /** Line ids to buy at the secondary store. */
  readonly moved: readonly string[];
  /** Line ids missing at the primary and priced at the secondary: reported, not counted. */
  readonly fills: readonly string[];
  readonly saving: Money3;
}

export interface BasketComparison {
  readonly stores: readonly StoreComparison[];
  readonly compared: { readonly ids: readonly string[]; readonly notCompared: readonly string[] };
  readonly verdict: Verdict;
  readonly split: Split | null;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A store's own priced lines over the common basket, summed. Nothing is borrowed. */
export function commonTotals(estimate: StoreEstimate, common: ReadonlySet<string>): Money3 {
  let low = 0;
  let mid = 0;
  let high = 0;
  for (const l of estimate.lines) {
    if (!common.has(l.id)) continue;
    low += l.low;
    mid += l.mid;
    high += l.high;
  }
  return { low, mid, high };
}

/** `best` is clearly lower than `other`: ranges do not overlap and the mid gap is big enough. */
export function clearlyLower(best: Money3, other: Money3): boolean {
  const { clearAbsCents, clearRel } = PRICE_BOUNDS.compare;
  return (
    best.high < other.low && other.mid - best.mid >= Math.max(clearAbsCents, clearRel * other.mid)
  );
}

export interface Entry {
  readonly id: string;
  readonly estimate: StoreEstimate;
  readonly totals: Money3;
  readonly byId: ReadonlyMap<string, PricedLine>;
}

/** The least low-end saving, in cents, that makes a split worth a second trip. */
export function splitThreshold(
  primaryMid: number,
  bounds: { readonly minSavingCents: number; readonly minSavingShare: number } = PRICE_BOUNDS.split,
): number {
  return Math.max(bounds.minSavingCents, bounds.minSavingShare * primaryMid);
}

/** The two-store split from `primary` to the best other store, or null when it does not pay. */
export function suggestSplit(
  primary: Entry,
  others: readonly Entry[],
  common: ReadonlySet<string>,
  bounds: { readonly minSavingCents: number; readonly minSavingShare: number } = PRICE_BOUNDS.split,
): Split | null {
  const threshold = splitThreshold(primary.estimate.mid, bounds);
  let best: Split | null = null;
  for (const t of others) {
    const moved: string[] = [];
    let low = 0;
    let mid = 0;
    let high = 0;
    for (const id of [...common].sort(cmp)) {
      const p = primary.byId.get(id);
      const q = t.byId.get(id);
      if (!p || !q || !(p.low > q.high)) continue;
      moved.push(id);
      low += p.low - q.high;
      mid += p.mid - q.mid;
      high += p.high - q.low;
    }
    if (moved.length === 0 || low < threshold) continue;
    const fills = primary.estimate.missing
      .map((m) => m.id)
      .filter((id) => t.byId.has(id))
      .sort(cmp);
    const cand: Split = {
      primary: primary.id,
      secondary: t.id,
      moved,
      fills,
      saving: { low, mid, high },
    };
    if (
      best === null ||
      low > best.saving.low ||
      (low === best.saving.low &&
        (mid > best.saving.mid || (mid === best.saving.mid && cmp(t.id, best.secondary) < 0)))
    )
      best = cand;
  }
  return best;
}

/**
 * Compares stores on the same items. Each store is priced alone (`estimateStore`); only lines that
 * every eligible store has priced, with a quantity, are compared. "Cheapest" needs a clear gap,
 * otherwise the stores are "similar". Gaps are reported, never filled. All money is a range.
 */
export function compareBasket(input: CompareInput): BasketComparison {
  const valid = input.lines.filter((l) => l.qty === null || (Number.isFinite(l.qty) && l.qty > 0));
  const stores: StoreComparison[] = [...input.stores]
    .sort((a, b) => cmp(a.id, b.id))
    .map((s) => {
      const estimate = estimateStore({
        lines: valid,
        storeProducts: s.storeProducts,
        points: s.points,
        today: input.today,
      });
      const total = estimate.priced + estimate.missing.length;
      const coverage = total === 0 ? 0 : estimate.priced / total;
      return {
        id: s.id,
        estimate,
        coverage,
        eligible: coverage >= PRICE_BOUNDS.compare.minCoverage,
      };
    });

  const elig = stores.filter((s) => s.eligible);
  const maps = elig.map((s) => new Map(s.estimate.lines.map((l) => [l.id, l] as const)));
  const common = new Set<string>();
  if (elig.length > 0) {
    for (const l of valid) {
      if (maps.every((m) => m.get(l.id)?.assumed === false)) common.add(l.id);
    }
  }
  const compared = {
    ids: [...common].sort(cmp),
    notCompared: valid
      .map((l) => l.id)
      .filter((id) => !common.has(id))
      .sort(cmp),
  };

  const none = (reason: 'noPrices' | 'oneStore' | 'lowCoverage'): BasketComparison => ({
    stores,
    compared,
    verdict: { kind: 'unknown', reason },
    split: null,
  });
  if (elig.length === 0) return none('noPrices');
  if (elig.length === 1) return none('oneStore');
  if (common.size < PRICE_BOUNDS.compare.minCommonShare * valid.length) return none('lowCoverage');

  const entries: Entry[] = elig
    .map((s, i) => ({
      id: s.id,
      estimate: s.estimate,
      totals: commonTotals(s.estimate, common),
      byId: maps[i] ?? new Map<string, PricedLine>(),
    }))
    .sort((a, b) => a.totals.mid - b.totals.mid || cmp(a.id, b.id));
  const best = entries[0];
  if (!best) return none('noPrices');
  const rest = entries.slice(1);
  const leaders = [best, ...rest.filter((t) => !clearlyLower(best.totals, t.totals))];
  const runnerUp = rest[0];
  const verdict: Verdict =
    leaders.length === 1 && runnerUp
      ? {
          kind: 'cheapest',
          storeId: best.id,
          saving: {
            low: runnerUp.totals.low - best.totals.high,
            mid: runnerUp.totals.mid - best.totals.mid,
            high: runnerUp.totals.high - best.totals.low,
          },
        }
      : { kind: 'similar', storeIds: leaders.map((e) => e.id) };

  return { stores, compared, verdict, split: suggestSplit(best, rest, common) };
}
