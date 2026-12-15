export const CONTEXT_BOUNDS = {
  minutes: { min: 0, max: 240, step: 5 },
  fridgeDays: { min: 1, max: 4 },
  batchDays: { min: 1, max: 3 },
  label: { min: 1, max: 60 },
  maxRangeDays: 62,
  every: [1, 2],
  budgetCents: { min: 1000, max: 100000 },
  maxOps: 50,
  maxOverrides: 400,
  maxBusy: 200,
  maxEvents: 30,
  maxHouseholdModes: 20,
  maxPrivateModes: 60,
  id: { max: 64 },
  pruneAfterDays: 14,
  QUICK_MAX_MINUTES: 20,
} as const;

export const QUICK_MAX_MINUTES = CONTEXT_BOUNDS.QUICK_MAX_MINUTES;
