/** Display helpers for the recipe screens (spec 026b). Labels come from the pt-PT catalog. */
import { normaliseName } from '@prato/domain';
import type {
  Equipment,
  IngredientUnit,
  RecipeEffort,
  RecipeProtein,
  RecipeTag,
  Sensitivity,
} from '@prato/domain';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';

const EQUIPMENT_KEYS: Record<Equipment, MessageKey> = {
  oven: 'equipment.oven',
  microwave: 'equipment.microwave',
  airFryer: 'equipment.airFryer',
  bimby: 'equipment.bimby',
  pressureCooker: 'equipment.pressureCooker',
  slowCooker: 'equipment.slowCooker',
  blender: 'equipment.blender',
  grill: 'equipment.grill',
  freezer: 'equipment.freezer',
};

const TAG_KEYS: Record<RecipeTag, MessageKey> = {
  packable: 'recipeTags.packable',
  freezes: 'recipeTags.freezes',
  batch: 'recipeTags.batch',
  breakfast: 'recipeTags.breakfast',
  snack: 'recipeTags.snack',
  soup: 'recipeTags.soup',
  salad: 'recipeTags.salad',
  pasta: 'recipeTags.pasta',
  rice: 'recipeTags.rice',
  'oven-baked': 'recipeTags.oven-baked',
  grilled: 'recipeTags.grilled',
  stewed: 'recipeTags.stewed',
  fried: 'recipeTags.fried',
  raw: 'recipeTags.raw',
  vegetarian: 'recipeTags.vegetarian',
  vegan: 'recipeTags.vegan',
  spicy: 'recipeTags.spicy',
  dessert: 'recipeTags.dessert',
};

const ALLERGEN_KEYS: Record<Sensitivity, MessageKey> = {
  gluten: 'screens.recipes.allergenLabels.gluten',
  crustaceans: 'screens.recipes.allergenLabels.crustaceans',
  eggs: 'screens.recipes.allergenLabels.eggs',
  fish: 'screens.recipes.allergenLabels.fish',
  peanuts: 'screens.recipes.allergenLabels.peanuts',
  soy: 'screens.recipes.allergenLabels.soy',
  milk: 'screens.recipes.allergenLabels.milk',
  nuts: 'screens.recipes.allergenLabels.nuts',
  celery: 'screens.recipes.allergenLabels.celery',
  mustard: 'screens.recipes.allergenLabels.mustard',
  sesame: 'screens.recipes.allergenLabels.sesame',
  sulphites: 'screens.recipes.allergenLabels.sulphites',
  lupin: 'screens.recipes.allergenLabels.lupin',
  molluscs: 'screens.recipes.allergenLabels.molluscs',
  lactose: 'screens.recipes.allergenLabels.lactose',
};

const EFFORT_KEYS: Record<RecipeEffort, MessageKey> = {
  easy: 'screens.recipes.efforts.easy',
  medium: 'screens.recipes.efforts.medium',
  involved: 'screens.recipes.efforts.involved',
};

const PROTEIN_KEYS: Record<RecipeProtein, MessageKey> = {
  fish: 'screens.recipes.protein.fish',
  seafood: 'screens.recipes.protein.seafood',
  poultry: 'screens.recipes.protein.poultry',
  redMeat: 'screens.recipes.protein.redMeat',
  pork: 'screens.recipes.protein.pork',
  eggs: 'screens.recipes.protein.eggs',
  legumes: 'screens.recipes.protein.legumes',
  dairy: 'screens.recipes.protein.dairy',
  none: 'screens.recipes.protein.none',
};

const UNIT_KEYS: Record<IngredientUnit, MessageKey> = {
  g: 'screens.recipes.units.g',
  ml: 'screens.recipes.units.ml',
  unit: 'screens.recipes.units.unit',
};

/** Every domain value has a label: a new vocabulary value fails typecheck here. */
export const labelEquipment = (e: Equipment) => t(EQUIPMENT_KEYS[e]);
export const labelTag = (x: RecipeTag) => t(TAG_KEYS[x]);
export const labelAllergen = (s: Sensitivity) => t(ALLERGEN_KEYS[s]);
export const labelEffort = (e: RecipeEffort) => t(EFFORT_KEYS[e]);
export const labelProtein = (p: RecipeProtein) => t(PROTEIN_KEYS[p]);
export const labelUnit = (u: IngredientUnit) => t(UNIT_KEYS[u]);

export function formatMinutes(n: number): string {
  if (n < 60) return t('screens.recipes.time.min', { m: n });
  const h = Math.floor(n / 60);
  const m = n % 60;
  return m === 0
    ? t('screens.recipes.time.hours', { h })
    : t('screens.recipes.time.hoursMin', { h, m });
}

const number = new Intl.NumberFormat('pt-PT', { maximumFractionDigits: 2 });
export const formatNumber = (n: number) => number.format(n);

/** "200 g", "1,5 un." (the bold quantity); `null` qty is "q.b.". */
export function formatQty(qty: number | null, unit: IngredientUnit): string {
  if (qty === null) return t('screens.recipes.ingredients.asNeeded');
  return `${formatNumber(qty)} ${labelUnit(unit)}`;
}

export function formatList(labels: readonly string[]): string {
  return new Intl.ListFormat('pt-PT', { type: 'conjunction' }).format(labels);
}

/** Accent- and case-insensitive name filter; blank query keeps everything, order is kept. */
export function filterRecipes<T extends { name: string }>(items: readonly T[], query: string): T[] {
  const q = normaliseName(query);
  if (q === '') return [...items];
  return items.filter((i) => normaliseName(i.name).includes(q));
}
