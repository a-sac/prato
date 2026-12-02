import { ESTIMATE_BOUNDS as B, PROTEIN_G_PER_KG, snap } from './bounds';
import type { TrainingSession } from './types';

/** AC6: g/kg band by the kind of training. */
export function proteinGPerKg(sessions: readonly TrainingSession[]): readonly [number, number] {
  if (sessions.some((s) => s.kind === 'crossfit' || s.kind === 'strength'))
    return PROTEIN_G_PER_KG.strength;
  return sessions.length > 0 ? PROTEIN_G_PER_KG.training : PROTEIN_G_PER_KG.none;
}

/** AC6: g/day range, min floored and max ceiled to 5 g. */
export function proteinRange(
  gPerKg: readonly [number, number],
  kg: number,
): readonly [number, number] {
  const r = B.proteinRound;
  return [Math.floor(snap(gPerKg[0] * kg) / r) * r, Math.ceil(snap(gPerKg[1] * kg) / r) * r];
}
