import type { Weekday } from '@prato/domain';
import type { MessageKey } from '@/i18n';

/** Monday = 0 … Sunday = 6 (the domain's order). */
export const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const satisfies readonly Weekday[];

export const WEEKDAY_LONG: Record<Weekday, MessageKey> = {
  0: 'weekdays.long.mon',
  1: 'weekdays.long.tue',
  2: 'weekdays.long.wed',
  3: 'weekdays.long.thu',
  4: 'weekdays.long.fri',
  5: 'weekdays.long.sat',
  6: 'weekdays.long.sun',
};

export const WEEKDAY_IN_NAME: Record<Weekday, MessageKey> = {
  0: 'weekdays.inName.mon',
  1: 'weekdays.inName.tue',
  2: 'weekdays.inName.wed',
  3: 'weekdays.inName.thu',
  4: 'weekdays.inName.fri',
  5: 'weekdays.inName.sat',
  6: 'weekdays.inName.sun',
};
