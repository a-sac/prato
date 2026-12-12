import type { WeekCell } from './api.ts';

export type Attendance = 'home' | 'out' | 'lunchbox';

/**
 * Per member, derived from the stored cells of one (date, meal): in a shared or individual cell =
 * home, in a lunch-box cell = marmita, in none = out (029 `out`, or a past day).
 */
export function attendanceOf(
  cells: readonly WeekCell[],
  memberIds: readonly string[],
): Record<string, Attendance> {
  const out: Record<string, Attendance> = {};
  for (const id of memberIds) {
    const own = cells.filter((c) => c.eaters.includes(id));
    out[id] = own.some((c) => c.kind === 'lunchbox')
      ? 'lunchbox'
      : own.some((c) => c.kind !== 'lunchbox')
        ? 'home'
        : 'out';
  }
  return out;
}
