import { ESTIMATE_BOUNDS as B, snap } from './bounds';
import type { TrainingSession } from './types';

/** Net session energy band `(MET − 1)·kg·h` summed over the sessions, kcal. */
export function sessionsKcal(
  sessions: readonly TrainingSession[],
  kg: number,
): readonly [number, number] {
  let lo = 0;
  let hi = 0;
  for (const s of sessions) {
    const [mLo, mHi] = B.met[s.kind][s.intensity];
    const h = s.minutes / 60;
    lo += (mLo - 1) * kg * h;
    hi += (mHi - 1) * kg * h;
  }
  return [lo, hi];
}

export interface EnergyInput {
  readonly bmrMin: number;
  readonly bmrMax: number;
  readonly pal: readonly [number, number];
  readonly sessions: readonly [number, number];
  /** Extra half-width as a fraction of mid (older body-fat reading), ≥ 0. */
  readonly extraWiden: number;
}

/** The unrounded range after hull, minimum width and extra widening, before the BMR floor. */
export function rawEnergyRange(x: EnergyInput): readonly [number, number] {
  let min = x.bmrMin * x.pal[0] + x.sessions[0];
  let max = x.bmrMax * x.pal[1] + x.sessions[1];
  const mid = (min + max) / 2;
  if (max - min < B.minRelativeWidth * mid) {
    min = mid * (1 - B.minRelativeWidth / 2);
    max = mid * (1 + B.minRelativeWidth / 2);
  }
  if (x.extraWiden > 0) {
    min -= mid * x.extraWiden;
    max += mid * x.extraWiden;
  }
  return [min, max];
}

/**
 * AC5: kcal range for one day type. Rounded outward to 10 kcal, but never below the highest BMR
 * (safety 3b): when the floor binds, `min` is the highest BMR rounded up.
 */
export function energyRange(x: EnergyInput): readonly [number, number] {
  const [min, max] = rawEnergyRange(x);
  const r = B.kcalRound;
  const floor = Math.ceil(Math.ceil(snap(x.bmrMax)) / r) * r;
  return [Math.max(Math.floor(snap(min) / r) * r, floor), Math.ceil(snap(max) / r) * r];
}
