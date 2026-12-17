import { QUICK_MAX_MINUTES } from '@prato/domain';
import type { Capacity, Meal, Weekday } from '@prato/domain';
import { Users } from 'lucide-react';
import { SelectField } from '@/components/form';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import type { HouseholdMember } from '@/household/api';
import { formatMinutes } from '@/recipes/format';
import type { StoredContext } from './api';
import { patternMembers } from './PatternSection';
import { SectionStatus } from './SectionStatus';
import { useHouseholdContextWrite } from './query';
import { cookOptions, minutesOptions } from './rhythm';
import { WEEKDAYS, WEEKDAY_IN_NAME, WEEKDAY_LONG } from './weekdays';

const MEAL_KEY: Record<Meal, MessageKey> = {
  lunch: 'screens.routine.meal.lunch',
  dinner: 'screens.routine.meal.dinner',
};

/** Eu → Rotina da casa → Quem cozinha (spec 029d AC6–AC8). Names only (ADR-031). */
export function CookingSection({
  stored,
  members,
}: {
  stored: StoredContext;
  members: readonly HouseholdMember[];
}) {
  const { context, write, notice } = useHouseholdContextWrite('cooking', stored);
  const shown = patternMembers(members, stored);

  function change(weekday: Weekday, meal: Meal, capacity: Capacity) {
    write([{ op: 'setCooking', weekday, meal, capacity }]);
  }

  return (
    <section aria-labelledby="rotina-cozinha" className="flex flex-col gap-3">
      <h2 id="rotina-cozinha" className="text-xl">
        {t('screens.routine.cooking.title')}
      </h2>
      <p className="flex items-center gap-2 text-sm text-ink-muted">
        <Users aria-hidden="true" className="size-4 shrink-0" />
        {t('screens.routine.shared')}
      </p>
      <p className="text-ink-muted">{t('screens.routine.cooking.hint')}</p>
      <p className="text-ink-muted">
        {t('screens.routine.cooking.quickHint', { n: QUICK_MAX_MINUTES })}
      </p>
      <ul className="flex flex-col gap-4">
        {WEEKDAYS.map((weekday) => (
          <li key={weekday} className="flex flex-col gap-2">
            <p className="font-semibold">{t(WEEKDAY_LONG[weekday])}</p>
            {(['lunch', 'dinner'] as const).map((meal) => {
              const capacity = context.cooking[weekday][meal];
              return (
                <fieldset
                  key={meal}
                  aria-label={t('screens.routine.cooking.group', {
                    refeicao: t(MEAL_KEY[meal]),
                    dia: t(WEEKDAY_IN_NAME[weekday]),
                  })}
                >
                  <legend className="mb-1 text-sm text-ink-muted">{t(MEAL_KEY[meal])}</legend>
                  <div className="flex flex-wrap gap-2">
                    {shown.length >= 2 ? (
                      <SelectField
                        className="min-w-36 flex-1"
                        label={t('screens.routine.cooking.cook')}
                        value={capacity.cook}
                        onChange={(e) => {
                          change(weekday, meal, {
                            cook: e.target.value,
                            minutes: capacity.minutes,
                          });
                        }}
                      >
                        {cookOptions(shown, capacity.cook).map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </SelectField>
                    ) : null}
                    <SelectField
                      className="min-w-36 flex-1"
                      label={t('screens.routine.cooking.minutes')}
                      value={capacity.minutes}
                      onChange={(e) => {
                        change(weekday, meal, {
                          cook: capacity.cook,
                          minutes: Number(e.target.value),
                        });
                      }}
                    >
                      {minutesOptions(capacity.minutes).map((m) => (
                        <option key={m} value={m}>
                          {m === 0 ? t('screens.routine.cooking.noTime') : formatMinutes(m)}
                        </option>
                      ))}
                    </SelectField>
                  </div>
                </fieldset>
              );
            })}
          </li>
        ))}
      </ul>
      <SectionStatus notice={notice} />
    </section>
  );
}
