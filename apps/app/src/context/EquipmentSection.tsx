import { EQUIPMENT } from '@prato/domain';
import type { Equipment, HouseholdOp } from '@prato/domain';
import { Users } from 'lucide-react';
import { ChoiceChip } from '@/components/choice-chip';
import { t } from '@/i18n';
import { labelEquipment } from '@/recipes/format';
import type { StoredContext } from './api';
import { SectionStatus } from './SectionStatus';
import { useHouseholdContextWrite } from './query';

/** Eu → Rotina da casa → Equipamento (spec 029c AC3). */
export function EquipmentSection({ stored }: { stored: StoredContext }) {
  const { context, write, notice } = useHouseholdContextWrite('equipment', stored);

  function toggle(item: Equipment, enabled: boolean) {
    const ops: HouseholdOp[] = [];
    // The domain refuses `useFreezer` without a freezer: send both in one request (AC3).
    if (item === 'freezer' && !enabled && context.rhythm.useFreezer) {
      ops.push({ op: 'setRhythm', rhythm: { ...context.rhythm, useFreezer: false } });
    }
    ops.push({ op: 'setEquipment', item, enabled });
    write(ops);
  }

  return (
    <section aria-labelledby="rotina-equipamento" className="flex flex-col gap-3">
      <h2 id="rotina-equipamento" className="text-xl">
        {t('screens.routine.equipment.title')}
      </h2>
      <p className="flex items-center gap-2 text-sm text-ink-muted">
        <Users aria-hidden="true" className="size-4 shrink-0" />
        {t('screens.routine.shared')}
      </p>
      <p className="text-ink-muted">{t('screens.routine.equipment.hint')}</p>
      <fieldset className="flex flex-wrap gap-2">
        <legend className="sr-only">{t('screens.routine.equipment.title')}</legend>
        {EQUIPMENT.map((item) => (
          <ChoiceChip
            key={item}
            type="checkbox"
            label={labelEquipment(item)}
            checked={context.equipment.includes(item)}
            onChange={(e) => {
              toggle(item, e.target.checked);
            }}
          />
        ))}
      </fieldset>
      <SectionStatus notice={notice} />
    </section>
  );
}
