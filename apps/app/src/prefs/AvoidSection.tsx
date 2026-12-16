import { AVOIDABLE_TAGS } from '@prato/domain';
import { Lock } from 'lucide-react';
import { ChoiceChip } from '@/components/choice-chip';
import { NoticeBox } from '@/components/notice';
import { t } from '@/i18n';
import type { StoredPrefs } from './api';
import { AVOID_LABEL } from './labels';
import { PrefsStatus } from './PrefsStatus';
import { usePrefsWrite } from './query';

/**
 * Eu → Preferências alimentares → Prefiro evitar (spec 028d AC10): soft tags, ranked down by the
 * planner and never excluded.
 */
export function AvoidSection({ stored }: { stored: StoredPrefs }) {
  const { prefs, write, notice, changed } = usePrefsWrite('avoid', stored);
  return (
    <section aria-labelledby="prefs-evitar" className="flex flex-col gap-3">
      <h2 id="prefs-evitar" className="text-xl">
        {t('screens.prefs.avoid.title')}
      </h2>
      <p className="flex items-center gap-2 text-sm text-ink-muted">
        <Lock aria-hidden="true" className="size-4 shrink-0" />
        {t('screens.prefs.private')}
      </p>
      <p id="prefs-evitar-dica" className="text-ink-muted">
        {t('screens.prefs.avoid.hint')}
      </p>
      <fieldset aria-describedby="prefs-evitar-dica" className="flex flex-wrap gap-2">
        <legend className="sr-only">{t('screens.prefs.avoid.title')}</legend>
        {AVOIDABLE_TAGS.map((tag) => (
          <ChoiceChip
            key={tag}
            type="checkbox"
            label={t(AVOID_LABEL[tag])}
            checked={prefs.avoidTags.includes(tag)}
            onChange={(e) => {
              write([{ op: 'setAvoidTag', tag, avoid: e.target.checked }]);
            }}
          />
        ))}
      </fieldset>
      <PrefsStatus notice={notice} />
      {changed && <NoticeBox tone="info">{t('screens.prefs.replan')}</NoticeBox>}
    </section>
  );
}
