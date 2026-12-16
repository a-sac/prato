import type { IsoDate } from '../dates';
import type { DayType, PlanRulesContent, SlotKind } from '../plan-rules/types';

/** A closed `[lo, hi]` range. */
export type Range = readonly [number, number];

export const PLAN_FIT_KINDS = [
  'energyBelowEstimate',
  'proteinBelowEstimate',
  'slotOftenSkipped',
] as const;
/** Signal kinds. There is deliberately no kind for a plan *above* the estimate (safety 3). */
export type PlanFitKind = (typeof PLAN_FIT_KINDS)[number];

export const ENERGY_METHODS = ['mifflinStJeor', 'tenHaafWeijs', 'cunningham'] as const;
export type EnergyMethod = (typeof ENERGY_METHODS)[number];

export const TRAINING_SOURCES = ['routine', 'week'] as const;
export type TrainingSource = (typeof TRAINING_SOURCES)[number];

/**
 * Where a plan value came from; `mixed` when the two day types differ, `null` when absent.
 * `derivedPartial`: a derived target not declared complete (some slots or equivalents had no food
 * data), so it undercounts the plan and is never compared (the plan value is `null`).
 */
export const PLAN_FIT_SOURCES = [
  'dietitian',
  'derived',
  'derivedPartial',
  'estimated',
  'mixed',
] as const;
export type PlanFitSource = (typeof PLAN_FIT_SOURCES)[number] | null;

export interface DayEstimateRanges {
  readonly kcal: Range;
  readonly proteinG: Range;
}

export interface EstimateMethod {
  readonly energy: EnergyMethod;
  readonly activityFactor: Range;
  readonly proteinGPerKg: Range;
}

/**
 * The 025b estimate mapped by the server into a structural shape, so renames in 025b do not touch
 * this module. Named `PlanFitEstimate` (the spec's `EstimateInput`) because `EstimateInput` is
 * already 025b's input type.
 */
export interface PlanFitEstimate {
  readonly training: DayEstimateRanges;
  readonly rest: DayEstimateRanges;
  readonly method: EstimateMethod;
}

export interface TrainingLoad {
  /** Integer 0–7. */
  readonly daysPerWeek: number;
  /** 0–2100, rounded to 15. */
  readonly minutesPerWeek: number;
  readonly source: TrainingSource;
}

/**
 * Which `derived` daily targets in `content.daily` cover the whole plan (025a `partial: false`),
 * keyed by the stored block (`training` falls back to `rest` like `dailyTargetsFor`). Fail closed:
 * a derived target counts only when its flag is `true`; a partial one undercounts the plan and
 * would raise a false "below the estimate" signal.
 */
export type DerivedCompleteness = Readonly<
  Partial<Record<DayType, Readonly<Partial<Record<'kcal' | 'proteinG', boolean>>>>>
>;

export interface ObserveInput {
  readonly at: IsoDate;
  readonly plan: {
    readonly version: number;
    readonly effectiveFrom: IsoDate | null;
    readonly content: PlanRulesContent;
    readonly derivedComplete?: DerivedCompleteness;
  };
  readonly estimate: PlanFitEstimate | null;
  readonly training: TrainingLoad;
}

/** Plan midpoints for one day type; `null` unless the target is `dietitian` or `derived`. */
export interface PlanDayValues {
  readonly kcal: number | null;
  readonly proteinG: number | null;
}

/** One change point of the timeline: rounded, so jitter does not create new entries. */
export interface Observation {
  readonly at: IsoDate;
  readonly plan: {
    readonly version: number;
    readonly effectiveFrom: IsoDate | null;
    readonly sources: { readonly kcal: PlanFitSource; readonly proteinG: PlanFitSource };
    /** Slots of the active plan, in canonical order (for `slotOftenSkipped`). */
    readonly slots: readonly SlotKind[];
    readonly training: PlanDayValues;
    readonly rest: PlanDayValues;
  };
  readonly estimate: PlanFitEstimate | null;
  readonly training: TrainingLoad;
}

export type Timeline = readonly Observation[];

