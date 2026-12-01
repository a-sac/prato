import { PORTION_SCALE } from '../planner/bounds';
import type { PortionPref } from './types';

/** 031 limits. Changing one needs an ADR. */
export const SERVING_BOUNDS = {
  /** A no-plan preference: the `PORTION_SCALE` grid within [min, max]. */
  pref: { min: 0.5, max: 2 },
  /** Personal components per serving, largest gap first. */
  maxComponents: 3,
  /** Eaters per meal (guests come with 036). */
  maxEaters: 12,
  /** Food ids in a profile's `avoid` list. */
  maxAvoid: 5000,
} as const;

export const MAX_COMPONENTS = SERVING_BOUNDS.maxComponents;

/** The preference grid: `PORTION_SCALE ∩ [0.5, 2]`. */
export const PREF_SCALES: readonly number[] = PORTION_SCALE.filter(
  (s) => s >= SERVING_BOUNDS.pref.min && s <= SERVING_BOUNDS.pref.max,
);

export const DEFAULT_PORTION_PREF: PortionPref = Object.freeze({ scale: 1 });
