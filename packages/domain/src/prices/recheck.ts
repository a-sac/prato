import type { IsoDate } from '../dates';
import { normaliseName } from '../foods/normalise';
import type { ItemKey } from '../grocery/types';
import type { IngredientUnit } from '../recipes/types';
import type { BasketSummary } from './basket';
import { PRICE_BOUNDS } from './bounds';
import type { BasketComparison, CompareInput, CompareStore } from './compare';
import { effectivePrice, isStale, MAX_SPREAD, type EffectivePrice } from './effective';
import type { PricedLine, PricePoint, StoreProduct } from './types';
import { loosePackSize } from './unit-price';

/** Items `stale` returns per call (063). */
export const STALE_LIMIT = 5;

/** Worth re-checking now: old or untrusted, and not recorded within the cooldown. */
export function recheckDue(e: EffectivePrice): boolean {
  return isStale(e) && e.ageDays > PRICE_BOUNDS.recheckCooldownDays;
}

export type RecheckKind = 'old' | 'missing' | 'unpriced';
const KIND_RANK: Readonly<Record<RecheckKind, number>> = { old: 0, missing: 1, unpriced: 2 };

export interface RecheckStore extends CompareStore {
  readonly name: string;
}

export interface RecheckInput extends CompareInput {
  readonly stores: readonly RecheckStore[];
}

export interface RecheckPack {
  readonly unit: IngredientUnit;
  /** Pack size in g, ml or units; the fixed size for a loose item. */
  readonly size: number;
  readonly loose: boolean;
}

export interface RecheckCandidate {
  readonly kind: RecheckKind;
  /** Cents at stake. */
  readonly score: number;
  readonly storeId: string;
  readonly storeName: string;
  readonly lineId: string;
  readonly key: ItemKey;
  readonly pack: RecheckPack | null;
  /** The last regular price at that store, when it has one. */
  readonly last: { readonly cents: number; readonly on: IsoDate } | null;
}

export type RecheckResult =
  | { readonly ok: true; readonly candidates: readonly RecheckCandidate[] }
  | { readonly ok: false; readonly error: 'unknownStore'; readonly known: readonly string[] };

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function packOf(sp: StoreProduct): RecheckPack {
  return {
    unit: sp.unit,
    size: sp.loose ? loosePackSize(sp.unit) : sp.packSize,
    loose: sp.loose,
  };
}

function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  const hi = s[m] ?? 0;
  return s.length % 2 === 1 ? hi : ((s[m - 1] ?? hi) + hi) / 2;
}

/**
 * The (store, line) pairs worth a look, richest first (spec 063 AC4): `old` prices in use,
 * lines `missing` at a store that otherwise prices the basket, and lines `unpriced` anywhere.
 * Pure and total; one candidate per (store, line).
 */
