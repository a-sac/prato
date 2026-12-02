import { ESTIMATE_BOUNDS as B, ESTIMATE_METHOD } from './bounds';
import type { ReviewStatus } from '../plan-rules/types';
import type { Estimate, EstimateProfile, ReviewSnapshot } from './types';

/**
 * AC9: canonical key of everything but measurements. A change in any of these (or in the method)
 * resets a dietitian review. Enum and number fields only.
 */
export function reviewKeyOf(p: EstimateProfile): string {
  const sessions = p.trainingDay
    .map((s) => `${s.kind}:${String(s.minutes)}:${s.intensity}`)
    .sort()
    .join(',');
  return [
    ESTIMATE_METHOD,
    p.sex,
    String(p.birthYear),
    String(p.heightCm),
    p.dailyActivity,
    String(p.trainingDaysPerWeek),
    sessions,
  ].join('|');
}

/** AC9: what the person confirms as reviewed. */
export function reviewSnapshot(e: Estimate): ReviewSnapshot {
  return {
    key: e.reviewKey,
    weightKg: e.basis.weightKg,
    bodyFatPct: e.basis.bodyFatUsed?.pct ?? null,
  };
}

const within = (a: number, b: number, tol: number): boolean =>
  Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol + B.stepEpsilon;

/**
 * AC9: confirmed iff the stored review has the same key, weight within 2 kg and the same body-fat
 * use within 2 points. A new weighing within tolerance keeps it; a profile or method change resets it.
 */
export function reviewStatusFor(
  current: ReviewSnapshot,
  stored: ReviewSnapshot | null | undefined,
): ReviewStatus {
  if (stored?.key !== current.key) return 'pending';
  if (!within(stored.weightKg, current.weightKg, B.review.weightKg)) return 'pending';
  const a = stored.bodyFatPct;
  const b = current.bodyFatPct;
  if (a === null || b === null) return a === b ? 'confirmedByDietitian' : 'pending';
  return within(a, b, B.review.bodyFatPct) ? 'confirmedByDietitian' : 'pending';
}
