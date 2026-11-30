import { weekdayOf, type IsoDate } from '../dates';
import { SLOT_ORDER, type DayType } from '../plan-rules/types';
import { TIMING_ORDER } from './bounds';
import type {
  DueState,
  Supplement,
  SupplementLog,
  SupplementSource,
  TodayEntry,
  Timing,
} from './types';
import { supplementKey } from './validate';

export const isPrescribed = (s: Supplement): boolean => s.source !== 'self';
export const inPlan = (s: Supplement): boolean => s.source === 'dietitian';
export const isActiveOn = (s: Supplement, date: IsoDate): boolean =>
  s.stoppedOn === null || date < s.stoppedOn;

export function dueOn(s: Supplement, date: IsoDate, dayType: DayType | null): DueState {
  if (!isActiveOn(s, date)) return 'notDue';
  const f = s.spec.frequency;
  switch (f.kind) {
    case 'daily':
      return 'due';
    case 'weekdays':
      return f.days.includes(weekdayOf(date)) ? 'due' : 'notDue';
    case 'asNeeded':
      return 'asNeeded';
    case 'trainingDays':
    case 'restDays':
      if (dayType === null) return 'conditional';
      return (f.kind === 'trainingDays') === (dayType === 'training') ? 'due' : 'notDue';
  }
}

function timingRank(t: { readonly at: Timing; readonly slot?: string }): number {
  const base = TIMING_ORDER.indexOf(t.at) * 100;
  return t.at === 'withMeal' && t.slot !== undefined
    ? base + SLOT_ORDER.findIndex((k) => k === t.slot)
    : base;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Items due today (or conditional / as needed), plus any item already logged on `date`.
 * A logged item that is not due that day (stopped, off-day) shows in the `asNeeded` group.
 */
export function todayList(
  items: readonly Supplement[],
  logs: readonly SupplementLog[],
  date: IsoDate,
  dayType: DayType | null,
): TodayEntry[] {
  const status = new Map<string, SupplementLog['status']>();
  for (const l of logs)
    if (l.date === date && !status.has(l.supplementId)) status.set(l.supplementId, l.status);
  const out: { e: TodayEntry; rank: number; key: string }[] = [];
  for (const s of items) {
    const due = dueOn(s, date, dayType);
    const st = status.get(s.id) ?? null;
    if (due === 'notDue' && st === null) continue;
    const source: SupplementSource = s.source;
    out.push({
      e: {
        id: s.id,
        name: s.spec.name,
        dose: s.spec.dose ?? null,
        timing: s.spec.timing,
        source,
        group: due === 'notDue' ? 'asNeeded' : due,
        status: st,
      },
      rank: timingRank(s.spec.timing),
      key: supplementKey(s.spec.name),
    });
  }
  return out
    .sort((a, b) => a.rank - b.rank || cmp(a.key, b.key) || cmp(a.e.id, b.e.id))
    .map((x) => x.e);
}
