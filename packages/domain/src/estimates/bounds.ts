import type { DailyActivity, Intensity, SessionKind } from './types';

export const ESTIMATE_METHOD = 'estimate-v1';

/**
 * Input limits and windows for estimated targets (ADR-060). Plausibility nets, not advice;
 * changing one needs an ADR.
 */
export const ESTIMATE_BOUNDS = {
  weightKg: { min: 30, max: 250, step: 0.1 },
  bodyFatPct: { min: 3, max: 60, step: 0.1 },
  waistCm: { min: 40, max: 200, step: 0.5 },
  heightCm: { min: 120, max: 230, step: 0.5 },
  ageYears: { min: 18, max: 100 },
  minDate: '2000-01-01',
  session: { minutes: { min: 10, max: 240 }, maxSessions: 3, maxTotalMinutes: 300 },
  trainingDaysPerWeek: { min: 0, max: 7 },
  /** Weights averaged for the reference weight: the 7 days ending at the latest weight entry. */
  referenceWindowDays: 7,
  /** Reference weight older than this (vs today) raises `staleWeight`. */
  staleWeightDays: 60,
  /** Body fat is usable up to this many days before the reference weight date (ADR-038). */
  bodyFatMaxAgeDays: 90,
  /** Older readings than this widen the range progressively (ADR-038). */
  bodyFatWidenAfterDays: 30,
  /** Extra half-width (fraction of mid) at `bodyFatMaxAgeDays`, linear from `bodyFatWidenAfterDays`. */
  bodyFatMaxExtraWiden: 0.05,
  /** A body-fat reading is stale when weight moved more than this since it (ADR-038). */
  bodyFatMaxWeightChangeKg: 3,
  /** Minimum relative width of an energy range (individual equation error ≈ ±10 %). */
  minRelativeWidth: 0.2,
  /** `methodsDisagree` when the BMR spread exceeds this fraction of the methods' mean. */
  methodsDisagreePct: 0.2,
  /** ten Haaf & Weijs was validated for ages 18–35. */
  tenHaafMaxAge: 35,
  /** Review stays valid across these changes (AC9). */
  review: { weightKg: 2, bodyFatPct: 2 },
  kcalRound: 10,
  proteinRound: 5,
  stepEpsilon: 1e-6,
  /** Net MET bands per session kind and intensity (2024 Adult Compendium; see the spec). */
  met: {
    crossfit: { moderate: [5.0, 6.0], vigorous: [6.0, 7.5] },
    strength: { moderate: [3.5, 5.0], vigorous: [5.0, 6.0] },
    run: { moderate: [7.5, 9.3], vigorous: [9.3, 11.8] },
    teamSport: { moderate: [6.3, 7.8], vigorous: [8.0, 9.5] },
    other: { moderate: [3.0, 6.0], vigorous: [6.0, 8.0] },
  } satisfies Record<SessionKind, Record<Intensity, readonly [number, number]>>,
} as const;

/** Non-exercise physical activity level bands (incl. thermic effect of food). */
export const PAL: Readonly<Record<DailyActivity, readonly [number, number]>> = {
  seated: [1.4, 1.55],
  mixed: [1.55, 1.7],
  onFeet: [1.7, 1.85],
};

/** Protein g/kg bands: strength-type training, other training, no training. */
export const PROTEIN_G_PER_KG = {
  strength: [1.6, 2.2],
  training: [1.4, 2.0],
  none: [0.83, 1.2],
} as const satisfies Record<string, readonly [number, number]>;

/**
 * Snaps a float product to 1e-6 so outward rounding is tight: `2.2 * 50` is
 * `110.00000000000001`, which `Math.ceil` would otherwise lift a whole step.
 */
export const snap = (x: number): number => Math.round(x * 1e6) / 1e6;
