/**
 * Thresholds and limits of the plan-fit check (spec 025c, ADR-097). Conservative on purpose:
 * changing one needs an ADR.
 */
export const PLAN_FIT_BOUNDS = {
  /** Raise when the plan sits at least this far below the estimate's lower bound. */
  enterPct: 0.1,
  /** Clear when the gap is below this. */
  exitPct: 0.05,
  enterDays: 21,
  exitDays: 14,
  slotEnter: 0.6,
  slotExit: 0.4,
  slotWeeks: 3,
  slotClearWeeks: 2,
  minLoggedPerWeek: 4,
  snoozeDays: 28,
  horizonDays: 182,
  timelineCap: 52,
  trendWeeks: 6,
  /** At most this many skipped-slot signals in the summary (the most skipped first). */
  summarySlotsMax: 3,
  /**
   * The summary's JSON stays within this many characters (025d's full digest): over it, extra
   * slot signals go first (down to one), then the oldest trend points.
   */
  summaryMaxChars: 1400,
  /** Shown as the estimate's uncertainty in the summary (Mifflin-St Jeor ≈ ±10 %). */
  uncertaintyEnergyPct: 10,
  kcal: { min: 0, max: 9990, round: 10 },
  proteinG: { min: 0, max: 990, round: 1 },
  daysPerWeek: { min: 0, max: 7 },
  minutesPerWeek: { min: 0, max: 2100, round: 15 },
  activityFactor: { min: 1, max: 3, round: 0.01 },
  proteinGPerKg: { min: 0.1, max: 4, round: 0.1 },
  version: { min: 1, max: 99999 },
  minDate: '2000-01-01',
  /** Float noise allowed when comparing a gap with a threshold. */
  epsilon: 1e-9,
} as const;