/** One complete week of logged meals for one slot (051). `skipped ≤ logged`. */
export interface LoggedWeek {
  readonly weekStart: IsoDate;
  readonly slot: SlotKind;
  readonly logged: number;
  readonly skipped: number;
}

export interface PlanFitSignal {
  readonly kind: PlanFitKind;
  readonly since: IsoDate;
  readonly slot?: SlotKind;
}

export interface PlanFitStatus {
  /** Raised kinds: energy, protein, then skipped slots in canonical slot order. */
  readonly kinds: readonly PlanFitSignal[];
  /** The plan version active on `today`, or `null` without an observation. */
  readonly planVersion: number | null;
}

export type PlanFitAck =
  | { readonly kind: 'snooze'; readonly until: IsoDate }
  | {
      readonly kind: 'reviewed';
      readonly planVersion: number;
      readonly kinds: readonly PlanFitKind[];
    };

export interface PlanFitPrefs {
  readonly enabled: boolean;
  readonly ack: PlanFitAck | null;
}

export const PLAN_FIT_ACTIONS = ['snooze', 'reviewed', 'enable', 'disable'] as const;
export type PlanFitAction = (typeof PLAN_FIT_ACTIONS)[number];

export type PlanFitMuted = 'disabled' | 'snoozed' | 'reviewed';

export interface PlanFitView {
  readonly visible: boolean;
  readonly kinds: readonly PlanFitKind[];
  readonly since: IsoDate | null;
  readonly muted: PlanFitMuted | null;
}

/** The stored per-person document (025d). */
export interface PlanFitDoc {
  readonly v: 1;
  readonly timeline: Timeline;
  readonly prefs: PlanFitPrefs;
}

export const QUESTION_CODES = [
  'trainingLoadAccounted',
  'energyForTraining',
  'proteinRange',
  'slotTiming',
] as const;
export type QuestionCode = (typeof QUESTION_CODES)[number];

export interface SummaryDayType {
  readonly planKcal: number | null;
  readonly estKcal: Range | null;
  readonly planProteinG: number | null;
  readonly estProteinG: Range | null;
}

export interface TrendPoint {
  readonly weekStart: IsoDate;
  readonly trainingDays: number;
  readonly trainingMin: number;
  /** Floored to a multiple of 5; 0 when the plan is at or above the lower bound; `null` unknown. */
  readonly energyGapPct: number | null;
  readonly proteinGapPct: number | null;
}

export type SummarySignal =
  | {
      readonly kind: 'energyBelowEstimate' | 'proteinBelowEstimate';
      readonly since: IsoDate;
      readonly gapPct: number;
    }
  | {
      readonly kind: 'slotOftenSkipped';
      readonly slot: SlotKind;
      readonly skippedPct: number;
      readonly weeks: number;
    };

/**
 * The neutral summary to share with the dietitian. Every kcal and protein number is a plan value
 * or an estimate bound from the inputs; there are no ids, names, foods, free text or individual
 * logs. It has no body-weight field, but it is measurement-grade data and `self`-only (ADR-099):
 * `estProteinG` gives the weight back (divided by `method.proteinGPerKg` to within about 1–2 kg, or
 * alone through the public `PROTEIN_G_PER_KG` bands), and `estKcal` more coarsely. The peer
 * projection (`projectPlanFitForPeer`) carries at most the raised energy/protein kinds, never a
 * skipped slot, `estProteinG`, `estKcal`, `method` or percentages.
 */
export interface PlanFitSummary {
  readonly v: 1;
  readonly asOf: IsoDate;
  readonly plan: {
    readonly version: number;
    readonly effectiveFrom: IsoDate | null;
    readonly sources: { readonly kcal: PlanFitSource; readonly proteinG: PlanFitSource };
  };
  readonly dayTypes: Readonly<Record<DayType, SummaryDayType>>;
  readonly method: EstimateMethod | null;
  readonly training: TrainingLoad;
  readonly trend: readonly TrendPoint[];
  readonly signals: readonly SummarySignal[];
  readonly questions: readonly QuestionCode[];
  readonly uncertainty: { readonly energyPct: 10 };
}
