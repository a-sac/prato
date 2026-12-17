/** Pure helpers for "Fora do habitual" (spec 029e). No React, no clock. */
import { addDays, resolveWeek } from '@prato/domain';
import type {
  Attendance,
  AttendanceSource,
  HouseholdContext,
  HouseholdOp,
  IsoDate,
  Meal,
} from '@prato/domain';
import type { MessageKey } from '@/i18n';

/** Minutes offered by the "Pouco tempo" switch. */
export const BUSY_MINUTES = 15;

export type WhichWeek = 'this' | 'next';

/** The dates to list: this week from today (all 7 if none is >= today), or all 7 of next week. */
export function visibleDates(start: IsoDate, today: IsoDate, which: WhichWeek): IsoDate[] {
  const all = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  if (which === 'next') return all;
  const upcoming = all.filter((d) => d >= today);
  return upcoming.length > 0 ? upcoming : all;
}

/**
 * The op for choosing `value`: when it equals what the cell resolves to with no override, send
 * `null` so no redundant override is stored.
 */
export function attendanceOp(
  context: HouseholdContext,
  memberIds: readonly string[],
  memberId: string,
  date: IsoDate,
  meal: Meal,
  value: Attendance,
): HouseholdOp {
  const cleared: HouseholdContext = {
    ...context,
    attendance: context.attendance.filter(
      (a) => !(a.memberId === memberId && a.date === date && a.meal === meal),
    ),
  };
  const base = resolveWeek({ household: cleared, memberIds, start: date }).days[0]?.meals[meal]
    .attendance[memberId]?.value;
  return {
    op: 'setAttendance',
    memberId,
    from: date,
    meals: [meal],
    value: base === value ? null : value,
  };
}

export const SOURCE_KEY: Record<AttendanceSource, MessageKey | null> = {
  override: 'screens.routine.week.source.override',
  event: 'screens.routine.week.source.event',
  away: 'screens.routine.week.source.away',
  holiday: 'screens.routine.week.source.holiday',
  pattern: null,
};

const longDate = new Intl.DateTimeFormat('pt-PT', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'long',
});

/** "10 de dezembro". */
export function formatLongDate(date: IsoDate): string {
  return longDate.format(Date.parse(`${date}T00:00:00Z`));
}
