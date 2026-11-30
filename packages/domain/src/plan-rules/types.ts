import type { IsoDate } from '../dates';

export const DAY_TYPES = ['training', 'rest'] as const;
export type DayType = (typeof DAY_TYPES)[number];

/**
 * Canonical slot order. Pre/post-workout come last: where they fall in a day depends on that
 * week's training time, which the planner (039) decides.
 */
export const SLOT_ORDER = [
  'breakfast',
  'midMorning',
  'lunch',
  'afternoonSnack',
  'dinner',
  'supper',
  'preWorkout',
  'postWorkout',
] as const;
export type SlotKind = (typeof SLOT_ORDER)[number];

export const MACRO_KEYS = ['kcal', 'proteinG', 'carbsG', 'fatG', 'fibreG'] as const;
export type MacroKey = (typeof MACRO_KEYS)[number];

export type TargetSource = 'dietitian' | 'derived' | 'estimated';
export type ReviewStatus = 'pending' | 'confirmedByDietitian';

/** A numeric target range; a point target has `min === max`. */
export interface Target {
  readonly min: number;
  readonly max: number;
  readonly source: TargetSource;
  readonly reviewStatus: ReviewStatus;
  readonly method?: string;
}

export type MacroTargets = Readonly<Partial<Record<MacroKey, Target>>>;

export interface Equivalent {
  readonly food: string;
  readonly grams: number;
  readonly measure?: string;
  /** Filled by the food catalog (021/025a). */
  readonly foodId?: string;
}

export interface ExchangeGroup {
  readonly id: string;
  readonly name: string;
  readonly equivalents: readonly Equivalent[];
}

export interface SlotExchange {
  readonly groupId: string;
  readonly portions: number;
}

export interface Slot {
  readonly kind: SlotKind;
  readonly dayTypes: readonly DayType[];
  readonly exchanges: readonly SlotExchange[];
  readonly targets?: MacroTargets;
  readonly notes?: string;
}

export interface CountRule {
  readonly kind: 'count';
  readonly id: string;
  readonly subject: { readonly type: 'group' | 'tag'; readonly id: string };
  readonly per: 'day' | 'week';
  readonly min?: number;
  readonly max?: number;
  readonly text: string;
}

export interface NoteRule {
  readonly kind: 'note';
  readonly id: string;
  readonly text: string;
}

export type Rule = CountRule | NoteRule;

export interface PlanRulesContent {
  readonly groups: readonly ExchangeGroup[];
  readonly slots: readonly Slot[];
  readonly daily: { readonly rest: MacroTargets; readonly training?: MacroTargets };
  readonly rules: readonly Rule[];
  readonly tolerance?: { readonly pct: number };
  readonly notes?: string;
}

export type PlanStatus = 'draft' | 'active' | 'superseded';
export type PlanSource = 'pdf' | 'images' | 'manual' | 'claude';

export interface PlanRulesVersion {
  readonly id: string;
  readonly personId: string;
  readonly version: number;
  readonly status: PlanStatus;
  readonly basedOn: number | null;
  readonly source: PlanSource;
  readonly effectiveFrom: IsoDate | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly activatedAt: string | null;
  readonly content: PlanRulesContent;
}
