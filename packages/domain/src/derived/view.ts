import { dailyTargetsFor } from '../plan-rules/tolerance';
import {
  MACRO_KEYS,
  type DayType,
  type MacroKey,
  type MacroTargets,
  type PlanRulesContent,
  type SlotKind,
  type Target,
} from '../plan-rules/types';
import { toDerivedTarget } from './round';
import type { DerivedMacros, DerivedTargets } from './types';

/** The plan's stored target (any source) next to the derived one. */
export interface TargetPair {
  readonly plan?: Target;
  readonly derived?: Target;
  readonly derivedPartial?: boolean;
}
export type TargetPairs = Readonly<Record<MacroKey, TargetPair>>;

export interface TargetsSideBySide {
  readonly slots: readonly {
    readonly slotIndex: number;
    readonly kind: SlotKind;
    readonly macros: TargetPairs;
  }[];
  readonly daily: TargetPairs;
}

function pairs(plan: MacroTargets | undefined, derived: DerivedMacros): TargetPairs {
  return Object.fromEntries(
    MACRO_KEYS.map((k) => {
      const p = plan?.[k];
      const v = derived[k];
      const pair: TargetPair = {
        ...(p ? { plan: p } : {}),
        ...(v ? { derived: toDerivedTarget(v, k), derivedPartial: v.partial } : {}),
      };
      return [k, pair];
    }),
  ) as Record<MacroKey, TargetPair>;
}

/** Per slot (by index) and per day: the plan's own targets as-is next to the derived ones. */
export function targetsSideBySide(
  content: PlanRulesContent,
  derived: DerivedTargets,
  dayType: DayType,
): TargetsSideBySide {
  const day = derived.days[dayType];
  return {
    slots: day.slots.map((s) => ({
      slotIndex: s.slotIndex,
      kind: s.kind,
      macros: pairs(content.slots[s.slotIndex]?.targets, s.macros),
    })),
    daily: pairs(dailyTargetsFor(content, dayType), day.daily),
  };
}

/** The plan's own value always wins over a derived one. */
export function effectiveTarget(pair: TargetPair): Target | undefined {
  return pair.plan ?? pair.derived;
}
