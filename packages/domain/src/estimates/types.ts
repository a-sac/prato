import type { IsoDate } from '../dates';
import type { Target } from '../plan-rules/types';

export const SEXES = ['female', 'male'] as const;
/** Equation input only (Mifflin-St Jeor, ten Haaf & Weijs). */
export type Sex = (typeof SEXES)[number];

export const DAILY_ACTIVITIES = ['seated', 'mixed', 'onFeet'] as const;
export type DailyActivity = (typeof DAILY_ACTIVITIES)[number];

export const SESSION_KINDS = ['crossfit', 'strength', 'run', 'teamSport', 'other'] as const;
export type SessionKind = (typeof SESSION_KINDS)[number];

export const INTENSITIES = ['moderate', 'vigorous'] as const;
export type Intensity = (typeof INTENSITIES)[number];

export interface TrainingSession {
  readonly kind: SessionKind;
  readonly minutes: number;
  readonly intensity: Intensity;
}

/** One dated body measurement; at least one value is present. */
export interface Measurement {
  readonly date: IsoDate;
  readonly weightKg?: number;
  readonly bodyFatPct?: number;
  readonly waistCm?: number;
}

/** What the person tells Prato about themselves for estimates (no id, no name, no free text). */
export interface EstimateProfile {
  readonly sex: Sex;
  readonly birthYear: number;
  readonly heightCm: number;
  readonly dailyActivity: DailyActivity;
  /** The sessions of a typical training day; empty when the person does not train. */
  readonly trainingDay: readonly TrainingSession[];
  /** 0 iff `trainingDay` is empty. Consumed by 025c's weekly mix. */
  readonly trainingDaysPerWeek: number;
}

export type BmrMethod = 'msj' | 'tenHaaf' | 'cunningham';

export const ESTIMATE_FLAGS = [
  'staleWeight',
  'bodyFatIgnored',
  'bodyFatWidened',
  'methodsDisagree',
  'ageExtrapolated',
] as const;
export type EstimateFlag = (typeof ESTIMATE_FLAGS)[number];

export interface DayEstimate {
  readonly kcal: Target;
  readonly proteinG: Target;
}

/** The body-fat reading an estimate used; `ageDays` counts back from the reference weight date. */
export interface BodyFatBasis {
  readonly pct: number;
  readonly date: IsoDate;
  readonly ageDays: number;
}

export interface Estimate {
  readonly daily: { readonly rest: DayEstimate; readonly training?: DayEstimate };
  readonly bmr: {
    readonly min: number;
    readonly max: number;
    readonly methods: readonly BmrMethod[];
  };
  readonly basis: {
    readonly weightKg: number;
    readonly weightDate: IsoDate;
    readonly bodyFatUsed: BodyFatBasis | null;
    readonly ageYears: number;
    readonly pal: readonly [number, number];
    readonly proteinGPerKg: readonly [number, number];
    readonly trainingDaysPerWeek: number;
  };
  readonly flags: readonly EstimateFlag[];
  readonly reviewKey: string;
}

/** What the person confirmed as reviewed by their dietitian (stored by 025b1). */
export interface ReviewSnapshot {
  readonly key: string;
  readonly weightKg: number;
  readonly bodyFatPct: number | null;
}

export interface EstimateInput {
  readonly profile: EstimateProfile | null | undefined;
  readonly entries: readonly Measurement[];
  readonly review: ReviewSnapshot | null | undefined;
  readonly today: IsoDate;
}

export type EstimateError = 'needsInput' | 'invalid' | 'unavailable';

export const ESTIMATE_ISSUE_CODES = [
  'outOfBounds',
  'badStep',
  'notFinite',
  'badDate',
  'futureDate',
  'emptyMeasurement',
  'tooMany',
  'inconsistent',
  'missing',
  'badShape',
] as const;
export type EstimateIssueCode = (typeof ESTIMATE_ISSUE_CODES)[number];
