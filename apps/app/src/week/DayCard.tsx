import { homeCellKey } from '@prato/domain';
import { Link } from '@tanstack/react-router';
import { Recycle } from 'lucide-react';
import { Fragment } from 'react';
import type { ReactNode } from 'react';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { NoticeBox } from '@/components/notice';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { cn } from '@/lib/utils';
import type { MealName, PersonalSlotMeal, WeekCell, WeekMember, WeekView } from './api.ts';
import type { SwapRequest } from './SwapSheet.tsx';
import type { GuestRequest } from './GuestSheet.tsx';
import { GuestChip } from './GuestChip.tsx';
import {
  cooksMoreLine,
  cooksMoreNextWeekLine,
  leftoverLabel,
  swapNotes,
} from './leftover-label.ts';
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
  const cls = 'inline-flex min-h-11 items-center font-semibold underline [overflow-wrap:anywhere]';
  if (r.bankId !== undefined)
    return (
      <Link to="/receitas/ideias/$bankId" params={{ bankId: r.bankId }} className={cls}>
        {r.name}
      </Link>
    );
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

function Badge({ children, icon }: { children: string; icon?: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-input border border-line bg-surface-2 px-1.5 py-0.5 text-xs font-semibold">
      {icon}
      {children}
    </span>
  );
}

type OnSwap = ((r: SwapRequest) => void) | undefined;
type OnGuests = ((r: GuestRequest) => void) | undefined;

/** Own-only badges (033d): extra plan components on the viewer's serving and their plan fit. */
function OwnBadges({ week, mealKey }: { week: WeekView; mealKey: string }) {
  const fit = week.mine.fits[mealKey];
  return (
    <>
      {week.mine.adapted.includes(mealKey) ? (
        <Badge>{t('screens.week.badges.adapted')}</Badge>
      ) : null}
      {fit ? <Badge>{t(`screens.week.badges.${fit}`)}</Badge> : null}
    </>
  );
}

function SwapButton({
  label,
  mealKey,
  onPress,
}: {
  label: string;
  mealKey: string;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      data-swap-key={mealKey}
      onClick={onPress}
      className={cn(
        'inline-flex min-h-11 min-w-11 items-center justify-center rounded-input px-3 font-semibold',
        nativeNeutralButtonClass,
      )}
    >
      {t('screens.week.swap.open')}
    </button>
  );
}

/** Feedback for one meal: what to announce (`status`) and an error notice (`error`). */
export interface Feedback {
  status: ReactNode;
  error: ReactNode;
}

/**
 * The live region is always mounted next to its meal, so a screen reader hears the text that
 * arrives in it (a region that mounts together with its text is often not announced).
 */
function FeedbackSlot({ feedback }: { feedback: Feedback | null }) {
  return (
    <div className="flex flex-col gap-1">
      <div role="status" aria-live="polite">
        {feedback?.status}
      </div>
      {feedback?.error}
    </div>
  );
}

const lower = (s: string) => s.toLocaleLowerCase('pt-PT');

