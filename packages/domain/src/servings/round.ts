import type { IngredientUnit } from '../recipes/types';

/** `serving`: one person's amount (display); `cook`: a total to cook or buy. */
export type RoundPurpose = 'serving' | 'cook';

/** Float slack so a sum such as 3.0000000000000004 units still cooks 3, not 4. */
const EPS = 1e-9;

/** The kitchen step for a mass or volume amount: 1 below 50, 5 below 250, 10 below 1000, else 25. */
export function kitchenStep(q: number): number {
  if (q < 50) return 1;
  if (q < 250) return 5;
  if (q < 1000) return 10;
  return 25;
}

/**
 * Rounds an amount to coarse kitchen steps (ADR-036: no false precision).
 * - `g`/`ml`: half up to `kitchenStep(q)`; error ≤ max(1, 5% of q).
 * - `unit`: a serving rounds to the nearest half (at least 0.5); a cook total rounds up (q ≤ r < q + 1).
 * A positive amount never becomes 0; zero, negative and non-finite amounts give 0. Idempotent.
 */
export function kitchenRound(
  q: number,
  unit: IngredientUnit,
  purpose: RoundPurpose = 'serving',
): number {
  if (!Number.isFinite(q) || q <= 0) return 0;
  if (unit === 'unit') {
    if (purpose === 'cook') return Math.max(1, Math.ceil(q - EPS));
    return Math.max(0.5, Math.floor(q * 2 + 0.5) / 2);
  }
  const step = kitchenStep(q);
  return Math.max(1, Math.floor(q / step + 0.5) * step);
}

/** The next value on the g/ml kitchen grid above a rounded amount. */
export function nextKitchenAmount(r: number): number {
  return r + kitchenStep(r);
}
