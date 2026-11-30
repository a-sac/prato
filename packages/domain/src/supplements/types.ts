import type { IsoDate } from '../dates';
import type { SlotKind } from '../plan-rules/types';
import type { DoseUnit, FREQUENCY_KINDS, TIMINGS } from './bounds';

export type Timing = (typeof TIMINGS)[number];
export type FrequencyKind = (typeof FREQUENCY_KINDS)[number];

export interface Dose {
  readonly amount: number;
  readonly unit: DoseUnit;
}

export type Frequency =
  | { readonly kind: 'daily' | 'trainingDays' | 'restDays' | 'asNeeded' }
  | { readonly kind: 'weekdays'; readonly days: readonly number[] };

export interface SupplementSpec {
  readonly name: string;
  readonly dose?: Dose;
  readonly timing: { readonly at: Timing; readonly slot?: SlotKind };
  readonly frequency: Frequency;
  readonly notes?: string;
}

export const SUPPLEMENT_SOURCES = ['dietitian', 'otherProfessional', 'self'] as const;
export type SupplementSource = (typeof SUPPLEMENT_SOURCES)[number];

export interface Supplement {
  readonly id: string;
  readonly spec: SupplementSpec;
  readonly source: SupplementSource;
  readonly stoppedOn: IsoDate | null;
}

export type LogStatus = 'taken' | 'skipped';

/** One log per supplement per day. */
export interface SupplementLog {
  readonly supplementId: string;
  readonly date: IsoDate;
  readonly status: LogStatus;
}

export type DueState = 'due' | 'conditional' | 'asNeeded' | 'notDue';
export type TodayGroup = Exclude<DueState, 'notDue'>;

export interface TodayEntry {
  readonly id: string;
  readonly name: string;
  readonly dose: Dose | null;
  readonly timing: { readonly at: Timing; readonly slot?: SlotKind };
  readonly source: SupplementSource;
  readonly group: TodayGroup;
  readonly status: LogStatus | null;
}
