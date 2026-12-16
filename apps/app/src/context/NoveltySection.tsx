import { NOVELTY_LEVELS } from '@prato/domain';
import type { NoveltyLevel } from '@prato/domain';
import { Users } from 'lucide-react';
import { useId } from 'react';
import { t } from '@/i18n';
import type { StoredContext } from './api';
import { SectionStatus } from './SectionStatus';
import { useHouseholdContextWrite } from './query';

function LevelOption({
  level,
  checked,
  onChoose,
}: {
  level: NoveltyLevel;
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
        name="rotina-receitas-novas"
        checked={checked}
        aria-labelledby={`${id}-nome`}
        aria-describedby={`${id}-dica`}
        onChange={onChoose}
        className="mt-1 size-5 shrink-0 accent-primary"
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span id={`${id}-nome`} className="font-semibold [overflow-wrap:anywhere]">
          {t(`screens.routine.novelty.level.${level}`)}
        </span>
        <span id={`${id}-dica`} className="text-sm text-ink-muted">
          {t(`screens.routine.novelty.levelHint.${level}`)}
        </span>
      </span>
    </label>
  );
}

/**
 * Eu → Rotina da casa → Receitas novas (spec 028d AC11): the household's novelty level, the
 * planner's weekly cap on new recipes. No stored level means `balanced` (2, as before 028).
 */
export function NoveltySection({ stored }: { stored: StoredContext }) {
  const { context, write, notice } = useHouseholdContextWrite('novelty', stored);
  const current = context.novelty ?? 'balanced';

  return (
    <section aria-labelledby="rotina-receitas-novas" className="flex flex-col gap-3">
      <h2 id="rotina-receitas-novas" className="text-xl">
        {t('screens.routine.novelty.title')}
      </h2>
      <p className="flex items-center gap-2 text-sm text-ink-muted">
        <Users aria-hidden="true" className="size-4 shrink-0" />
        {t('screens.routine.shared')}
      </p>
      <p className="text-ink-muted">{t('screens.routine.novelty.hint')}</p>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 font-semibold">{t('screens.routine.novelty.legend')}</legend>
        {NOVELTY_LEVELS.map((level) => (
          <LevelOption
            key={level}
            level={level}
            checked={current === level}
            onChoose={() => {
              write([{ op: 'setNovelty', level }]);
            }}
          />
        ))}
      </fieldset>
      <SectionStatus notice={notice} />
    </section>
  );
}
