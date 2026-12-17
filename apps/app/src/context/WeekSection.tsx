import { resolveWeek, addDays, localIsoDate, weekdayOf } from '@prato/domain';
import type { Attendance, HouseholdContext, IsoDate, Meal } from '@prato/domain';
import { Users } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { ChoiceChip } from '@/components/choice-chip';
import { SwitchField } from '@/components/form';
import type { HouseholdMember } from '@/household/api';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { useNowMs } from '@/lib/use-now';
import { cn } from '@/lib/utils';
import type { StoredContext } from './api';
import { busyEventLines } from './events';
import { patternMembers } from './PatternSection';
import { useHouseholdContextWrite } from './query';
import { SectionStatus } from './SectionStatus';
import { BUSY_MINUTES, SOURCE_KEY, attendanceOp, formatLongDate, visibleDates } from './week';
import type { WhichWeek } from './week';
import { WEEKDAY_IN_NAME, WEEKDAY_LONG } from './weekdays';

const MEAL_KEY: Record<Meal, MessageKey> = {
  lunch: 'screens.routine.meal.lunch',
  dinner: 'screens.routine.meal.dinner',
};
const ATTENDANCE_KEY: Record<Attendance, MessageKey> = {
  home: 'screens.routine.attendance.home',
  out: 'screens.routine.attendance.out',
  lunchbox: 'screens.routine.attendance.lunchbox',
};
const OPTIONS: Record<Meal, readonly Attendance[]> = {
  lunch: ['home', 'out', 'lunchbox'],
  dinner: ['home', 'out'],
};

const buttonClass =
  'inline-flex min-h-11 min-w-11 items-center justify-center rounded-input border border-line bg-surface px-3 py-2 font-semibold text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';

/** Eu → Rotina da casa → Fora do habitual (spec 029e). Shared logistics only (ADR-016). */
export function WeekSection({
  stored,
  members,
}: {
  stored: StoredContext;
  members: readonly HouseholdMember[];
}) {
  const { context, write, notice } = useHouseholdContextWrite('week', stored);
  const nowMs = useNowMs();
  const [which, setWhich] = useState<WhichWeek>('this');
  const shown = patternMembers(members, stored);
  const memberIds = shown.map((m) => m.id);
  const start = which === 'this' ? stored.weekStart : addDays(stored.weekStart, 7);
  const today = localIsoDate(nowMs, 'Europe/Lisbon');
  const dates = visibleDates(start, today, which === 'this' ? 'this' : 'next');
  const week = resolveWeek({ household: context, memberIds, start });

  return (
    <section aria-labelledby="rotina-semana" className="flex flex-col gap-3">
      <h2 id="rotina-semana" className="text-xl">
        {t('screens.routine.week.title')}
      </h2>
      <p className="flex items-center gap-2 text-sm text-ink-muted">
        <Users aria-hidden="true" className="size-4 shrink-0" />
        {t('screens.routine.shared')}
      </p>
      <p className="text-ink-muted">{t('screens.routine.week.hint')}</p>
      <div
        role="group"
        aria-label={t('screens.routine.week.pick')}
        className="flex flex-wrap gap-2"
      >
        {(['this', 'next'] as const).map((w) => (
          <button
            key={w}
            type="button"
            aria-pressed={which === w}
            onClick={() => {
              setWhich(w);
            }}
            className={cn(buttonClass, which === w && 'border-primary bg-primary text-on-primary')}
          >
            {t(w === 'this' ? 'screens.routine.week.this' : 'screens.routine.week.next')}
          </button>
        ))}
      </div>
      <ul className="flex flex-col gap-6">
        {dates.map((date) => {
          const day = week.days.find((d) => d.date === date);
          if (!day) return null;
          const dayName = t(WEEKDAY_LONG[weekdayOf(date)]);
          const inName = t(WEEKDAY_IN_NAME[weekdayOf(date)]);
          const when = formatLongDate(date);
          return (
            <li key={date} className="flex flex-col gap-4">
              <h3 className="text-lg">
                {t('screens.routine.week.day', { dia: dayName, data: when })}
              </h3>
              {shown.map((member) => {
                const name = member.isSelf
                  ? t('screens.routine.pattern.self', { nome: member.displayName })
                  : member.displayName;
                const busy = context.busy.find((b) => b.memberId === member.id && b.date === date);
                return (
                  <div key={member.id} className="flex flex-col gap-2">
                    <p className="font-semibold [overflow-wrap:anywhere]">{name}</p>
                    {(['lunch', 'dinner'] as const).map((meal) => {
                      const cell = day.meals[meal].attendance[member.id];
                      if (!cell) return null;
                      return (
                        <MealGroup
                          key={meal}
                          context={context}
                          memberIds={memberIds}
                          member={member}
                          date={date}
                          meal={meal}
                          cell={cell}
                          label={t('screens.routine.week.group', {
                            refeicao: t(MEAL_KEY[meal]),
                            dia: inName,
                            data: when,
                            nome: member.displayName,
                          })}
                          write={write}
                        />
                      );
                    })}
                    <SwitchField
                      label={t('screens.routine.week.busy')}
                      nameSuffix={t('screens.routine.week.busyName', {
                        dia: inName,
                        data: when,
                        nome: member.displayName,
                      })}
                      description={
                        busy === undefined
                          ? t('screens.routine.week.busyOff')
                          : busy.minutes === 0
                            ? t('screens.routine.week.busyNone')
                            : t('screens.routine.week.busyUpTo', { n: String(busy.minutes) })
                      }
                      checked={busy !== undefined}
                      pending={false}
                      onCheckedChange={(on) => {
                        write([
                          {
                            op: 'setBusy',
                            memberId: member.id,
                            date,
                            minutes: on ? BUSY_MINUTES : null,
                          },
                        ]);
                      }}
                    />
                    {busyEventLines(context.events, date, member.id).map((line) => (
                      <p key={line.key} className="text-sm text-ink-muted">
                        {line.text}
                      </p>
                    ))}
                  </div>
                );
              })}
            </li>
          );
        })}
      </ul>
      <SectionStatus notice={notice} sticky />
    </section>
  );
}

