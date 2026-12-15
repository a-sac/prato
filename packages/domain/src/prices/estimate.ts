import type { IsoDate } from '../dates';
import type { ItemKey } from '../grocery/types';
import type { IngredientUnit } from '../recipes/types';
import { coverLine, type CoverCandidate } from './cover';
import { effectivePrice, isStale, type EffectivePrice } from './effective';
import { loosePackSize } from './unit-price';
import type {
  ConfidenceLevel,
  EstimateLine,
  PricedLine,
  PricePoint,
  StoreEstimate,
  StoreProduct,
} from './types';

export interface StoreEstimateInput {
  readonly lines: readonly EstimateLine[];
  /** The products of the one store being estimated. */
  readonly storeProducts: readonly StoreProduct[];
  readonly points: readonly PricePoint[];
  readonly today: IsoDate;
}

interface Candidate {
  readonly cover: CoverCandidate;
  readonly eff: EffectivePrice;
}

function packOf(p: StoreProduct): number {
  return p.loose ? loosePackSize(p.unit) : p.packSize;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function confidenceOf(
  priced: number,
  missing: number,
  low: number,
  mid: number,
  high: number,
): ConfidenceLevel {
  const total = priced + missing;
  const coverage = total === 0 ? 0 : priced / total;
  const rel = mid > 0 ? (high - low) / (2 * mid) : Infinity;
  if (coverage >= 0.9 && rel <= 0.12) return 'high';
  if (coverage >= 0.6 && rel <= 0.3) return 'medium';
  return 'low';
}

/**
 * Cost of a list at one store as a range, in unrounded cents. Each line is priced with the cheapest
 * cover of the packs the store sells (`coverLine`). Lines with no price at this store are listed in
 * `missing` and add nothing: no price is borrowed from elsewhere or invented. Lines are handled in
 * canonical order, so the result does not depend on input order.
 */
export function estimateStore(input: StoreEstimateInput): StoreEstimate {
  const byProduct = new Map<string, PricePoint[]>();
  for (const pt of input.points) {
    const list = byProduct.get(pt.storeProductId);
    if (list) list.push(pt);
    else byProduct.set(pt.storeProductId, [pt]);
  }
  // key -> unit -> candidates. Nested maps, not a joined string key: this loop is hot (AC7).
  const candidatesByLine = new Map<string, Map<IngredientUnit, Candidate[]>>();
  const wanted = new Map<string, Set<IngredientUnit>>();
  for (const l of input.lines) {
    const units = wanted.get(l.key);
    if (units) units.add(l.unit);
    else wanted.set(l.key, new Set([l.unit]));
  }
  for (const sp of input.storeProducts) {
    if (sp.archived || wanted.get(sp.key)?.has(sp.unit) !== true) continue;
    const eff = effectivePrice(byProduct.get(sp.id) ?? [], input.today);
    if (!eff) continue;
    const pp = eff.promo;
    const c: Candidate = {
      cover: {
        id: sp.id,
        unit: sp.unit,
        packSize: packOf(sp),
        loose: sp.loose,
        priceCents: eff.point.priceCents,
        spread: eff.spread,
        promo:
          pp && pp.promoMinPacks !== null
            ? { priceCents: pp.priceCents, minPacks: pp.promoMinPacks }
            : null,
      },
      eff,
    };
    let byUnit = candidatesByLine.get(sp.key);
    if (!byUnit) {
      byUnit = new Map();
      candidatesByLine.set(sp.key, byUnit);
    }
    const list = byUnit.get(sp.unit);
    if (list) list.push(c);
    else byUnit.set(sp.unit, [c]);
  }

  const ordered = input.lines
    .filter((l) => l.qty === null || (Number.isFinite(l.qty) && l.qty > 0))
    .sort((a, b) => cmp(a.key, b.key) || cmp(a.unit, b.unit) || cmp(a.id, b.id));

  let low = 0;
  let mid = 0;
  let high = 0;
  let assumed = 0;
  let promoLines = 0;
  const lines: PricedLine[] = [];
  const missing: { id: string; key: ItemKey }[] = [];

  for (const line of ordered) {
    const cands = candidatesByLine.get(line.key)?.get(line.unit);
    const qty = line.qty ?? (cands ? Math.min(...cands.map((c) => c.cover.packSize)) : 0);
    const cover = cands
      ? coverLine(
          qty,
          cands.map((c) => c.cover),
        )
      : null;
    if (!cover) {
      missing.push({ id: line.id, key: line.key });
      continue;
    }
    const promo = cover.picks.some((p) => p.promo);
    lines.push({
      id: line.id,
      key: line.key,
      unit: line.unit,
      qty: line.qty,
      buy: cover.buy,
      surplus: cover.surplus,
      picks: cover.picks,
      low: cover.low,
      mid: cover.cents,
      high: cover.high,
      promo,
      assumed: line.qty === null,
      stale: cover.picks.some((p) => {
        const e = cands?.find((c) => c.cover.id === p.storeProductId)?.eff;
        return e ? isStale(e) : false;
      }),
    });
    mid += cover.cents;
    low += cover.low;
    high += cover.high;
    if (line.qty === null) assumed += 1;
    if (promo) promoLines += 1;
  }
  missing.sort((a, b) => cmp(a.key, b.key) || cmp(a.id, b.id));
  lines.sort((a, b) => cmp(a.id, b.id));

  return {
    lines,
    low,
    mid,
    high,
    priced: lines.length,
    missing,
    assumed,
    promoLines,
    confidence: confidenceOf(lines.length, missing.length, low, mid, high),
  };
}
