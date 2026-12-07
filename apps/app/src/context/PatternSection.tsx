import type { Attendance, Meal } from '@prato/domain';
import { Users } from 'lucide-react';
import { ChoiceChip } from '@/components/choice-chip';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import type { HouseholdMember } from '@/household/api';
import type { StoredContext } from './api';
import { SectionStatus } from './SectionStatus';
import { useHouseholdContextWrite } from './query';
import { WEEKDAYS, WEEKDAY_IN_NAME, WEEKDAY_LONG } from './weekdays';

const MEAL_KEY: Record<Meal, MessageKey> = {
  lunch: 'screens.routine.meal.lunch',
  dinner: 'screens.routine.meal.dinner',
};

const ATTENDANCE_KEY: Record<Attendance, MessageKey> = {
  home: 'screens.routine.attendance.home',
  out: 'screens.routine.attendance.out',
  lunchbox: 'screens.routine.attendance.lunchbox',
};

/** Marmita is a packed lunch: never offered at dinner (029 AC3). */
const OPTIONS: Record<Meal, readonly Attendance[]> = {
  lunch: ['home', 'out', 'lunchbox'],
  dinner: ['home', 'out'],
};

/** The caller first, then the others in household order; only members with a pattern (fail closed). */
export function patternMembers(
  members: readonly HouseholdMember[],
  stored: StoredContext,
): HouseholdMember[] {
  const known = members.filter((m) => Object.hasOwn(stored.context.pattern, m.id));
  return [...known.filter((m) => m.isSelf), ...known.filter((m) => !m.isSelf)];
}

/** Eu → Rotina da casa → Presenças habituais (spec 029c AC4). Names only (ADR-031). */
export function PatternSection({
  stored,
  members,
}: {
  stored: StoredContext;
  members: readonly HouseholdMember[];
}) {
  const { context, write, notice } = useHouseholdContextWrite('pattern', stored);

  return (
    <section aria-labelledby="rotina-presencas" className="flex flex-col gap-3">
      <h2 id="rotina-presencas" className="text-xl">
        {t('screens.routine.pattern.title')}
      </h2>
      <p className="flex items-center gap-2 text-sm text-ink-muted">
        <Users aria-hidden="true" className="size-4 shrink-0" />
        {t('screens.routine.shared')}
      </p>
      <p className="text-ink-muted">{t('screens.routine.pattern.hint')}</p>
      {patternMembers(members, stored).map((member) => {
        const week = context.pattern[member.id];
        if (!week) return null;
        const name = member.isSelf
          ? t('screens.routine.pattern.self', { nome: member.displayName })
          : member.displayName;
        return (
          <div key={member.id} className="flex flex-col gap-3">
            <h3 className="text-lg [overflow-wrap:anywhere]">{name}</h3>
            <ul className="flex flex-col gap-4">
              {WEEKDAYS.map((weekday) => (
                <li key={weekday} className="flex flex-col gap-2">
                  <p className="font-semibold">{t(WEEKDAY_LONG[weekday])}</p>
                  {(['lunch', 'dinner'] as const).map((meal) => (
                    <fieldset
                      key={meal}
                      aria-label={t('screens.routine.pattern.group', {
                        refeicao: t(MEAL_KEY[meal]),
                        dia: t(WEEKDAY_IN_NAME[weekday]),
                        nome: member.displayName,
                      })}
                    >
                      <legend className="mb-1 text-sm text-ink-muted">{t(MEAL_KEY[meal])}</legend>
                      <div className="flex flex-wrap gap-2">
                        {OPTIONS[meal].map((value) => (
                          <ChoiceChip
                            key={value}
                            type="radio"
                            name={`${member.id}-${String(weekday)}-${meal}`}
                            value={value}
                            label={t(ATTENDANCE_KEY[value])}
                            checked={week[weekday][meal] === value}
                            onChange={() => {
                              write([
                                { op: 'setPattern', memberId: member.id, weekday, meal, value },
                              ]);
                            }}
                          />
                        ))}
                      </div>
                    </fieldset>
                  ))}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      <SectionStatus notice={notice} sticky />
    </section>
  );
}
