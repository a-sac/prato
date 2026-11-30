import { DEFAULT_TOLERANCE_PCT } from './bounds';
import {
  SLOT_ORDER,
  type CountRule,
  type DayType,
  type MacroTargets,
  type PlanRulesContent,
  type Slot,
} from './types';

export interface Band {
  readonly lo: number;
  readonly hi: number;
}

/** The plan's tolerance, or ±10% when it has none. */
export function effectiveTolerance(content: PlanRulesContent): number {
  return content.tolerance?.pct ?? DEFAULT_TOLERANCE_PCT;
}

/** One symmetric relative band around a numeric target, never below 0. */
export function toleranceBand(
  target: { readonly min: number; readonly max: number },
  pct: number,
): Band {
  return { lo: Math.max(0, target.min * (1 - pct)), hi: target.max * (1 + pct) };
}

export function exchangeBand(portions: number, pct: number): Band {
  return toleranceBand({ min: portions, max: portions }, pct);
}

export function withinBand(value: number, band: Band): boolean {
  return value >= band.lo && value <= band.hi;
}

/**
 * The exact bounds of a count rule. Its minimum is a hard floor: the tolerance never widens it
 * (safety 3, no suggestion below the plan's minimums).
 */
export function countRuleBand(rule: CountRule): Band {
  return { lo: rule.min ?? 0, hi: rule.max ?? Infinity };
}

/** Daily targets for a day type; training days fall back to rest-day targets. */
export function dailyTargetsFor(content: PlanRulesContent, dayType: DayType): MacroTargets {
  return dayType === 'training'
    ? (content.daily.training ?? content.daily.rest)
    : content.daily.rest;
}

/** The slots that apply on a day type, in canonical slot order. */
export function slotsFor(content: PlanRulesContent, dayType: DayType): readonly Slot[] {
  return content.slots
    .filter((s) => s.dayTypes.includes(dayType))
    .map((s, i) => ({ s, i }))
    .sort((a, b) => SLOT_ORDER.indexOf(a.s.kind) - SLOT_ORDER.indexOf(b.s.kind) || a.i - b.i)
    .map(({ s }) => s);
}
