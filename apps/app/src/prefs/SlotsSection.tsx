import { CHOOSABLE_SLOTS, NO_PLAN_SLOTS_DEFAULT } from '@prato/domain';
import type { ChoosableSlot } from '@prato/domain';
import { Lock } from 'lucide-react';
import { ChoiceChip } from '@/components/choice-chip';
import { NoticeBox } from '@/components/notice';
import { t } from '@/i18n';
import type { StoredPrefs } from './api';
import { SLOT_LABEL } from './labels';
import { PrefsStatus } from './PrefsStatus';
import { usePrefsWrite } from './query';

/**
 * Eu → Preferências alimentares → Pequeno-almoço e lanches (spec 028d AC10): the personal slots
 * the planner fills for someone without an active plan. None stored shows 030b's default ticked;
 * with an active plan the plan decides, so the chips give way to an info line.
 */
export function SlotsSection({ stored }: { stored: StoredPrefs }) {
  const { prefs, write, notice, changed } = usePrefsWrite('slots', stored);
  const chosen: readonly string[] = prefs.personalSlots ?? NO_PLAN_SLOTS_DEFAULT;

  function toggle(slot: ChoosableSlot, on: boolean) {
    const slots = CHOOSABLE_SLOTS.filter((s) => (s === slot ? on : chosen.includes(s)));
    write([{ op: 'setPersonalSlots', slots }]);
  }

  return (
    <section aria-labelledby="prefs-lanches" className="flex flex-col gap-3">
      <h2 id="prefs-lanches" className="text-xl">
        {t('screens.prefs.slots.title')}
      </h2>
      <p className="flex items-center gap-2 text-sm text-ink-muted">
        <Lock aria-hidden="true" className="size-4 shrink-0" />
        {t('screens.prefs.private')}
      </p>
      {stored.planSlots ? (
        <NoticeBox tone="info">{t('screens.prefs.slots.plan')}</NoticeBox>
      ) : (
        <>
          <p id="prefs-lanches-dica" className="text-ink-muted">
            {t('screens.prefs.slots.hint')}
          </p>
          <fieldset aria-describedby="prefs-lanches-dica" className="flex flex-wrap gap-2">
            <legend className="sr-only">{t('screens.prefs.slots.title')}</legend>
            {CHOOSABLE_SLOTS.map((slot) => (
              <ChoiceChip
                key={slot}
                type="checkbox"
                label={t(SLOT_LABEL[slot])}
                checked={chosen.includes(slot)}
                onChange={(e) => {
                  toggle(slot, e.target.checked);
                }}
              />
            ))}
          </fieldset>
          <PrefsStatus notice={notice} />
          {changed && <NoticeBox tone="info">{t('screens.prefs.replan')}</NoticeBox>}
        </>
      )}
    </section>
  );
}
