import { daysBetween, type IsoDate } from '../dates';
import { PRICE_BOUNDS } from './bounds';
import type { ConfidenceLevel, PricePoint } from './types';

export const SPREAD: Readonly<Record<ConfidenceLevel, number>> = {
  high: 0.03,
  medium: 0.1,
  low: 0.2,
};
export const DRIFT = 0.01;
export const MAX_SPREAD = 0.5;

const EPS = 1e-9;
const RANK: Readonly<Record<ConfidenceLevel, number>> = { high: 2, medium: 1, low: 0 };

export type Freshness = 'fresh' | 'aging' | 'stale';

export interface EffectivePrice {
  readonly point: PricePoint;
  readonly ageDays: number;
  readonly spread: number;
  readonly confidence: ConfidenceLevel;
  readonly freshness: Freshness;
  /** The newest promotion running today, if any. */
  readonly promo: PricePoint | null;
}

export function spreadFor(level: ConfidenceLevel, ageDays: number): number {
  return Math.min(MAX_SPREAD, SPREAD[level] + (DRIFT * Math.max(0, ageDays)) / 30);
}

export function confidenceOfSpread(spread: number): ConfidenceLevel {
  if (spread <= 0.06 + EPS) return 'high';
  if (spread <= 0.15 + EPS) return 'medium';
  return 'low';
}

export function freshnessOf(ageDays: number): Freshness {
  return ageDays <= 30 ? 'fresh' : ageDays <= 90 ? 'aging' : 'stale';
}

function newer(a: PricePoint, b: PricePoint): boolean {
  if (a.observedOn !== b.observedOn) return a.observedOn > b.observedOn;
  if (RANK[a.confidence] !== RANK[b.confidence]) return RANK[a.confidence] > RANK[b.confidence];
  return a.id < b.id;
}

/** The regular price of one store product as of `today`, with its age-decayed uncertainty. */
export function effectivePrice(
  points: readonly PricePoint[],
  today: IsoDate,
): EffectivePrice | null {
  let best: PricePoint | null = null;
  let ageDays = 0;
  let promo: PricePoint | null = null;
  for (const p of points) {
    if (p.observedOn > today) continue;
    const age = daysBetween(p.observedOn, today);
    if (age > PRICE_BOUNDS.maxAgeDays) continue;
    if (p.promoUntil === null) {
      if (best === null || newer(p, best)) {
        best = p;
        ageDays = age;
      }
    } else if (today <= p.promoUntil) {
      if (promo === null || newer(p, promo)) promo = p;
    }
  }
  if (best === null) return null;
  const spread = spreadFor(best.confidence, ageDays);
  return {
    point: best,
    ageDays,
    spread,
    confidence: confidenceOfSpread(spread),
    freshness: freshnessOf(ageDays),
    promo,
  };
}

/** Worth re-checking: old, or not trusted. */
export function isStale(e: EffectivePrice): boolean {
  return e.freshness === 'stale' || e.confidence === 'low';
}
