import type { IsoDate } from '../dates';
import { listSections, type ListItem } from '../grocery/list';
import type { BasketComparison, Money3, Split, StoreComparison, Verdict } from './compare';
import type { ConfidenceLevel, EstimateLine } from './types';

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The list lines worth pricing for the week starting `start`: what `listSections` shows in the
 * aisles, "check at home" and the cart (never "at home", removed or expired-from-cart items).
 * Manual items count in both weeks. Sorted by id; the client and the server share this function.
 */
export function basketLines(
  items: readonly ListItem[],
  start: IsoDate,
  today: IsoDate,
): EstimateLine[] {
  const s = listSections(items, start, today);
  const shown = [...s.aisles.flatMap((a) => a.items), ...s.toCheck, ...s.cart];
  return shown
    .map((i) => ({ id: i.id, key: i.key, unit: i.unit, qty: i.qty }))
    .sort((a, b) => cmp(a.id, b.id));
}

export type BudgetState = 'over' | 'near' | 'withinSoFar' | 'within';

export interface BudgetStatus {
  readonly status: BudgetState;
  /** Only when `status` is `over`: how far each end of the range is above the budget (cents). */
  readonly over: Money3 | null;
}

/** Where a range sits against a weekly budget. Total and exclusive; money in cents. */
export function budgetStatus(range: Money3, missing: number, budgetCents: number): BudgetStatus {
  if (range.low > budgetCents)
    return {
      status: 'over',
      over: {
        low: range.low - budgetCents,
        mid: range.mid - budgetCents,
        high: range.high - budgetCents,
      },
    };
  if (range.high > budgetCents) return { status: 'near', over: null };
  return { status: missing > 0 ? 'withinSoFar' : 'within', over: null };
}

export interface StoreSummary {
  readonly id: string;
  readonly low: number;
  readonly mid: number;
  readonly high: number;
  readonly coverage: number;
  readonly eligible: boolean;
  readonly confidence: ConfidenceLevel;
  readonly priced: number;
  readonly missing: number;
  readonly assumed: number;
  readonly promoLines: number;
}

export interface BasketReference {
  readonly storeId: string;
  readonly low: number;
  readonly mid: number;
  readonly high: number;
  readonly missing: number;
}

export interface BasketSummary {
  readonly stores: readonly StoreSummary[];
  readonly verdict: Verdict;
  readonly split: Split | null;
  readonly reference: BasketReference | null;
  /** Line ids with no price at the reference store (or at every store when there is none). */
  readonly missing: readonly string[];
  readonly budget: BudgetStatus | null;
}

export interface SummaryOptions {
  readonly mainStoreId: string | null;
  readonly budgetCents: number | null;
}

function summaryOf(s: StoreComparison): StoreSummary {
  const e = s.estimate;
  return {
    id: s.id,
    low: e.low,
    mid: e.mid,
    high: e.high,
    coverage: s.coverage,
    eligible: s.eligible,
    confidence: e.confidence,
    priced: e.priced,
    missing: e.missing.length,
    assumed: e.assumed,
    promoLines: e.promoLines,
  };
}

/**
 * The reference store for the budget: the main store if it can be compared, else the clearly
 * cheapest store, else the cheapest comparable one by full total, else none.
 */
export function referenceStore(
  stores: readonly StoreComparison[],
  verdict: Verdict,
  mainStoreId: string | null,
): StoreComparison | null {
  const main = stores.find((s) => s.id === mainStoreId);
  if (main?.eligible) return main;
  if (verdict.kind === 'cheapest') {
    const c = stores.find((s) => s.id === verdict.storeId);
    if (c) return c;
  }
  const eligible = stores
    .filter((s) => s.eligible)
    .sort((a, b) => a.estimate.mid - b.estimate.mid || cmp(a.id, b.id));
  return eligible[0] ?? null;
}

/** A brief, household-level digest of a store comparison, with the budget status. Pure. */
export function summariseBasket(cmpResult: BasketComparison, opts: SummaryOptions): BasketSummary {
  const all = cmpResult.stores;
  const mainId = all.some((s) => s.id === opts.mainStoreId) ? opts.mainStoreId : null;
  const rank = (s: StoreComparison): number => (s.id === mainId ? 0 : s.eligible ? 1 : 2);
  const ordered = [...all].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (ra === 1) return a.estimate.mid - b.estimate.mid || cmp(a.id, b.id);
    if (ra === 2) return b.coverage - a.coverage || cmp(a.id, b.id);
    return 0;
  });

  const ref = referenceStore(all, cmpResult.verdict, mainId);
  const reference: BasketReference | null = ref
    ? {
        storeId: ref.id,
        low: ref.estimate.low,
        mid: ref.estimate.mid,
        high: ref.estimate.high,
        missing: ref.estimate.missing.length,
      }
    : null;

  let missing: string[];
  if (ref) missing = ref.estimate.missing.map((m) => m.id);
  else {
    const [first, ...rest] = all;
    const sets = rest.map((s) => new Set(s.estimate.missing.map((m) => m.id)));
    missing = first
      ? first.estimate.missing.map((m) => m.id).filter((id) => sets.every((x) => x.has(id)))
      : [];
  }
  missing = [...missing].sort(cmp);

  const budget =
    opts.budgetCents !== null && reference
      ? budgetStatus(reference, reference.missing, opts.budgetCents)
      : null;

  return {
    stores: ordered.map(summaryOf),
    verdict: cmpResult.verdict,
    split: cmpResult.split,
    reference,
    missing,
    budget,
  };
}
