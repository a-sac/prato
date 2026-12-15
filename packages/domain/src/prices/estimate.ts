import type { IsoDate } from '../dates';
import type { ItemKey } from '../grocery/types';
import { effectivePrice, type EffectivePrice } from './effective';
import { loosePackSize, unitPrice } from './unit-price';
import type {
  ConfidenceLevel,
  EstimateLine,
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
  readonly product: StoreProduct;
  readonly eff: EffectivePrice;
  /** Smallest pack in the line's unit. */
  readonly pack: number;
}

function packOf(p: StoreProduct): number {
  return p.loose ? loosePackSize(p.unit) : p.packSize;
}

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
 * Cost of a list at one store as a range, in unrounded cents. Lines with no price at this store
 * are listed in `missing` and add nothing: no price is borrowed from elsewhere or invented.
 * Store-pack rounding is not done here (061).
 */
export function estimateStore(input: StoreEstimateInput): StoreEstimate {
  const byProduct = new Map<string, PricePoint[]>();
  for (const pt of input.points) {
    const list = byProduct.get(pt.storeProductId);
    if (list) list.push(pt);
    else byProduct.set(pt.storeProductId, [pt]);
  }
  const candidatesByLine = new Map<string, Candidate[]>();
  for (const sp of input.storeProducts) {
    if (sp.archived) continue;
    const eff = effectivePrice(byProduct.get(sp.id) ?? [], input.today);
    if (!eff) continue;
    const k = `${sp.key}\u0000${sp.unit}`;
    const c: Candidate = { product: sp, eff, pack: packOf(sp) };
    const list = candidatesByLine.get(k);
    if (list) list.push(c);
    else candidatesByLine.set(k, [c]);
  }

  let low = 0;
  let mid = 0;
  let high = 0;
  let priced = 0;
  let assumed = 0;
  let promoLines = 0;
  const missing: ItemKey[] = [];

  for (const line of input.lines) {
    if (line.qty !== null && !(line.qty > 0)) continue;
    const cands = candidatesByLine.get(`${line.key}\u0000${line.unit}`);
    if (!cands) {
      missing.push(line.key);
      continue;
    }
    const qty = line.qty ?? Math.min(...cands.map((c) => c.pack));
    let best: { cents: number; spread: number; id: string; promo: boolean } | null = null;
    for (const c of cands) {
      const regular = unitPrice({
        priceCents: c.eff.point.priceCents,
        packSize: c.product.packSize,
        unit: c.product.unit,
        loose: c.product.loose,
      }).cents;
      let cents = regular;
      let promo = false;
      const pp = c.eff.promo;
      if (pp && pp.promoMinPacks !== null && Math.ceil(qty / c.pack) >= pp.promoMinPacks) {
        const promoCents = unitPrice({
          priceCents: pp.priceCents,
          packSize: c.product.packSize,
          unit: c.product.unit,
          loose: c.product.loose,
        }).cents;
        if (promoCents < regular) {
          cents = promoCents;
          promo = true;
        }
      }
      const cand = { cents, spread: c.eff.spread, id: c.product.id, promo };
      if (
        best === null ||
        cand.cents < best.cents ||
        (cand.cents === best.cents &&
          (cand.spread < best.spread || (cand.spread === best.spread && cand.id < best.id)))
      ) {
        best = cand;
      }
    }
    if (best === null) continue;
    const scale = line.unit === 'unit' ? 1 : 1 / 1000;
    const lineMid = best.cents * qty * scale;
    mid += lineMid;
    low += lineMid * (1 - best.spread);
    high += lineMid * (1 + best.spread);
    priced += 1;
    if (line.qty === null) assumed += 1;
    if (best.promo) promoLines += 1;
  }

  return {
    low,
    mid,
    high,
    priced,
    missing,
    assumed,
    promoLines,
    confidence: confidenceOf(priced, missing.length, low, mid, high),
  };
}
