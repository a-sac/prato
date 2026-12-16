import type { AvoidableTag, ChoosableSlot } from '@prato/domain';
import type { MessageKey } from '@/i18n';

/** "Prefiro evitar" chip labels: the recipe tag and protein labels already in the catalog. */
export const AVOID_LABEL: Record<AvoidableTag, MessageKey> = {
  spicy: 'recipeTags.spicy',
  fried: 'recipeTags.fried',
  raw: 'recipeTags.raw',
  soup: 'recipeTags.soup',
  salad: 'recipeTags.salad',
  fish: 'screens.recipes.protein.fish',
  seafood: 'screens.recipes.protein.seafood',
  poultry: 'screens.recipes.protein.poultry',
  'red-meat': 'screens.recipes.protein.redMeat',
  pork: 'screens.recipes.protein.pork',
  eggs: 'screens.recipes.protein.eggs',
  legumes: 'screens.recipes.protein.legumes',
  dairy: 'screens.recipes.protein.dairy',
};

/** Personal slot chip labels: Semana's slot names. */
export const SLOT_LABEL: Record<ChoosableSlot, MessageKey> = {
  breakfast: 'screens.week.slots.breakfast',
  midMorning: 'screens.week.slots.midMorning',
  afternoonSnack: 'screens.week.slots.afternoonSnack',
  supper: 'screens.week.slots.supper',
};