function Cell({
  week,
  cell,
  onSwap,
  onGuests,
}: {
  week: WeekView;
  cell: WeekCell;
  onSwap: OnSwap;
  onGuests: OnGuests;
}) {
  const owner = cell.kind === 'shared' ? undefined : cell.eaters[0];
  const self = week.members.find((m) => m.id === owner)?.isSelf === true;
  const selfId = week.members.find((m) => m.isSelf)?.id;
  // ADR-042 edit rule: shared cells and one's own single-eater cells; never a cell with no cook time.
  const swappable = (cell.kind === 'shared' || self) && cell.unfilled !== 'noCookTime';
  const eats = selfId !== undefined && cell.eaters.includes(selfId);
  const other = nameOf(week.members, owner);
  let label: string | null = null;
  if (cell.kind === 'individual') {
    label = self ? t('screens.week.onlyYou') : t('screens.week.onlyOther', { name: other });
  } else if (cell.kind === 'lunchbox') {
    label = self ? t('screens.week.lunchboxYou') : t('screens.week.lunchboxOther', { name: other });
  }
  // Hidden by the other member's sharing: no recipe, no reason, no unfilled code.
  const hidden = cell.recipeId === null && cell.unfilled === undefined && cell.kind !== 'shared';
  const swapLabel = t('screens.week.swap.swapFor', {
    meal: lower(t(MEAL_LABEL[cell.meal])),
    day: dayLabel(cell.date),
  });
  const home = homeCellKey(week.meals, cell.date, cell.meal) === cell.key;
  const guests = home
    ? week.guests.find((g) => g.date === cell.date && g.meal === cell.meal)
    : undefined;
  // Same rule as the server's `guestCell`: a shared cell, or one's own individual home cell.
  const openGuests = home && (cell.kind === 'shared' || self) ? onGuests : undefined;
  const guestLabel = t('screens.week.guests.openFor', {
    meal: lower(t(MEAL_LABEL[cell.meal])),
    day: dayLabel(cell.date),
  });
  const leftover = leftoverLabel(week, cell);
  const more = cooksMoreLine(cell);
  const nextWeek = cooksMoreNextWeekLine(week, cell);
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="flex min-w-0 flex-col gap-0.5">
        {label ? <span className="text-sm text-ink-muted">{label}</span> : null}
        {hidden ? (
          <span>{t('screens.week.hiddenMeal', { name: other })}</span>
        ) : cell.recipeId !== null ? (
          <span className="flex flex-wrap items-center gap-2">
            <RecipeName week={week} id={cell.recipeId} />
            {cell.why.includes('new') ? (
              <Badge>
                {t(
                  week.recipes[cell.recipeId]?.bankId !== undefined
                    ? 'screens.week.badges.newIdea'
                    : 'screens.week.badges.new',
                )}
              </Badge>
            ) : null}
            {cell.why.includes('quick') ? <Badge>{t('screens.week.badges.quick')}</Badge> : null}
            {leftover ? (
              <Badge
                icon={<Recycle aria-hidden="true" className="size-3" data-testid="leftover-icon" />}
              >
                {t('screens.week.leftover')}
              </Badge>
            ) : null}
            {eats ? <OwnBadges week={week} mealKey={cell.key} /> : null}
          </span>
        ) : (
          <span className="text-ink-muted">
            {cell.unfilled === 'noCookTime'
              ? t('screens.week.noCookTime')
              : t('screens.week.noSuggestion')}
          </span>
        )}
        {leftover ? (
          <span className="text-sm text-ink-muted">
            {t(leftover.from.key, { day: t(leftover.from.day) })}
            {leftover.state === 'frozen' ? ` · ${t('screens.week.frozen')}` : ''}
          </span>
        ) : null}
        {leftover?.state === 'expired' ? (
          <div role="status">
            <NoticeBox tone="warning">
              {t(
                swappable && onSwap
                  ? 'screens.week.leftoverExpired'
                  : 'screens.week.leftoverExpiredView',
              )}
            </NoticeBox>
          </div>
        ) : null}
        {more ? <span className="text-sm text-ink-muted">{t(more.key, more.vars)}</span> : null}
        {nextWeek ? (
          <span className="text-sm text-ink-muted">{t(nextWeek.key, nextWeek.vars)}</span>
        ) : null}
        {guests ? <GuestChip guests={guests} /> : null}
      </div>
      <div className="flex min-w-0 flex-wrap justify-end gap-1.5">
        {openGuests ? (
          <button
            type="button"
            aria-label={guestLabel}
            data-guests-key={cell.key}
            onClick={() => {
              openGuests({
                key: cell.key,
                date: cell.date,
                meal: cell.meal,
                label: guestLabel,
                subtitle: t('screens.week.guests.subtitle', {
                  meal: t(MEAL_LABEL[cell.meal]),
                  day: dayLabel(cell.date),
                }),
              });
            }}
            className={cn(
              'inline-flex min-h-11 min-w-11 items-center justify-center rounded-input px-3 font-semibold',
              nativeNeutralButtonClass,
            )}
          >
            {t('screens.week.guests.open')}
          </button>
        ) : null}
        {swappable && onSwap ? (
          <SwapButton
            label={swapLabel}
            mealKey={cell.key}
            onPress={() => {
              onSwap({ key: cell.key, label: swapLabel, notes: swapNotes(cell) });
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

function Personal({
  week,
  meal,
  onSwap,
  feedback,
}: {
  week: WeekView;
  meal: PersonalSlotMeal;
  onSwap: OnSwap;
  feedback: Feedback | null;
}) {
  const label = t('screens.week.swap.swapFor', {
    meal: lower(t(`screens.week.slots.${meal.slot}`)),
    day: dayLabel(meal.date),
  });
  return (
    <li className="flex flex-col gap-1">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-sm text-ink-muted">{t(`screens.week.slots.${meal.slot}`)}</span>
          {meal.recipeId !== null ? (
            <span className="flex flex-wrap items-center gap-2">
              <RecipeName week={week} id={meal.recipeId} />
              <OwnBadges week={week} mealKey={meal.key} />
            </span>
          ) : meal.unfilled ? (
            <span className="text-ink-muted">{t('screens.week.noPersonal')}</span>
          ) : null}
        </div>
        {onSwap ? (
          <SwapButton
            label={label}
            mealKey={meal.key}
            onPress={() => {
              onSwap({ key: meal.key, label });
            }}
          />
        ) : null}
      </div>
      <FeedbackSlot feedback={feedback} />
    </li>
  );
}

/** One card per day (no 7-column grid at 360px): Almoço and Jantar rows, then the viewer's own meals. */
export function DayCard({
  week,
  date,
  onSwap,
  onGuests,
  feedback,
}: {
  week: WeekView;
  date: string;
  /** Opens the swap sheet; absent = no swap buttons. */
  onSwap?: (r: SwapRequest) => void;
  /** Opens the guests sheet; absent = no "Convidados" buttons (the chips still show). */
  onGuests?: (r: GuestRequest) => void;
  /** Swap feedback ("Prato trocado.", "Desfazer", errors), shown under the meal it is about. */
  feedback?: { key: string; node: Feedback } | null;
}) {
  const near = (key: string): Feedback | null => (feedback?.key === key ? feedback.node : null);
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
              <Fragment key={c.key}>
                <Cell week={week} cell={c} onSwap={onSwap} onGuests={onGuests} />
                <FeedbackSlot feedback={near(c.key)} />
              </Fragment>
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
              <Personal key={m.key} week={week} meal={m} onSwap={onSwap} feedback={near(m.key)} />
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
