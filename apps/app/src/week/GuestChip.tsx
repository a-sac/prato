import { UsersRound } from 'lucide-react';
import { t } from '@/i18n';
import type { WeekGuests } from './api.ts';

const listFormat = new Intl.ListFormat('pt-PT', { style: 'long', type: 'conjunction' });

/** "2 adultos e 1 criança" (spec 036c AC12); zero counts are left out. */
export function guestList(g: Pick<WeekGuests, 'adults' | 'children'>): string {
  const parts: string[] = [];
  if (g.adults > 0)
    parts.push(
      g.adults === 1
        ? t('screens.week.guests.adultsOne')
        : t('screens.week.guests.adultsOther', { n: g.adults }),
    );
  if (g.children > 0)
    parts.push(
      g.children === 1
        ? t('screens.week.guests.childrenOne')
        : t('screens.week.guests.childrenOther', { n: g.children }),
    );
  return listFormat.format(parts);
}

/** Household-visible chip: icon plus text, never colour alone (DR-15). */
export function GuestChip({ guests }: { guests: WeekGuests }) {
  const list = guestList(guests);
  const text =
    guests.label !== null
      ? t('screens.week.guests.chipNote', { list, note: guests.label })
      : t('screens.week.guests.chip', { list });
  return (
    <span className="inline-flex w-fit max-w-full items-start gap-1.5 rounded-input border border-line bg-surface-2 px-2 py-1 text-sm">
      <UsersRound aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span className="[overflow-wrap:anywhere]">{text}</span>
    </span>
  );
}
