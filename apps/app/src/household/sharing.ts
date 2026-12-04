/**
 * The other member's shared diet categories as one read-only line (spec 012f AC20). Names of
 * categories only, never data. Meal switches are not diet data, so they are never listed.
 */
import { DIET_CATEGORIES } from '@prato/domain';
import type { DietCategory, SharingPrefs } from '@prato/domain';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';

const CATEGORY_LABEL: Record<Exclude<DietCategory, 'measurements'>, MessageKey> = {
  plan: 'screens.household.sharing.plan.label',
  goals: 'screens.household.sharing.goals.label',
  logs: 'screens.household.sharing.logs.label',
  supplements: 'screens.household.sharing.supplements.label',
  training: 'screens.household.sharing.training.label',
};

/** Catalog keys of the categories `sharing` opens, in `DIET_CATEGORIES` order. */
export function sharedCategoryKeys(sharing: SharingPrefs): MessageKey[] {
  const keys: MessageKey[] = [];
  for (const c of DIET_CATEGORIES) {
    if (c === 'measurements') {
      if (sharing.measurements === 'trend') {
        keys.push('screens.household.sharing.sharedMeasurementsTrend');
      } else if (sharing.measurements === 'full') {
        keys.push('screens.household.sharing.sharedMeasurements');
      }
    } else if (sharing[c]) {
      keys.push(CATEGORY_LABEL[c]);
    }
  }
  return keys;
}

const list = new Intl.ListFormat('pt-PT', { style: 'long', type: 'conjunction' });

export function sharedWithYou(sharing: SharingPrefs): string {
  const keys = sharedCategoryKeys(sharing);
  if (keys.length === 0) return t('screens.household.sharing.sharesNothing');
  return t('screens.household.sharing.sharesWithYou', { list: list.format(keys.map((k) => t(k))) });
}
