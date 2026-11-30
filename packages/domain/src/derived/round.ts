import type { MacroKey, Target } from '../plan-rules/types';
import type { DerivedValue } from './types';

export const DERIVED_ROUNDING = { kcal: 5, grams: 1 } as const;
export const DERIVED_METHOD = 'composition-v1';

/** Drops float noise below 1e-9 of a step, so 12.499999999999998 counts as 12.5. */
const denoise = (q: number): number => Math.round(q * 1e9) / 1e9;

/** Half-up rounding to a multiple of `step` (inputs are ≥ 0). */
export function roundTo(x: number, step: number): number {
  return Math.floor(denoise(x / step) + 0.5) * step;
}

export const stepFor = (key: MacroKey): number =>
  key === 'kcal' ? DERIVED_ROUNDING.kcal : DERIVED_ROUNDING.grams;

/** Rounds once, at the output. `mid` and `partial` stay on the `DerivedValue` for display. */
export function toDerivedTarget(value: DerivedValue, key: MacroKey): Target {
  const step = stepFor(key);
  return {
    min: roundTo(value.lo, step),
    max: roundTo(value.hi, step),
    source: 'derived',
    reviewStatus: 'pending',
    method: DERIVED_METHOD,
  };
}