function MealGroup({
  context,
  memberIds,
  member,
  date,
  meal,
  cell,
  label,
  write,
}: {
  context: HouseholdContext;
  memberIds: readonly string[];
  member: HouseholdMember;
  date: IsoDate;
  meal: Meal;
  cell: { value: Attendance; source: keyof typeof SOURCE_KEY; eventId?: string | undefined };
  label: string;
  write: ReturnType<typeof useHouseholdContextWrite>['write'];
}) {
  const id = useId();
  const box = useRef<HTMLFieldSetElement>(null);
  const refocus = useRef(false);
  // After "Repor" the button disappears: move focus to the checked radio once the value settled.
  useEffect(() => {
    if (refocus.current && cell.source !== 'override') {
      refocus.current = false;
      box.current?.querySelector<HTMLInputElement>('input:checked')?.focus();
    }
  });

  const sourceKey = SOURCE_KEY[cell.source];
  const eventLabel =
    cell.source === 'event' ? context.events.find((e) => e.id === cell.eventId)?.label : undefined;
  const sourceText =
    sourceKey === null
      ? null
      : cell.source === 'event'
        ? eventLabel
          ? t(sourceKey, { nome: eventLabel })
          : t('screens.routine.week.source.eventUnnamed')
        : t(sourceKey);

  return (
    <div className="flex flex-col gap-1">
      <fieldset
        ref={box}
        aria-label={label}
        aria-describedby={sourceText ? `${id}-fonte` : undefined}
      >
        <legend className="mb-1 text-sm text-ink-muted">{t(MEAL_KEY[meal])}</legend>
        <div className="flex flex-wrap gap-2">
          {OPTIONS[meal].map((value) => (
            <ChoiceChip
              key={value}
              type="radio"
              name={`${member.id}-${date}-${meal}`}
              value={value}
              label={t(ATTENDANCE_KEY[value])}
              checked={cell.value === value}
              onChange={() => {
                write([attendanceOp(context, memberIds, member.id, date, meal, value)]);
              }}
            />
          ))}
        </div>
      </fieldset>
      {sourceText ? (
        <p id={`${id}-fonte`} className="text-sm text-ink-muted">
          {sourceText}
        </p>
      ) : null}
      {cell.source === 'override' ? (
        <button
          type="button"
          aria-label={t('screens.routine.week.resetName', { grupo: label })}
          className={cn(buttonClass, 'self-start')}
          onClick={() => {
            write([
              { op: 'setAttendance', memberId: member.id, from: date, meals: [meal], value: null },
            ]);
            refocus.current = true;
          }}
        >
          {t('screens.routine.week.reset')}
        </button>
      ) : null}
    </div>
  );
}