export function recheckCandidates(opts: {
  readonly cmp: BasketComparison;
  readonly input: RecheckInput;
  readonly summary: BasketSummary;
  readonly store?: string;
}): RecheckResult {
  const { input, summary } = opts;
  const stores = input.stores;
  const names = new Map(stores.map((s) => [s.id, s.name] as const));
  const nameKey = (id: string): string => normaliseName(names.get(id) ?? '');

  let only: string | null = null;
  if (opts.store !== undefined) {
    const want = normaliseName(opts.store);
    const hit = stores.find((s) => normaliseName(s.name) === want);
    if (!hit || want === '')
      return {
        ok: false,
        error: 'unknownStore',
        known: stores
          .map((s) => s.name)
          .sort((a, b) => cmp(normaliseName(a), normaliseName(b)) || cmp(a, b)),
      };
    only = normaliseName(hit.name);
  }

  const out: RecheckCandidate[] = [];
  const spOf = (st: RecheckStore): Map<string, StoreProduct> =>
    new Map(st.storeProducts.map((p) => [p.id, p] as const));
  const pointsOf = (st: RecheckStore): Map<string, PricePoint[]> => {
    const m = new Map<string, PricePoint[]>();
    for (const p of st.points) {
      const l = m.get(p.storeProductId);
      if (l) l.push(p);
      else m.set(p.storeProductId, [p]);
    }
    return m;
  };
  const byStore = new Map(stores.map((s) => [s.id, s] as const));
  const lineMaps = new Map<string, Map<string, PricedLine>>();
  for (const c of opts.cmp.stores)
    lineMaps.set(c.id, new Map(c.estimate.lines.map((l) => [l.id, l] as const)));

  const keep = (storeId: string): boolean => only === null || nameKey(storeId) === only;
  const keysOf = new Map<string, ItemKey>();
  for (const l of input.lines) keysOf.set(l.id, l.key);

  for (const c of opts.cmp.stores) {
    const st = byStore.get(c.id);
    if (!st) continue;
    const sps = spOf(st);
    const pts = pointsOf(st);

    if (keep(c.id)) {
      for (const l of c.estimate.lines) {
        for (const pick of l.picks) {
          const sp = sps.get(pick.storeProductId);
          if (!sp) continue;
          const eff = effectivePrice(pts.get(sp.id) ?? [], input.today);
          if (!eff || !recheckDue(eff)) continue;
          out.push({
            kind: 'old',
            score: (l.high - l.low) / 2,
            storeId: c.id,
            storeName: st.name,
            lineId: l.id,
            key: l.key,
            pack: packOf(sp),
            last: { cents: eff.point.priceCents, on: eff.point.observedOn },
          });
          break;
        }
      }
    }

    if (keep(c.id) && c.estimate.priced >= 1) {
      for (const m of c.estimate.missing) {
        const others: { mid: number; storeId: string; line: PricedLine }[] = [];
        for (const o of opts.cmp.stores) {
          if (o.id === c.id) continue;
          const line = lineMaps.get(o.id)?.get(m.id);
          if (line) others.push({ mid: line.mid, storeId: o.id, line });
        }
        if (others.length === 0) continue;
        others.sort((a, b) => a.mid - b.mid || cmp(a.storeId, b.storeId));
        const best = others[0];
        const pick = best?.line.picks[0];
        const bestStore = best ? byStore.get(best.storeId) : undefined;
        const sp = pick && bestStore ? spOf(bestStore).get(pick.storeProductId) : undefined;
        out.push({
          kind: 'missing',
          score: median(others.map((o) => o.mid)) * MAX_SPREAD,
          storeId: c.id,
          storeName: st.name,
          lineId: m.id,
          key: m.key,
          pack: sp ? packOf(sp) : null,
          last: null,
        });
      }
    }
  }

  // Unpriced anywhere: at the reference store, else where most lines are priced.
  if (opts.cmp.stores.length > 0) {
    const host =
      summary.reference?.storeId ??
      [...opts.cmp.stores].sort(
        (a, b) =>
          b.estimate.priced - a.estimate.priced ||
          cmp(nameKey(a.id), nameKey(b.id)) ||
          cmp(a.id, b.id),
      )[0]?.id;
    const hostStore = host === undefined ? undefined : byStore.get(host);
    if (hostStore && keep(hostStore.id)) {
      const first = opts.cmp.stores[0];
      for (const m of first?.estimate.missing ?? []) {
        if (opts.cmp.stores.every((s) => s.estimate.missing.some((x) => x.id === m.id)))
          out.push({
            kind: 'unpriced',
            score: 0,
            storeId: hostStore.id,
            storeName: hostStore.name,
            lineId: m.id,
            key: keysOf.get(m.id) ?? m.key,
            pack: null,
            last: null,
          });
      }
    }
  }

  out.sort(
    (a, b) =>
      b.score - a.score ||
      KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
      cmp(a.key, b.key) ||
      cmp(normaliseName(a.storeName), normaliseName(b.storeName)) ||
      cmp(a.lineId, b.lineId) ||
      cmp(a.storeId, b.storeId),
  );
  return { ok: true, candidates: out };
}
