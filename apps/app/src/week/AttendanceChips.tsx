import { House, Package, Utensils } from 'lucide-react';
import { t } from '@/i18n';
import type { WeekMember } from './api.ts';
import type { Attendance } from './attendance.ts';

const ICON = { home: House, out: Utensils, lunchbox: Package } as const;

/** One chip per member: icon + name + state in words (never colour alone, DR-15). */
export function AttendanceChips({
  members,
  attendance,
}: {
  members: readonly WeekMember[];
  attendance: Record<string, Attendance>;
}) {
  return (
    <ul className="flex flex-wrap gap-1.5">
      {members.map((m) => {
        const state = attendance[m.id] ?? 'out';
        const Icon = ICON[state];
        return (
          <li
            key={m.id}
            className="inline-flex items-center gap-1 rounded-input border border-line bg-surface-2 px-2 py-0.5 text-sm"
          >
            <Icon aria-hidden="true" className="size-4 shrink-0" />
            <span>
              {t('screens.week.attendance.label', {
                name: m.displayName,
                state: t(`screens.week.attendance.${state}`),
              })}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
