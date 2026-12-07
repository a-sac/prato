import { Link } from '@tanstack/react-router';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import type { MealName, PersonalSlotMeal, WeekCell, WeekMember, WeekView } from './api.ts';
import { attendanceOf } from './attendance.ts';
import { AttendanceChips } from './AttendanceChips.tsx';

const dayFormat = new Intl.DateTimeFormat('pt-PT', {
  timeZone: 'UTC',
  weekday: 'long',
  day: 'numeric',
  month: 'short',
});

export function dayLabel(date: string): string {
  return dayFormat.format(Date.parse(`${date}T00:00:00Z`));
}

const MEAL_LABEL: Record<MealName, MessageKey> = {
  lunch: 'screens.week.lunch',
  dinner: 'screens.week.dinner',
};

function nameOf(members: readonly WeekMember[], id: string | undefined): string {
  return members.find((m) => m.id === id)?.displayName ?? '';
}

function RecipeName({ week, id }: { week: WeekView; id: string }) {
  const r = week.recipes[id];
  if (!r) return null;
  return (
    <Link
      to="/receitas/$id"
      params={{ id }}
      className="inline-flex min-h-11 items-center font-semibold underline [overflow-wrap:anywhere]"
    >
      {r.name}
    </Link>
  );
}

function Badge({ children }: { children: string }) {
  return (
    <span className="rounded-input border border-line bg-surface-2 px-1.5 py-0.5 text-xs font-semibold">
      {children}
    </span>
  );
}

function Cell({ week, cell }: { week: WeekView; cell: WeekCell }) {
  const owner = cell.kind === 'shared' ? undefined : cell.eaters[0];
  const self = week.members.find((m) => m.id === owner)?.isSelf === true;
  const other = nameOf(week.members, owner);
  let label: string | null = null;
  if (cell.kind === 'individual') {
    label = self ? t('screens.week.onlyYou') : t('screens.week.onlyOther', { name: other });
  } else if (cell.kind === 'lunchbox') {
    label = self ? t('screens.week.lunchboxYou') : t('screens.week.lunchboxOther', { name: other });
  }
  // Hidden by the other member's sharing: no recipe, no reason, no unfilled code.
  const hidden = cell.recipeId === null && cell.unfilled === undefined && cell.kind !== 'shared';
  return (
    <div className="flex flex-col gap-0.5">
      {label ? <span className="text-sm text-ink-muted">{label}</span> : null}
      {hidden ? (
        <span>{t('screens.week.hiddenMeal', { name: other })}</span>
      ) : cell.recipeId !== null ? (
        <span className="flex flex-wrap items-center gap-2">
          <RecipeName week={week} id={cell.recipeId} />
          {cell.why.includes('new') ? <Badge>{t('screens.week.badges.new')}</Badge> : null}
          {cell.why.includes('quick') ? <Badge>{t('screens.week.badges.quick')}</Badge> : null}
        </span>
      ) : (
        <span className="text-ink-muted">
          {cell.unfilled === 'noCookTime'
            ? t('screens.week.noCookTime')
            : t('screens.week.noSuggestion')}
        </span>
      )}
    </div>
  );
}

function Personal({ week, meal }: { week: WeekView; meal: PersonalSlotMeal }) {
  return (
    <li className="flex flex-col gap-0.5">
      <span className="text-sm text-ink-muted">{t(`screens.week.slots.${meal.slot}`)}</span>
      {meal.recipeId !== null ? (
        <RecipeName week={week} id={meal.recipeId} />
      ) : meal.unfilled ? (
        <span className="text-ink-muted">{t('screens.week.noPersonal')}</span>
      ) : null}
    </li>
  );
}

/** One card per day (no 7-column grid at 360px): Almoço and Jantar rows, then the viewer's own meals. */
export function DayCard({ week, date }: { week: WeekView; date: string }) {
  const ids = week.members.map((m) => m.id);
  const personal = week.mine.meals.filter((m) => m.date === date);
  return (
    <section
      aria-labelledby={`dia-${date}`}
      className="flex flex-col gap-3 rounded-card border border-line bg-surface p-3"
    >
      <h2 id={`dia-${date}`} className="text-lg first-letter:uppercase">
        {dayLabel(date)}
      </h2>
      {(['lunch', 'dinner'] as const).map((meal) => {
        const cells = week.meals.filter((c) => c.date === date && c.meal === meal);
        return (
          <div key={meal} className="flex flex-col gap-1.5">
            <h3 className="font-semibold">{t(MEAL_LABEL[meal])}</h3>
            {cells.map((c) => (
              <Cell key={c.key} week={week} cell={c} />
            ))}
            <AttendanceChips members={week.members} attendance={attendanceOf(cells, ids)} />
          </div>
        );
      })}
      {personal.length > 0 ? (
        <div className="flex flex-col gap-1.5 border-t border-line pt-2">
          <h3 className="font-semibold">{t('screens.week.yours')}</h3>
          <ul className="flex flex-col gap-1.5">
            {personal.map((m) => (
              <Personal key={m.key} week={week} meal={m} />
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
