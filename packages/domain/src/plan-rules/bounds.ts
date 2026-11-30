/**
 * Plausibility limits for plan content (a net for model-provided numbers, not dietetic advice).
 * Changing a limit needs an ADR. Tests and the review screen (023) read these same values.
 */
export const PLAN_BOUNDS = {
  grams: { min: 0, max: 1000 }, // exclusive min
  portions: { min: 0, max: 20, step: 0.25 }, // exclusive min
  tolerancePct: { min: 0, max: 0.25 },
  daily: {
    kcal: { min: 800, max: 6000 },
    proteinG: { min: 0, max: 400 },
    carbsG: { min: 0, max: 1000 },
    fatG: { min: 0, max: 300 },
    fibreG: { min: 0, max: 150 },
  },
  slot: {
    kcal: { min: 0, max: 2500 },
    proteinG: { min: 0, max: 200 },
    carbsG: { min: 0, max: 500 },
    fatG: { min: 0, max: 150 },
    fibreG: { min: 0, max: 80 },
  },
  count: { day: { min: 0, max: 20 }, week: { min: 0, max: 70 } },
  lowDailyKcal: 1200,
  macroEnergyMismatch: 0.15,
  text: { name: 80, rule: 200, notes: 500 },
  slug: /^[a-z0-9-]{1,40}$/,
  maxGroups: 20,
  maxEquivalents: 60,
  maxSlots: 12,
  maxExchanges: 20,
  maxRules: 40,
  stepEpsilon: 1e-9,
} as const;

export const DEFAULT_TOLERANCE_PCT = 0.1;
