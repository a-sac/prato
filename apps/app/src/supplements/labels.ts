import type { Dose, Frequency, SupplementSpec } from '@prato/domain';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';

const number = new Intl.NumberFormat('pt-PT', { maximumFractionDigits: 2 });
const WEEKDAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

export const weekdayShort = (day: number): string =>
  t(`screens.supplements.weekdayShort.${WEEKDAY_KEYS[day] ?? 'mon'}`);

/** "2 cápsulas", "1 cápsula", "500 mg". */
export function doseLabel(dose: Dose): string {
  const many = dose.amount !== 1;
  const unit = t(`screens.supplements.${many ? 'unitsMany' : 'units'}.${dose.unit}` as MessageKey);
  return `${number.format(dose.amount)} ${unit}`;
}

export function timingLabel(timing: SupplementSpec['timing']): string {
  if (timing.at === 'withMeal' && timing.slot) {
    return t(`screens.supplements.withSlot.${timing.slot}` as MessageKey);
  }
  return t(`screens.supplements.timing.${timing.at}`);
}

export function frequencyLabel(f: Frequency): string {
  if (f.kind === 'weekdays') return f.days.map(weekdayShort).join(', ');
  return t(`screens.supplements.frequency.${f.kind}`);
}
