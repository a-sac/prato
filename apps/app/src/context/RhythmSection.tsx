import { CONTEXT_BOUNDS } from '@prato/domain';
import type { CookingRhythm } from '@prato/domain';
import { Users } from 'lucide-react';
import { useId } from 'react';
import { ChoiceChip } from '@/components/choice-chip';
import { FieldGroup, SelectField, SwitchField } from '@/components/form';
import { t } from '@/i18n';
import type { StoredContext } from './api';
import { SectionStatus } from './SectionStatus';
import { useHouseholdContextWrite } from './query';
import { KIND_HINT, KIND_LABEL, RHYTHM_KINDS, chooseKind, toggleBatchDay } from './rhythm';
import { WEEKDAYS, WEEKDAY_LONG } from './weekdays';

const FRIDGE_DAYS = Array.from(
  { length: CONTEXT_BOUNDS.fridgeDays.max - CONTEXT_BOUNDS.fridgeDays.min + 1 },
  (_, i) => CONTEXT_BOUNDS.fridgeDays.min + i,
);

function KindOption({
  kind,
  checked,
  onChoose,
}: {
  kind: CookingRhythm['kind'];
  checked: boolean;
  onChoose: () => void;
}) {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className="flex min-h-11 cursor-pointer items-start gap-3 rounded-input border border-line bg-surface px-3 py-2 has-[:checked]:border-2 has-[:checked]:border-primary has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary"
    >
      <input
        id={id}
        type="radio"
        name="rotina-ritmo"
        checked={checked}
        aria-labelledby={`${id}-nome`}
        aria-describedby={`${id}-dica`}
        onChange={onChoose}
        className="mt-1 size-5 shrink-0 accent-primary"
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span id={`${id}-nome`} className="font-semibold [overflow-wrap:anywhere]">
          {t(KIND_LABEL[kind])}
        </span>
        <span id={`${id}-dica`} className="text-sm text-ink-muted">
          {t(KIND_HINT[kind])}
        </span>
      </span>
    </label>
  );
}

/** Eu → Rotina da casa → Ritmo de cozinha (spec 029d AC2–AC5). */
export function RhythmSection({ stored }: { stored: StoredContext }) {
  const { context, write, notice } = useHouseholdContextWrite('rhythm', stored);
  const { rhythm } = context;
  const send = (next: CookingRhythm) => {
    write([{ op: 'setRhythm', rhythm: next }]);
  };

  return (
    <section aria-labelledby="rotina-ritmo" className="flex flex-col gap-3">
      <h2 id="rotina-ritmo" className="text-xl">
        {t('screens.routine.rhythm.title')}
      </h2>
      <p className="flex items-center gap-2 text-sm text-ink-muted">
        <Users aria-hidden="true" className="size-4 shrink-0" />
        {t('screens.routine.shared')}
      </p>
      <p className="text-ink-muted">{t('screens.routine.rhythm.hint')}</p>
      <fieldset className="flex flex-col gap-2">
        <legend className="sr-only">{t('screens.routine.rhythm.title')}</legend>
        {RHYTHM_KINDS.map((kind) => (
          <KindOption
            key={kind}
            kind={kind}
            checked={rhythm.kind === kind}
            onChoose={() => {
              send(chooseKind(rhythm, kind));
            }}
          />
        ))}
      </fieldset>
      {rhythm.kind === 'batch' ? (
        <FieldGroup
          legend={t('screens.routine.rhythm.batchDays')}
          hint={t('screens.routine.rhythm.batchDaysHint')}
        >
          <div className="flex flex-wrap gap-2">
            {WEEKDAYS.map((day) => {
              const checked = rhythm.batchDays.includes(day);
              const full = !checked && rhythm.batchDays.length >= CONTEXT_BOUNDS.batchDays.max;
              return (
                <ChoiceChip
                  key={day}
                  type="checkbox"
                  label={t(WEEKDAY_LONG[day])}
                  checked={checked}
                  aria-disabled={full || undefined}
                  onChange={(e) => {
                    const next = toggleBatchDay(rhythm, day, e.target.checked);
                    if (next) send(next);
                  }}
                />
              );
            })}
          </div>
        </FieldGroup>
      ) : null}
      <SelectField
        label={t('screens.routine.rhythm.fridgeDays')}
        hint={t('screens.routine.rhythm.fridgeDaysHint')}
        value={rhythm.fridgeDays}
        onChange={(e) => {
          send({ ...rhythm, fridgeDays: Number(e.target.value) });
        }}
      >
        {FRIDGE_DAYS.map((n) => (
          <option key={n} value={n}>
            {n === 1
              ? t('screens.routine.rhythm.fridgeOne')
              : t('screens.routine.rhythm.fridgeMany', { n })}
          </option>
        ))}
      </SelectField>
      {context.equipment.includes('freezer') ? (
        <SwitchField
          label={t('screens.routine.rhythm.freezer')}
          description={t('screens.routine.rhythm.freezerHint')}
          checked={rhythm.useFreezer}
          pending={false}
          onCheckedChange={(useFreezer) => {
            send({ ...rhythm, useFreezer });
          }}
        />
      ) : (
        <p className="text-sm text-ink-muted">{t('screens.routine.rhythm.noFreezer')}</p>
      )}
      <SectionStatus notice={notice} />
    </section>
  );
}
