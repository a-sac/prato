import { daysBetween, weekStart, type IsoDate } from '../dates';

/** Weekly decay of a product's purchase count. */
export const USAGE_DECAY = 0.9;

/** How often the household buys a product: a decayed count and the Monday of the last purchase. */
export interface ProductUsage {
  readonly freq: number;
  readonly lastWeek: IsoDate | null;
}

export const NO_USAGE: ProductUsage = { freq: 0, lastWeek: null };

const weeksBetween = (from: IsoDate, to: IsoDate): number => daysBetween(from, to) / 7;

/** Adds one purchase. At most one per week; a week before `lastWeek` (clock skew) changes nothing. */
export function bumpUsage(u: ProductUsage, today: IsoDate): ProductUsage {
  const week = weekStart(today);
  if (u.lastWeek === null) return { freq: u.freq + 1, lastWeek: week };
  const d = weeksBetween(u.lastWeek, week);
  if (d <= 0) return u;
  return { freq: u.freq * USAGE_DECAY ** d + 1, lastWeek: week };
}

/** The decayed count as of `today`; 0 when never bought. */
export function usageScore(u: ProductUsage, today: IsoDate): number {
  if (u.lastWeek === null || !Number.isFinite(u.freq) || u.freq <= 0) return 0;
  const d = Math.max(0, weeksBetween(u.lastWeek, weekStart(today)));
  return u.freq * USAGE_DECAY ** d;
}
