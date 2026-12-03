/** Plausibility net, not dietetic advice. Changing a bound needs an ADR. */
export const FOOD_BOUNDS = {
  gramsMax: 100,
  energyKcalMax: 900,
  sodiumMgMax: 40000,
  densityMin: 0.3,
  densityMax: 2.0,
  /** protein + carbs + fat + fibre + water + alcohol must not exceed this (g per 100 g). */
  massMaxG: 105,
  /** Tolerance for "part exceeds whole" (sugars vs carbs, saturated vs fat). */
  partToleranceG: 0.5,
  nameMaxLength: 80,
  sourceNameMaxLength: 200,
  refNoteMaxLength: 120,
  codePattern: /^[A-Za-z0-9._-]{1,20}$/,
  idPattern: /^[a-z0-9-]{1,40}$/,
  atwaterTolerancePct: 0.15,
  atwaterToleranceKcal: 15,
  saltTolerancePct: 0.1,
  saltToleranceG: 0.05,
} as const;
