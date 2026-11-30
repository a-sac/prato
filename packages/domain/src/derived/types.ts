import type { FoodSourceId } from '../foods/types';
import type { DayType, MacroKey, SlotKind } from '../plan-rules/types';
import type { Issue } from '../result';

/** A derived amount as a range over exchange equivalents. `mid` is the unweighted mean. */
export interface DerivedValue {
  readonly lo: number;
  readonly mid: number;
  readonly hi: number;
  /** Some equivalents or slots had no food data, so the value covers only part of the plan. */
  readonly partial: boolean;
}

/** `null` means unknown. It is never treated as 0. */
export type DerivedMacros = Readonly<Record<MacroKey, DerivedValue | null>>;

export interface DerivedSlot {
  /** Index into `content.slots`. */
  readonly slotIndex: number;
  readonly kind: SlotKind;
  readonly macros: DerivedMacros;
}

export interface DerivedDay {
  readonly dayType: DayType;
  /** In canonical slot order (`slotsFor`). */
  readonly slots: readonly DerivedSlot[];
  readonly daily: DerivedMacros;
  /** Training day with no training slots: a copy of the rest day. */
  readonly fallback: boolean;
}

export interface DerivedCoverage {
  readonly equivalents: number;
  readonly resolved: number;
  /** Paths like `groups[2].equivalents[5]`. */
  readonly unresolvedPaths: readonly string[];
}

export interface DerivedSource {
  readonly source: FoodSourceId;
  readonly version: string;
}

export const DERIVED_WARNING_CODES = [
  'unknownFoodId',
  'slotWithoutExchanges',
  'derivedOutsideBounds',
] as const;
export type DerivedWarningCode = (typeof DERIVED_WARNING_CODES)[number];

/**
 * A read model next to the plan's own targets, computed on read and never stored. It holds only
 * slot kinds, indices, paths, codes, numbers and source ids/versions: no plan or catalog text.
 */
export interface DerivedTargets {
  readonly days: Readonly<Record<DayType, DerivedDay>>;
  readonly coverage: DerivedCoverage;
  readonly sources: readonly DerivedSource[];
  readonly warnings: readonly Issue<DerivedWarningCode>[];
}
