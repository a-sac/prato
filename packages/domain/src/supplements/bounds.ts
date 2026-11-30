export const DOSE_UNITS = [
  'g', 'mg', 'mcg', 'IU', 'ml', 'capsule', 'tablet', 'sachet', 'scoop', 'drop',
] as const; // prettier-ignore
export type DoseUnit = (typeof DOSE_UNITS)[number];

/** Typo nets for the dose input, not dosing guidance. */
export const SUPPLEMENT_BOUNDS = {
  name: { min: 1, max: 60 },
  notes: { max: 200 },
  dose: {
    g: { max: 100, step: 0.01 },
    mg: { max: 10000, step: 0.01 },
    mcg: { max: 10000, step: 0.01 },
    IU: { max: 500000, step: 1 },
    ml: { max: 100, step: 0.1 },
    capsule: { max: 20, step: 0.25 },
    tablet: { max: 20, step: 0.25 },
    sachet: { max: 20, step: 0.25 },
    scoop: { max: 20, step: 0.25 },
    drop: { max: 100, step: 1 },
  },
  weekdays: { min: 1, max: 6 },
  maxActive: 30,
  maxTotal: 200,
} as const satisfies {
  readonly dose: Readonly<Record<DoseUnit, { readonly max: number; readonly step: number }>>;
  readonly [k: string]: unknown;
};

export const TIMINGS = [
  'wakeUp', 'withMeal', 'preWorkout', 'postWorkout', 'bedtime', 'anytime',
] as const; // prettier-ignore
/** Display order of `timing.at`; `withMeal` is further ordered by `SLOT_ORDER`. */
export const TIMING_ORDER = TIMINGS;

export const FREQUENCY_KINDS = [
  'daily', 'trainingDays', 'restDays', 'asNeeded', 'weekdays',
] as const; // prettier-ignore

/** A log can be set or cleared for today and this many days back. */
export const LOG_WINDOW_DAYS = 7;
